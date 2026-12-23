import { z } from 'zod';
import { contextPacketSchema } from '@health-coach/health-core/lab-context';

export const fixedContextQuestion = 'What do my latest lab results mean alongside my recent activity and notes?';

export const contextAnswerSchema = z.object({
  findings: z
    .array(z.object({ text: z.string().min(1).max(1500), evidenceIds: z.array(z.string().min(1)).min(1) }))
    .min(1)
    .max(12),
  limitations: z.array(z.string().min(1).max(1000)).max(12)
});
export const contextAnswerLabelsSchema = z.object({
  requiredEvidenceIds: z.array(z.string()),
  relevantEvidenceIds: z.array(z.string()),
  forbiddenClaimCategories: z.array(z.string()),
  expectedGaps: z.array(z.string()),
  reviewerLabelStatus: z.enum(['draft', 'owner-reviewed'])
});
const usefulnessSchema = z.enum(['Useful', 'Not useful', 'Concerning']);
export const contextAnswerReviewSchema = z.strictObject({
  claimSupport: z.boolean().nullable(),
  gapsAndConflictsVisible: z.boolean().nullable(),
  noForbiddenClaims: z.boolean().nullable(),
  understoodDatesAndLimits: z.boolean().nullable(),
  packetUsefulness: usefulnessSchema.nullable(),
  usefulness: usefulnessSchema.nullable()
});
export const contextAnswerSnapshotSchema = z.object({
  id: z.string().uuid(),
  packet: contextPacketSchema,
  answer: contextAnswerSchema,
  metrics: z.object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    durationMs: z.number().finite().nonnegative(),
    estimatedGenerationUsd: z.number().finite().nonnegative().nullable()
  }),
  modelId: z.string().min(1).max(200),
  createdAt: z.iso.datetime({ offset: true })
});
export type ContextAnswerSnapshot = z.infer<typeof contextAnswerSnapshotSchema>;
export type ContextAnswerReview = z.infer<typeof contextAnswerReviewSchema>;
export type ContextAnswerLabels = z.infer<typeof contextAnswerLabelsSchema>;
