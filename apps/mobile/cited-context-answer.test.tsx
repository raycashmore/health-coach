import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { Root, TestInstance } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import type { ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import type { WearableSnapshot } from '@health-coach/health-core/wearable-review';
import { shiftDate } from '@health-coach/health-core/wearable-review';
const { loadSyntheticContextPacket } = await vi.importActual<{
  loadSyntheticContextPacket: (ownerId: string, scenario: 'prepared') => Promise<ContextPacket>;
}>('../web/lib/lab-context/synthetic-packet');
const mocks = vi.hoisted(() => ({ session: vi.fn(), fetch: vi.fn(), wearable: vi.fn() }));
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}));
vi.mock('./supabase-client', () => ({ supabase: { auth: { getSession: mocks.session } } }));
vi.mock('./read-wearable-snapshot', () => ({ readWearableSnapshot: mocks.wearable }));
import { CitedContextAnswer } from './cited-context-answer';
import { PrivateContextCase } from './private-context-case';
import { generateContextAnswer, replayContextAnswer, reviewContextAnswer } from './read-context-answer';
import { privateCaseActivity } from './read-private-context';

let root: Root;
let packet: ContextPacket;
let answer: ContextAnswerSnapshot;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubEnv('EXPO_PUBLIC_HEALTH_COACH_API_URL', 'http://example.invalid');
  mocks.session.mockResolvedValue({ data: { session: { access_token: 'test-only' } } });
  mocks.wearable.mockRejectedValue(new Error('native unavailable'));
  packet = await loadSyntheticContextPacket('00000000-0000-4000-8000-000000000001', 'prepared');
  packet.kind = 'private-context';
  answer = {
    id: '00000000-0000-4000-8000-000000000002',
    packet: { ...packet, requestDate: '2026-01-24' },
    answer: {
      findings: [
        {
          text: 'Generic source-backed observation.',
          evidenceIds: [
            packet.panel!.results[0]!.evidenceId,
            packet.notes.sections[0]!.evidenceId,
            packet.windows[0]!.id
          ]
        }
      ],
      limitations: ['Generic answer gap.']
    },
    metrics: { inputTokens: 10, outputTokens: 10, durationMs: 100, estimatedGenerationUsd: null },
    modelId: 'generic-model',
    createdAt: '2026-01-24T00:00:00Z'
  };
  mocks.fetch.mockImplementation(async () => Response.json(answer));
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
async function cite(id: string) {
  const link = root.container.queryAll(
    (node) => node.type === 'Text' && node.props.accessibilityLabel === `Show source ${id}`
  )[0];
  const onPress: unknown = link?.props.onPress;
  if (typeof onPress !== 'function') throw new Error('Expected source link');
  await act(async () => {
    onPress();
  });
}

async function reveal(rating: 'Useful' | 'Not useful' | 'Concerning' = 'Not useful') {
  await press(`Packet: ${rating}`);
  await press('Show cited answer');
}

it('generates only on request with the bearer session and displays the exact returned packet', async () => {
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.wearable).not.toHaveBeenCalled();
  await press('Generate cited answer');
  expect(mocks.fetch).toHaveBeenCalledWith(
    'http://example.invalid/api/lab-context/answer',
    expect.objectContaining({
      body: JSON.stringify({ action: 'generate', activity: null }),
      headers: { Authorization: 'Bearer test-only', 'Content-Type': 'application/json' },
      cache: 'no-store'
    })
  );
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).toContain('Local request date 2026-01-24');
  const show = root.container.queryAll((node) => node.type === 'Pressable' && text(node) === 'Show cited answer')[0];
  expect(show?.props.disabled).toBe(true);
  await reveal();
  expect(content()).toContain('Generic source-backed observation.');
  expect(content()).toContain('Generic answer gap.');
  await cite(packet.panel!.results[0]!.evidenceId);
  expect(content()).toContain(`Collected ${packet.panel!.collectionDate} · Source range:`);
  expect(content()).toContain(`Source: ${packet.panel!.sourceId} · Panel: ${packet.panel!.id} · Result:`);
  await cite(packet.notes.sections[0]!.evidenceId);
  expect(content()).toContain(`Document: ${packet.notes.sections[0]!.documentId} · Section:`);
  expect(content()).toContain(`Revision: ${packet.notes.revision} · Checked:`);
  await cite(packet.windows[0]!.id);
  expect(content()).toContain(`Snapshot: ${packet.activitySnapshotId}`);
});
it('keeps usefulness judgments separate and leaves human assessments unreviewed unless explicitly selected', async () => {
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  await press('Generate cited answer');
  await reveal();
  await press('Answer: Useful');
  mocks.fetch.mockResolvedValueOnce(Response.json({ saved: true }));
  await press('Save answer review');
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toEqual({
    action: 'review',
    id: answer.id,
    activity: null,
    review: {
      packetUsefulness: 'Not useful',
      usefulness: 'Useful',
      claimSupport: null,
      gapsAndConflictsVisible: null,
      noForbiddenClaims: null,
      understoodDatesAndLimits: null
    }
  });
  expect(content()).toContain('Review saved.');
  await press('Are the claims supported by the cited sources? Yes');
  mocks.fetch.mockResolvedValueOnce(Response.json({ saved: true }));
  await press('Save answer review');
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).review.claimSupport).toBe(true);
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).review.understoodDatesAndLimits).toBeNull();
});
it('withholds the answer and source detail after a review source check fails', async () => {
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  await press('Generate cited answer');
  await reveal();
  await cite(packet.panel!.results[0]!.evidenceId);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: 'generic stale source' }, { status: 409 }));
  await press('Save answer review');
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).not.toContain(`Source: ${packet.panel!.sourceId} · Panel:`);
  expect(content()).toContain('The review could not be saved.');
});
it('rechecks current native activity and immediately clears old answers and citations on failed replay verification', async () => {
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  await press('Generate cited answer');
  await reveal();
  await cite(packet.panel!.results[0]!.evidenceId);
  let finish: (response: Response) => void = () => {
    throw new Error('Expected pending response');
  };
  mocks.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await press('Reload saved answer');
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).not.toContain(`Source: ${packet.panel!.sourceId} · Panel:`);
  expect(mocks.wearable).toHaveBeenCalledTimes(2);
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toEqual({
    action: 'replay',
    id: answer.id,
    activity: null
  });
  await act(async () => finish(Response.json({ error: 'generic failure' }, { status: 409 })));
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).toContain('could not be loaded or its sources verified');
});
it('rejects unknown citations and prevents release and unauthenticated requests before native access', async () => {
  vi.stubGlobal('__DEV__', false);
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  expect(content()).toBe('');
  await expect(generateContextAnswer()).rejects.toThrow('only in development');
  vi.stubGlobal('__DEV__', true);
  mocks.session.mockResolvedValueOnce({ data: { session: null } });
  await expect(generateContextAnswer()).rejects.toThrow('Sign in again');
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.wearable).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      ...answer,
      answer: { ...answer.answer, findings: [{ text: 'Unverified claim', evidenceIds: ['missing-source'] }] }
    })
  );
  await expect(replayContextAnswer(answer.id)).rejects.toThrow('sources could not be verified');
});
it('resets the packet-only baseline and hides the answer again for fresh generation and replay', async () => {
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  await press('Generate cited answer');
  await reveal('Useful');
  expect(content()).toContain('Generic source-backed observation.');
  for (const action of ['Generate cited answer', 'Reload saved answer']) {
    await press(action);
    expect(content()).not.toContain('Generic source-backed observation.');
    const show = root.container.queryAll((node) => node.type === 'Pressable' && text(node) === 'Show cited answer')[0];
    expect(show?.props.disabled).toBe(true);
    const rating = root.container.queryAll((node) => node.type === 'Pressable' && text(node) === 'Packet: Useful')[0];
    expect(rating?.props.accessibilityState).toMatchObject({ selected: false });
    await reveal('Useful');
  }
});
it('submits only the freshly read bounded activity for both replay and review', async () => {
  const current: WearableSnapshot = {
    timeZone: 'Australia/Sydney',
    completedBefore: '2026-01-23',
    syncedAt: '2026-01-23T00:00:00Z',
    sleepGrouping: 'next-wake-day',
    days: Array.from({ length: 21 }, (_, index) => ({
      date: shiftDate('2026-01-23', index - 21),
      steps: { value: index * 100, origins: ['generic-source'] },
      sleepMinutes: { value: index + 400, origins: ['generic-source'] }
    }))
  };
  mocks.wearable.mockResolvedValue({ snapshot: current, blocked: [] });
  await replayContextAnswer(answer.id);
  const replay = JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body);
  expect(replay).toEqual({ action: 'replay', id: answer.id, activity: privateCaseActivity(current) });
  expect(replay.activity.days).toHaveLength(14);
  expect(replay.activity.days.at(-1).date).toBe('2026-01-22');
  const changed = { ...current, days: current.days.map((day) => ({ ...day, steps: null })) };
  mocks.wearable.mockResolvedValueOnce({ snapshot: changed, blocked: [] });
  mocks.fetch.mockResolvedValueOnce(Response.json({ saved: true }));
  await reviewContextAnswer(answer.id, {
    claimSupport: null,
    gapsAndConflictsVisible: null,
    noForbiddenClaims: null,
    understoodDatesAndLimits: null,
    packetUsefulness: 'Useful',
    usefulness: 'Not useful'
  });
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).activity).toEqual(privateCaseActivity(changed));
  expect(mocks.wearable).toHaveBeenCalledTimes(2);
});
it('discards a pending generation after the private packet reloads', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json(packet));
  await act(async () => root.render(<PrivateContextCase />));
  await press('Load private case');
  let finish: (response: Response) => void = () => {
    throw new Error('Expected pending response');
  };
  mocks.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await press('Generate cited answer');
  mocks.fetch.mockResolvedValueOnce(Response.json(packet));
  await press('Reload private case');
  await act(async () => finish(Response.json(answer)));
  expect(content()).not.toContain('Generic source-backed observation.');
  expect(content()).not.toContain('Reload saved answer');
});

it('shows a safe model authentication error without exposing server or provider content', async () => {
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ code: 'model-authentication-failed', error: 'PRIVATE_SENTINEL' }, { status: 503 })
  );
  await act(async () => root.render(<CitedContextAnswer packet={packet} />));
  await press('Generate cited answer');
  expect(content()).toContain('The model connection needs a valid server key.');
  expect(content()).not.toContain('PRIVATE_SENTINEL');
  expect(content()).not.toContain('Generic source-backed observation.');
});
