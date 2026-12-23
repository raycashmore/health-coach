import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerRuntime } from './answer-runtime';
import { defaultContextModel } from './generate';
import { loadPrivateContextPacket } from './private-packet';
import { syntheticContextCase } from './synthetic-packet';

const mocks = vi.hoisted(() => ({ gateway: vi.fn(), wrap: vi.fn(), fetch: vi.fn() }));
vi.mock('ai', async (original) => ({
  ...(await original<typeof import('ai')>()),
  gateway: mocks.gateway,
  wrapLanguageModel: mocks.wrap
}));

const ownerId = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-01-22T14:00:00Z');
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
let directory: string;
let casePath: string;
let configPath: string;
let notePath: string;
let laboratoryPath: string;
async function setupPacket() {
  const { request } = syntheticContextCase(ownerId, 'prepared');
  const activity = { ...request.activity, days: request.activity.days.filter((day) => day.date < '2026-01-23') };
  const sourceContext = { activity, asOf: now.toISOString() };
  return { packet: await loadPrivateContextPacket(ownerId, casePath, activity, now), sourceContext };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  directory = await mkdtemp(path.join(tmpdir(), 'answer-runtime-'));
  casePath = path.join(directory, 'case.json');
  configPath = path.join(directory, 'approval.json');
  notePath = path.join(directory, 'notes.txt');
  laboratoryPath = path.join(directory, 'laboratory.txt');
  const { request, store } = syntheticContextCase(ownerId, 'prepared');
  await writeFile(notePath, 'generic notes source');
  await writeFile(laboratoryPath, 'generic laboratory source');
  const manifest = JSON.stringify({
    panels: request.panels,
    notes: await store.search('', '', ''),
    limitations: [],
    sources: [
      { role: 'notes', path: notePath, sha256: hash('generic notes source') },
      { role: 'laboratory', path: laboratoryPath, sha256: hash('generic laboratory source') }
    ]
  });
  await writeFile(casePath, manifest);
  await writeFile(
    configPath,
    JSON.stringify({
      approved: true,
      destination: 'vercel-ai-gateway/openai',
      modelId: defaultContextModel,
      reasoning: 'medium',
      sourceManifestSha256: hash(manifest),
      outputDirectory: path.join(directory, 'output'),
      allowanceUsd: 1,
      maxCalls: 2,
      labels: null
    })
  );
  vi.stubEnv('HEALTH_COACH_LAB_ANSWER_CONFIG', configPath);
  vi.stubEnv('HEALTH_COACH_PRIVATE_CASE_PATH', casePath);
  vi.stubEnv('AI_GATEWAY_API_KEY', 'test-only');
  mocks.fetch.mockResolvedValue(
    Response.json({
      data: [
        {
          id: defaultContextModel,
          pricing: { input: '0.000001', output: '0.000005' }
        }
      ]
    })
  );
  mocks.gateway.mockReturnValue({ provider: 'test-only' });
  mocks.wrap.mockReturnValue({ provider: 'wrapped-test-only' });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

it('revalidates the same fixed date and activity despite freshly assigned packet identities', async () => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  const { packet, sourceContext } = await setupPacket();
  const second = await loadPrivateContextPacket(ownerId, casePath, sourceContext.activity, now);
  expect(second.caseId).not.toBe(packet.caseId);
  expect(second.activitySnapshotId).not.toBe(packet.activitySnapshotId);
  expect(await execution.isCurrent(packet, sourceContext)).toBe(true);
  expect(await execution.isCurrent(packet)).toBe(false);
  expect(await execution.isCurrent(packet, { ...sourceContext, asOf: '2026-01-23T14:00:00Z' })).toBe(false);
  const changedActivity = structuredClone(sourceContext);
  changedActivity.activity.days[0]!.steps = 1;
  expect(await execution.isCurrent(packet, changedActivity)).toBe(false);
  expect(await execution.isCurrent({ ...packet, limitations: [...packet.limitations, 'changed'] }, sourceContext)).toBe(
    false
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.gateway).not.toHaveBeenCalled();
});

it.each(['notes', 'laboratory'] as const)('refuses changed and deleted %s source evidence', async (role) => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  const { packet, sourceContext } = await setupPacket();
  const source = role === 'notes' ? notePath : laboratoryPath;
  await writeFile(source, 'changed generic source');
  expect(await execution.isCurrent(packet, sourceContext)).toBe(false);
  await rm(source);
  expect(await execution.isCurrent(packet, sourceContext)).toBe(false);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('withholds replay after native activity correction, deletion or unavailable verification', async () => {
  const { packet, sourceContext } = await setupPacket();
  const corrected = structuredClone(sourceContext.activity);
  corrected.days[0]!.steps = 1;
  const deleted = { ...sourceContext.activity, days: [] };
  for (const activity of [corrected, deleted, null]) {
    const execution = await answerRuntime(ownerId, activity);
    expect(await execution.isCurrent(packet, sourceContext)).toBe(false);
  }
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('rechecks approval inside the reserved callback immediately before provider dispatch', async () => {
  const execution = await answerRuntime(ownerId, null);
  await execution.model();
  const options = mocks.wrap.mock.calls[0]![0] as {
    middleware: { wrapGenerate: (input: { doGenerate: () => Promise<unknown> }) => Promise<unknown> };
  };
  await writeFile(configPath, (await readFile(configPath, 'utf8')) + '\n');
  const generate = vi.fn();
  await expect(options.middleware.wrapGenerate({ doGenerate: generate })).rejects.toThrow('paid-outcome-needs-review');
  expect(generate).not.toHaveBeenCalled();
});

it('requires the exact approved manifest bytes for replay freshness and model access', async () => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  const { packet, sourceContext } = await setupPacket();
  await writeFile(casePath, (await readFile(casePath, 'utf8')) + '\n');
  expect(await execution.isCurrent(packet, sourceContext)).toBe(false);
  await expect(execution.model()).rejects.toThrow('answer-approval-changed');
  expect(mocks.fetch).not.toHaveBeenCalled();
  await rm(casePath);
  expect(await execution.isCurrent(packet, sourceContext)).toBe(false);
});

it('refuses an approval edited after runtime initialization before gateway access', async () => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  await writeFile(configPath, (await readFile(configPath, 'utf8')) + '\n');
  await expect(execution.model()).rejects.toThrow('answer-approval-changed');
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.gateway).not.toHaveBeenCalled();
});

it('uses only the approved model after verifying the catalog price, without dispatching generation', async () => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  await execution.model();
  expect(mocks.fetch).toHaveBeenCalledWith(
    'https://ai-gateway.vercel.sh/v1/models',
    expect.objectContaining({ redirect: 'error' })
  );
  expect(mocks.gateway).toHaveBeenCalledExactlyOnceWith(defaultContextModel);
  expect(mocks.wrap).toHaveBeenCalledOnce();
});

it('rejects model authentication before constructing or dispatching a paid model', async () => {
  const execution = await answerRuntime(ownerId, null);
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ data: [{ id: defaultContextModel, pricing: { input: '0.000001', output: '0.000005' } }] })
  );
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'PRIVATE_SENTINEL' } }, { status: 401 }));
  await expect(execution.model()).rejects.toThrow('model-authentication-failed');
  expect(mocks.gateway).not.toHaveBeenCalled();
});

it('rejects catalog price drift or an absent gateway key before constructing a model', async () => {
  const execution = await answerRuntime(ownerId, (await setupPacket()).sourceContext.activity);
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ data: [{ id: defaultContextModel, pricing: { input: '0.000002', output: '0.000005' } }] })
  );
  await expect(execution.model()).rejects.toThrow('catalog-contract-changed');
  expect(mocks.gateway).not.toHaveBeenCalled();
  vi.stubEnv('AI_GATEWAY_API_KEY', '');
  await expect(execution.model()).rejects.toThrow('gateway-key-required');
  expect(mocks.fetch).toHaveBeenCalledOnce();
});

it('checks the selected text model without requiring text output pricing on unrelated catalogue entries', async () => {
  const execution = await answerRuntime(ownerId, null);
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      data: [
        { id: 'test/embedding', pricing: { input: '0.000001' } },
        { id: 'test/video', pricing: { video: '0.01' } },
        { id: defaultContextModel, pricing: { input: '0.000001', output: '0.000005' } }
      ]
    })
  );
  await expect(execution.model()).resolves.toBeDefined();
  expect(mocks.gateway).toHaveBeenCalledExactlyOnceWith(defaultContextModel);
});

it('still rejects missing output pricing for the approved text model', async () => {
  const execution = await answerRuntime(ownerId, null);
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ data: [{ id: defaultContextModel, pricing: { input: '0.000001' } }] })
  );
  await expect(execution.model()).rejects.toThrow('catalog-contract-changed');
  expect(mocks.gateway).not.toHaveBeenCalled();
});

it('requires explicit absolute config and case paths and bounded approval contents', async () => {
  vi.stubEnv('HEALTH_COACH_LAB_ANSWER_CONFIG', 'relative.json');
  await expect(answerRuntime(ownerId, (await setupPacket()).sourceContext.activity)).rejects.toThrow(
    'answer-run-not-configured'
  );
  vi.stubEnv('HEALTH_COACH_LAB_ANSWER_CONFIG', configPath);
  vi.stubEnv('HEALTH_COACH_PRIVATE_CASE_PATH', 'relative.json');
  await expect(answerRuntime(ownerId, (await setupPacket()).sourceContext.activity)).rejects.toThrow(
    'answer-run-not-configured'
  );
  vi.stubEnv('HEALTH_COACH_PRIVATE_CASE_PATH', casePath);
  await writeFile(configPath, ' '.repeat(16385));
  await expect(answerRuntime(ownerId, (await setupPacket()).sourceContext.activity)).rejects.toThrow(
    'invalid-answer-approval'
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it.each([
  { approved: false },
  { maxCalls: 9 },
  { allowanceUsd: 6 },
  { modelId: 'test/unapproved' },
  { sourceManifestSha256: 'invalid' }
])('rejects invalid approval %j before any gateway call', async (changes) => {
  const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
  await writeFile(configPath, JSON.stringify({ ...config, ...changes }));
  await expect(answerRuntime(ownerId, (await setupPacket()).sourceContext.activity)).rejects.toThrow();
  expect(mocks.fetch).not.toHaveBeenCalled();
});
