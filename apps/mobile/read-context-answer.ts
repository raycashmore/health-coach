import { contextAnswerReviewSchema, contextAnswerSnapshotSchema } from '@health-coach/health-core/lab-context-answer';
import type { ContextAnswerReview } from '@health-coach/health-core/lab-context-answer';
import { privateCaseActivity } from './read-private-context';
import { readWearableSnapshot } from './read-wearable-snapshot';
import { supabase } from './supabase-client';

async function postAnswer(action: 'generate' | 'replay' | 'review' | 'latest', payload: () => Promise<object>) {
  if (!__DEV__) throw new Error('The cited answer is available only in development.');
  const serverUrl = process.env.EXPO_PUBLIC_HEALTH_COACH_API_URL;
  if (!serverUrl || !/^https?:\/\//.test(serverUrl))
    throw new Error('Configure the Health Coach server URL to use the cited answer.');
  const session = await supabase?.auth.getSession().catch(() => null);
  if (!session?.data.session) throw new Error('Sign in again before using the cited answer.');
  let modelAuthenticationFailed = false;
  try {
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/lab-context/answer`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.data.session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...(await payload()) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(action === 'generate' ? 120_000 : 15_000)
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      modelAuthenticationFailed =
        typeof body === 'object' && body !== null && 'code' in body && body.code === 'model-authentication-failed';
      throw new Error('Request failed');
    }
    return body;
  } catch {
    if (modelAuthenticationFailed)
      throw new Error('The model connection needs a valid server key. No answer was generated.');
    throw new Error(
      action === 'review'
        ? 'The review could not be saved. Please try again.'
        : 'The cited answer could not be loaded or its sources verified. Please try again.'
    );
  }
}

export async function readLatestContextAnswer() {
  const body = await postAnswer('latest', async () => ({ activity: await currentActivity() }));
  if (typeof body === 'object' && body !== null && 'snapshot' in body && body.snapshot === null) return null;
  return verifiedAnswer(body);
}

export async function generateContextAnswer() {
  const body = await postAnswer('generate', async () => ({ activity: await currentActivity() }));
  return verifiedAnswer(body);
}

export async function replayContextAnswer(id: string) {
  const snapshot = verifiedAnswer(await postAnswer('replay', async () => ({ id, activity: await currentActivity() })));
  if (snapshot.id !== id) throw new Error('The saved answer response did not match this run.');
  return snapshot;
}

export async function reviewContextAnswer(id: string, review: ContextAnswerReview) {
  const checked = contextAnswerReviewSchema.parse(review);
  const body = await postAnswer('review', async () => ({ id, review: checked, activity: await currentActivity() }));
  if (typeof body !== 'object' || body === null || !('saved' in body) || body.saved !== true)
    throw new Error('The review response could not be verified.');
}

async function currentActivity() {
  try {
    const { snapshot } = await readWearableSnapshot();
    return privateCaseActivity(snapshot);
  } catch {
    // The server decides whether unavailable activity can verify the saved packet.
    return null;
  }
}

function verifiedAnswer(body: unknown) {
  const result = contextAnswerSnapshotSchema.safeParse(body);
  if (!result.success || result.data.packet.kind !== 'private-context')
    throw new Error('The cited answer response could not be verified.');
  const snapshot = result.data;
  const ids = new Set([
    ...(snapshot.packet.panel?.results.map((result) => result.evidenceId) ?? []),
    ...snapshot.packet.windows.map((window) => window.id),
    ...snapshot.packet.notes.sections.map((section) => section.evidenceId)
  ]);
  if (snapshot.answer.findings.some((finding) => finding.evidenceIds.some((id) => !ids.has(id))))
    throw new Error('The cited answer sources could not be verified.');
  return snapshot;
}
