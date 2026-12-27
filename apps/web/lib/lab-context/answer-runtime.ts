import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gateway, wrapLanguageModel } from 'ai';
import { z } from 'zod';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import { snapshotSchema } from '@health-coach/health-core/lab-context';
import { contextAnswerLabelsSchema } from '@health-coach/health-core/lab-context-answer';
import { createAnswerSnapshotStore } from './answer-snapshots';
import type { PacketFreshness } from './answer-snapshots';
import { loadPrivateContextPacket } from './private-packet';
import { defaultContextModel } from './generate';
import { withLiveBudget } from './live-budget';

const approvalSchema = z.strictObject({
  approved: z.literal(true),
  destination: z.literal('vercel-ai-gateway/openai'),
  modelId: z.literal(defaultContextModel),
  reasoning: z.literal('medium'),
  sourceManifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  outputDirectory: z.string().refine(path.isAbsolute),
  allowanceUsd: z.number().positive().max(5),
  maxCalls: z.number().int().min(1).max(8),
  labels: contextAnswerLabelsSchema.nullable()
});

function comparable(packet: ContextPacket) {
  return JSON.stringify({ ...packet, caseId: null, activitySnapshotId: null });
}

/** No configuration is created here: the owner must approve the exact local run first. */
export async function answerRuntime(ownerId: string, currentActivity: z.infer<typeof snapshotSchema> | null) {
  const configPath = process.env.HEALTH_COACH_LAB_ANSWER_CONFIG;
  const casePath = process.env.HEALTH_COACH_PRIVATE_CASE_PATH;
  if (!configPath || !path.isAbsolute(configPath) || !casePath || !path.isAbsolute(casePath))
    throw new Error('answer-run-not-configured');
  const bytes = await readFile(configPath);
  if (bytes.byteLength > 16384) throw new Error('invalid-answer-approval');
  const config = approvalSchema.parse(JSON.parse(bytes.toString('utf8')));
  const store = createAnswerSnapshotStore(config.outputDirectory);
  const manifestCurrent = async () =>
    createHash('sha256')
      .update(await readFile(casePath))
      .digest('hex') === config.sourceManifestSha256;
  const isCurrent: PacketFreshness = async (packet, sourceContext) => {
    try {
      if (!sourceContext || !(await manifestCurrent())) return false;
      const activityEvidence = (activity: typeof currentActivity) =>
        activity ? { timeZone: activity.timeZone, days: activity.days } : null;
      if (
        JSON.stringify(activityEvidence(currentActivity)) !== JSON.stringify(activityEvidence(sourceContext.activity))
      )
        return false;
      const current = await loadPrivateContextPacket(
        ownerId,
        casePath,
        sourceContext.activity,
        new Date(sourceContext.asOf)
      );
      return comparable(current) === comparable(packet);
    } catch {
      return false;
    }
  };
  return {
    config,
    store,
    isCurrent,
    casePath,
    async model() {
      if (!(await manifestCurrent()) || !(await readFile(configPath)).equals(bytes))
        throw new Error('answer-approval-changed');
      if (!process.env.AI_GATEWAY_API_KEY) throw new Error('gateway-key-required');
      const response = await fetch('https://ai-gateway.vercel.sh/v1/models', {
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('catalog-unavailable');
      const catalog = z
        .object({
          data: z.array(z.object({ id: z.string(), pricing: z.unknown() }))
        })
        .parse(await response.json());
      const selected = catalog.data.find((entry) => entry.id === config.modelId);
      const pricing = z.object({ input: z.string(), output: z.string() }).safeParse(selected?.pricing);
      if (!pricing.success || Number(pricing.data.input) !== 0.000001 || Number(pricing.data.output) !== 0.000005)
        throw new Error('catalog-contract-changed');
      const access = await fetch('https://ai-gateway.vercel.sh/v1/credits', {
        headers: { Authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      });
      if (access.status === 401 || access.status === 403) throw new Error('model-authentication-failed');
      if (!access.ok) throw new Error('model-access-unavailable');
      return wrapLanguageModel({
        model: gateway(config.modelId),
        middleware: {
          specificationVersion: 'v4',
          transformParams: async ({ params }) => ({
            ...params,
            providerOptions: {
              ...params.providerOptions,
              gateway: { ...params.providerOptions?.gateway, only: ['openai'] },
              openai: { ...params.providerOptions?.openai, serviceTier: 'default' }
            }
          }),
          wrapGenerate: async ({ doGenerate }) => {
            return withLiveBudget(
              path.join(config.outputDirectory, 'paid-budget'),
              config.allowanceUsd,
              async () => {
                if (!(await manifestCurrent()) || !(await readFile(configPath)).equals(bytes))
                  throw new Error('answer-approval-changed');
                return doGenerate();
              },
              config.maxCalls
            );
          }
        }
      });
    }
  };
}
