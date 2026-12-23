import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { Root, TestInstance } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import { fixedContextQuestion } from '@health-coach/health-core/lab-context-answer';
import type { ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import type { WearableSnapshot } from '@health-coach/health-core/wearable-review';
import { shiftDate } from '@health-coach/health-core/wearable-review';
const { loadSyntheticContextPacket } = await vi.importActual<{
  loadSyntheticContextPacket: (ownerId: string, scenario: 'prepared') => Promise<ContextPacket>;
}>('../web/lib/lab-context/synthetic-packet');
const mocks = vi.hoisted(() => ({ session: vi.fn(), fetch: vi.fn(), wearable: vi.fn(), appState: vi.fn() }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: mocks.appState },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  RefreshControl: 'RefreshControl',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}));
vi.mock('./supabase-client', () => ({ supabase: { auth: { getSession: mocks.session } } }));
vi.mock('./read-wearable-snapshot', () => ({ readWearableSnapshot: mocks.wearable }));
import { CoachScreen } from './coach-screen';
import { generateContextAnswer, readLatestContextAnswer, replayContextAnswer } from './read-context-answer';
import { privateCaseActivity } from './read-private-context';
import { formatDate } from './format';

let root: Root;
let answer: ContextAnswerSnapshot;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubEnv('EXPO_PUBLIC_HEALTH_COACH_API_URL', 'http://example.invalid');
  mocks.appState.mockReturnValue({ remove: vi.fn() });
  mocks.session.mockResolvedValue({ data: { session: { access_token: 'test-only' } } });
  mocks.wearable.mockRejectedValue(new Error('native unavailable'));
  const packet = await loadSyntheticContextPacket('00000000-0000-4000-8000-000000000001', 'prepared');
  answer = {
    id: '00000000-0000-4000-8000-000000000002',
    packet: { ...packet, kind: 'private-context' },
    answer: {
      findings: [
        {
          text: 'Generic source-backed observation.',
          evidenceIds: [
            packet.panel!.results[0]!.evidenceId,
            packet.notes.sections[0]!.evidenceId,
            packet.windows[0]!.id
          ]
        },
        { text: 'Another complete observation.', evidenceIds: [packet.windows[0]!.id] }
      ],
      limitations: ['Generic answer gap.', 'Another complete limitation.']
    },
    metrics: { inputTokens: 10, outputTokens: 10, durationMs: 100, estimatedGenerationUsd: null },
    modelId: 'generic-model',
    createdAt: '2026-01-24T00:00:00Z'
  };
  mocks.fetch.mockImplementation(async () => Response.json({ snapshot: null }));
  root = createRoot();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
function text(node: TestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}
function content() {
  return root.container
    .queryAll((node) => node.type === 'Text')
    .map(text)
    .join('\n');
}
async function press(label: string) {
  const button = root.container.queryAll(
    (node) => node.type === 'Pressable' && (text(node) === label || node.props.accessibilityLabel === label)
  )[0];
  const onPress: unknown = button?.props.onPress;
  if (typeof onPress !== 'function') throw new Error(`Expected action: ${label}`);
  await act(async () => {
    onPress();
  });
}
async function refresh() {
  const scroll = root.container.queryAll((node) => node.type === 'ScrollView')[0];
  const onRefresh: unknown = scroll?.props.refreshControl.props.onRefresh;
  if (typeof onRefresh !== 'function') throw new Error('Expected refresh');
  await act(async () => {
    onRefresh();
  });
}

it('checks the latest saved answer on mount without generation or a packet/rating workflow', async () => {
  await act(async () => root.render(<CoachScreen />));
  expect(mocks.fetch).toHaveBeenCalledOnce();
  expect(mocks.fetch).toHaveBeenCalledWith(
    'http://example.invalid/api/lab-context/answer',
    expect.objectContaining({
      body: JSON.stringify({ action: 'latest', activity: null }),
      cache: 'no-store',
      headers: { Authorization: 'Bearer test-only', 'Content-Type': 'application/json' }
    })
  );
  expect(content()).toContain('Explore one answer.');
  expect(content()).toContain(fixedContextQuestion);
  expect(content()).toContain('Run prepared case');
  expect(root.container.queryAll((node) => node.props.role === 'alert')).toHaveLength(0);
  expect(root.container.queryAll((node) => node.type === 'TextInput')).toHaveLength(0);
  expect(content()).not.toMatch(/rating|synthetic|Load private case|Explain with AI|Evidence packet alone/i);
});
it('shows a saved answer immediately with one limit and optional full answer and sources', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json(answer));
  await act(async () => root.render(<CoachScreen />));
  expect(content()).toContain('Generic source-backed observation.');
  expect(content()).toContain('Generic answer gap.');
  expect(content()).toContain(`Saved answer · ${formatDate(answer.createdAt)} · generic-model`);
  expect(content()).not.toContain('Another complete observation.');
  expect(content()).not.toContain(answer.packet.panel!.sourceId);
  await press('Full answer and limits →');
  expect(content()).toContain('Another complete observation.');
  expect(content()).toContain('Another complete limitation.');
  await press('Sources →');
  expect(content()).toContain(`Finding 1: ${answer.answer.findings[0]!.evidenceIds.join(', ')}`);
  expect(content()).not.toContain(`Source: ${answer.packet.panel!.sourceId} · Panel:`);
  for (const id of answer.answer.findings[0]!.evidenceIds) await press(`Show source ${id}`);
  expect(content()).toContain(`Snapshot: ${answer.packet.activitySnapshotId}`);
  await press(`Show source ${answer.packet.notes.sections[0]!.evidenceId}`);
  expect(content()).toContain(`Document: ${answer.packet.notes.sections[0]!.documentId} · Section:`);
  expect(content()).toContain(`Revision: ${answer.packet.notes.revision}`);
  await press(`Show source ${answer.packet.panel!.results[0]!.evidenceId}`);
  expect(content()).toContain(`Source: ${answer.packet.panel!.sourceId} · Panel:`);
  await press('Hide sources');
  expect(content()).not.toContain(`Source: ${answer.packet.panel!.sourceId} · Panel:`);
});
it('generates only on explicit action and clears the old answer before a failed rerun', async () => {
  await act(async () => root.render(<CoachScreen />));
  mocks.fetch.mockResolvedValueOnce(Response.json(answer));
  await press('Run prepared case');
  expect(content()).toContain('Generic source-backed observation.');
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).action).toBe('generate');
  let finish!: (response: Response) => void;
  mocks.fetch.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
  );
  await press('Run prepared case');
  expect(content()).not.toContain('Generic source-backed observation.');
  await act(async () =>
    finish(Response.json({ code: 'model-authentication-failed', error: 'PRIVATE_SENTINEL' }, { status: 503 }))
  );
  expect(content()).toContain('The model connection needs a valid server key.');
  expect(content()).not.toContain('PRIVATE_SENTINEL');
});
it('clears saved sources and answers immediately when freshness verification fails', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json(answer));
  await act(async () => root.render(<CoachScreen />));
  await press('Sources →');
  await press(`Show source ${answer.packet.panel!.results[0]!.evidenceId}`);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: 'generic stale source' }, { status: 409 }));
  await refresh();
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).not.toContain(answer.packet.panel!.sourceId);
  expect(content()).toContain('Couldn’t load the saved answer.');
  await press('Try again');
  expect(content()).not.toContain('Couldn’t load the saved answer.');
});
it('checks freshness again on returning to the screen without generating', async () => {
  await act(async () => root.render(<CoachScreen />));
  const listener: unknown = mocks.appState.mock.calls[0]![1];
  if (typeof listener !== 'function') throw new Error('Expected app state listener');
  await act(async () => listener('active'));
  expect(mocks.fetch.mock.calls.map((call) => JSON.parse(call[1].body).action)).toEqual(['latest', 'latest']);
});
it('ignores an answer that finishes after unmount', async () => {
  await act(async () => root.render(<CoachScreen />));
  let finish!: (response: Response) => void;
  mocks.fetch.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
  );
  await press('Run prepared case');
  await act(async () => root.render(<></>));
  await act(async () => finish(Response.json(answer)));
  expect(content()).toBe('');
});
it('prevents release and unauthenticated requests before native access', async () => {
  vi.stubGlobal('__DEV__', false);
  await act(async () => root.render(<CoachScreen />));
  expect(content()).toContain('Case preparation is unavailable in this build.');
  await expect(readLatestContextAnswer()).rejects.toThrow('only in development');
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.wearable).not.toHaveBeenCalled();
  vi.stubGlobal('__DEV__', true);
  mocks.session.mockResolvedValueOnce({ data: { session: null } });
  await expect(generateContextAnswer()).rejects.toThrow('Sign in again');
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.wearable).not.toHaveBeenCalled();
});
it('rejects unverified citations and saved responses for a different run', async () => {
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      ...answer,
      answer: { ...answer.answer, findings: [{ text: 'Unverified claim', evidenceIds: ['missing-source'] }] }
    })
  );
  await expect(replayContextAnswer(answer.id)).rejects.toThrow('sources could not be verified');
  mocks.fetch.mockResolvedValueOnce(Response.json({ ...answer, id: '00000000-0000-4000-8000-000000000003' }));
  await expect(replayContextAnswer(answer.id)).rejects.toThrow('did not match this run');
});
it('submits only freshly read bounded activity for latest and replay', async () => {
  const current: WearableSnapshot = {
    timeZone: 'Australia/Sydney',
    completedBefore: '2026-01-23',
    syncedAt: '2026-01-23T00:00:00Z',
    sleepGrouping: 'next-wake-day',
    days: Array.from({ length: 21 }, (_, index) => ({
      date: shiftDate('2026-01-23', index - 21),
      steps: { value: index * 100, origins: ['generic-source'] },
      sleepMinutes: null
    }))
  };
  mocks.wearable.mockResolvedValue({ snapshot: current, blocked: [] });
  await readLatestContextAnswer();
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toEqual({
    action: 'latest',
    activity: privateCaseActivity(current)
  });
  mocks.fetch.mockResolvedValueOnce(Response.json(answer));
  await replayContextAnswer(answer.id);
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toEqual({
    action: 'replay',
    id: answer.id,
    activity: privateCaseActivity(current)
  });
});
