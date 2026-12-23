import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { contextAnswerReviewSchema } from '@health-coach/health-core/lab-context-answer';
import { privateContextBodySchema, loadPrivateContextPacket } from '../../../../lib/lab-context/private-packet';
import { answerRuntime } from '../../../../lib/lab-context/answer-runtime';
import { runPacketAnswer } from '../../../../lib/lab-context/packet-answer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const bodySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('latest'), activity: privateContextBodySchema.shape.activity }),
  z.strictObject({ action: z.literal('generate'), activity: privateContextBodySchema.shape.activity }),
  z.strictObject({
    action: z.literal('replay'),
    id: z.string().uuid(),
    activity: privateContextBodySchema.shape.activity
  }),
  z.strictObject({
    action: z.literal('review'),
    id: z.string().uuid(),
    review: contextAnswerReviewSchema,
    activity: privateContextBodySchema.shape.activity
  })
]);
function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('invalid-body');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16384) {
        await reader.cancel();
        throw new Error('body-too-large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return bodySchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== 'development' || !process.env.HEALTH_COACH_LAB_ANSWER_CONFIG)
    return reply({ error: 'The cited answer needs an approved local run configuration.' }, 404);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const ownerId = process.env.HEALTH_RECORD_OWNER_ID;
  if (!url || !key || !ownerId) return reply({ error: 'Owner authentication is not configured.' }, 503);
  const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return reply({ error: 'Sign in to review a cited answer.' }, 401);
  try {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const identity = await client.auth.getUser(token);
    if (identity.error || identity.data.user?.id !== ownerId) return reply({ error: 'Owner access required.' }, 401);
  } catch {
    return reply({ error: 'Owner sign-in could not be verified.' }, 503);
  }
  let body;
  try {
    if (new URL(request.url).search) throw new Error('invalid-query');
    body = await readBody(request);
  } catch {
    return reply({ error: 'Choose a bounded answer, replay or review action.' }, 400);
  }
  try {
    const execution = await answerRuntime(ownerId, body.activity);
    if (body.action === 'latest') {
      const latest = await execution.store.latest(ownerId, execution.isCurrent);
      return reply(latest ? latest.snapshot : { snapshot: null });
    }
    if (body.action === 'replay') {
      const { snapshot } = await execution.store.read(ownerId, body.id, execution.isCurrent);
      return reply(snapshot);
    }
    if (body.action === 'review') {
      await execution.store.review(ownerId, body.id, body.review, execution.isCurrent);
      return reply({ saved: true });
    }
    const now = new Date();
    const packet = await loadPrivateContextPacket(ownerId, execution.casePath, body.activity, now);
    const result = await runPacketAnswer(packet, {
      ownerId,
      model: await execution.model(),
      modelId: execution.config.modelId,
      store: execution.store,
      isCurrent: execution.isCurrent,
      labels: execution.config.labels,
      sourceContext: { activity: body.activity, asOf: now.toISOString() }
    });
    return reply(result.snapshot);
  } catch (error) {
    if (error instanceof Error && error.message === 'model-authentication-failed')
      return reply({ code: 'model-authentication-failed' }, 503);
    return reply(
      {
        error:
          'The answer could not be verified or saved. Check the approved run, budget and current sources before trying again.'
      },
      503
    );
  }
}
