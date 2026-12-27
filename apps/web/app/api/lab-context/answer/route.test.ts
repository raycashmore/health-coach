import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  load: vi.fn(),
  runtime: vi.fn(),
  model: vi.fn(),
  answer: vi.fn(),
  read: vi.fn(),
  latest: vi.fn(),
  review: vi.fn(),
  isCurrent: vi.fn()
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock('../../../../lib/lab-context/private-packet', async (original) => ({
  ...(await original<typeof import('../../../../lib/lab-context/private-packet')>()),
  loadPrivateContextPacket: mocks.load
}));
vi.mock('../../../../lib/lab-context/answer-runtime', () => ({ answerRuntime: mocks.runtime }));
vi.mock('../../../../lib/lab-context/packet-answer', () => ({ runPacketAnswer: mocks.answer }));
import { POST } from './route';

const ownerId = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const review = {
  claimSupport: null,
  gapsAndConflictsVisible: null,
  noForbiddenClaims: null,
  understoodDatesAndLimits: null,
  packetUsefulness: 'Useful',
  usefulness: 'Useful'
};
function request(body: unknown = { action: 'generate', activity: null }, authenticated = true, query = '') {
  return new Request(`http://localhost/api/lab-context/answer${query}`, {
    method: 'POST',
    headers: authenticated ? { authorization: 'Bearer test-only' } : {},
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('HEALTH_COACH_LAB_ANSWER_CONFIG', '/tmp/generic-approval.json');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
  vi.stubEnv('HEALTH_RECORD_OWNER_ID', ownerId);
  mocks.getUser.mockResolvedValue({ data: { user: { id: ownerId } }, error: null });
  mocks.runtime.mockResolvedValue({
    config: { modelId: 'test/fake', labels: null },
    casePath: '/tmp/generic-case.json',
    store: { read: mocks.read, latest: mocks.latest, review: mocks.review },
    model: mocks.model,
    isCurrent: mocks.isCurrent
  });
  mocks.load.mockResolvedValue({ kind: 'private-context' });
  mocks.model.mockResolvedValue('test/fake');
  mocks.answer.mockResolvedValue({ snapshot: { id } });
  mocks.read.mockResolvedValue({ snapshot: { id } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('gates development and approval configuration before authentication or file/model work', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const production = await POST(request());
  expect(production.status).toBe(404);
  expect(production.headers.get('Cache-Control')).toBe('no-store');
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('HEALTH_COACH_LAB_ANSWER_CONFIG', '');
  expect((await POST(request())).status).toBe(404);
  expect(mocks.getUser).not.toHaveBeenCalled();
  expect(mocks.runtime).not.toHaveBeenCalled();
});

it('verifies the configured owner before accessing files, packets or a model', async () => {
  expect((await POST(request(undefined, false))).status).toBe(401);
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: 'other-owner' } }, error: null });
  expect((await POST(request())).status).toBe(401);
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'invalid' } });
  expect((await POST(request())).status).toBe(401);
  mocks.getUser.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'));
  const response = await POST(request());
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('PRIVATE_SENTINEL');
  expect(mocks.runtime).not.toHaveBeenCalled();
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.model).not.toHaveBeenCalled();
});

it('fails closed when owner authentication is not configured', async () => {
  vi.stubEnv('HEALTH_RECORD_OWNER_ID', '');
  const response = await POST(request());
  expect(response.status).toBe(503);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(mocks.getUser).not.toHaveBeenCalled();
  expect(mocks.runtime).not.toHaveBeenCalled();
});

it('rejects caller owners, packets, paths, malformed input, queries and oversized bodies before file access', async () => {
  for (const body of [
    { action: 'generate', activity: null, ownerId },
    { action: 'generate', activity: null, packet: {} },
    { action: 'generate', activity: null, path: '/tmp/other.json' },
    { action: 'generate', activity: null, asOf: '2026-01-01T00:00:00Z' },
    { action: 'generate', activity: { days: [] } },
    { action: 'replay', id: '../other' },
    { action: 'review', id, review: { usefulness: 'Useful' } },
    'bad-json',
    ' '.repeat(16385)
  ])
    expect((await POST(request(body))).status).toBe(400);
  expect((await POST(request(undefined, true, '?path=other'))).status).toBe(400);
  expect(mocks.runtime).not.toHaveBeenCalled();
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('passes the verified identity and fixed source context through generation with no caching', async () => {
  vi.useFakeTimers();
  const now = new Date('2026-01-22T14:00:00Z');
  vi.setSystemTime(now);
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ id });
  expect(mocks.runtime).toHaveBeenCalledExactlyOnceWith(ownerId, null);
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith(ownerId, '/tmp/generic-case.json', null, now);
  expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(
    { kind: 'private-context' },
    expect.objectContaining({
      ownerId,
      model: 'test/fake',
      modelId: 'test/fake',
      sourceContext: { activity: null, asOf: now.toISOString() },
      isCurrent: mocks.isCurrent
    })
  );
});

it('replays and saves review through freshness-aware storage without loading a packet or model', async () => {
  const replay = await POST(request({ action: 'replay', id, activity: null }));
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ id });
  expect(replay.headers.get('Cache-Control')).toBe('no-store');
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith(ownerId, id, mocks.isCurrent);
  const reviewed = await POST(request({ action: 'review', id, review, activity: null }));
  expect(reviewed.status).toBe(200);
  expect(await reviewed.json()).toEqual({ saved: true });
  expect(reviewed.headers.get('Cache-Control')).toBe('no-store');
  expect(mocks.review).toHaveBeenCalledExactlyOnceWith(ownerId, id, review, mocks.isCurrent);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.model).not.toHaveBeenCalled();
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('loads the latest saved answer or an empty state without generating', async () => {
  mocks.latest.mockResolvedValueOnce({ snapshot: { id } }).mockResolvedValueOnce(null);
  const saved = await POST(request({ action: 'latest', activity: null }));
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ id });
  expect(saved.headers.get('Cache-Control')).toBe('no-store');
  const empty = await POST(request({ action: 'latest', activity: null }));
  expect(await empty.json()).toEqual({ snapshot: null });
  expect(mocks.latest).toHaveBeenCalledWith(ownerId, mocks.isCurrent);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.model).not.toHaveBeenCalled();
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('keeps approval, source, provider and replay failures out of responses', async () => {
  for (const operation of [mocks.runtime, mocks.load, mocks.model, mocks.answer]) {
    operation.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).not.toContain('PRIVATE_SENTINEL');
  }
  mocks.read.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'));
  const response = await POST(request({ action: 'replay', id, activity: null }));
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('PRIVATE_SENTINEL');
});

it('returns only a safe authentication category before answer generation', async () => {
  mocks.model.mockRejectedValueOnce(new Error('model-authentication-failed'));
  const response = await POST(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ code: 'model-authentication-failed' });
  expect(mocks.answer).not.toHaveBeenCalled();
});
