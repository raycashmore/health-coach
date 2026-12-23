import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type { LanguageModel } from 'ai';
import { contextPacketSchema } from '@health-coach/health-core/lab-context';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import {
  contextAnswerLabelsSchema,
  contextAnswerSchema,
  fixedContextQuestion
} from '@health-coach/health-core/lab-context-answer';
import type { ContextAnswerLabels, ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import { preparedAnswerSchema } from './answer-snapshots';
import type { AnswerSnapshotStore, AnswerSourceContext, PacketFreshness, PreparedAnswer } from './answer-snapshots';
import { citationScore, retrievalScores } from './evaluate';
import { contextInstructions, inputTokenUpperBound } from './evidence';
import { defaultContextModel, generateContextAnswer } from './generate';

export const packetAnswerVersion = 'context-packet-answer-v1';
export const packetAnswerQuestion = fixedContextQuestion;

/** Preserve the inspected evidence and its provenance; no retrieval, recalculation or source discovery. */
export function packetAnswerEvidence(raw: ContextPacket) {
  const packet = contextPacketSchema.parse(raw);
  if (packet.laboratoryStatus !== 'available' || !packet.panel || !packet.panel.collectionDate)
    throw new Error('laboratory-evidence-unavailable');
  if (packet.activityStatus === 'unavailable' && packet.windows.length) throw new Error('invalid-activity-evidence');
  if (packet.notes.status === 'current' && (!packet.notes.revision || !packet.notes.publishedAt))
    throw new Error('invalid-notes-evidence');
  const evidenceIds = [
    ...packet.panel.results.map((result) => result.evidenceId),
    ...packet.windows.map((window) => window.id),
    ...packet.notes.sections.map((section) => section.evidenceId)
  ];
  if (!evidenceIds.length || evidenceIds.some((id) => !id) || new Set(evidenceIds).size !== evidenceIds.length)
    throw new Error('duplicate-or-empty-evidence-id');
  const prompt = JSON.stringify({ question: packetAnswerQuestion, packet });
  const inputTokenBound = inputTokenUpperBound(
    contextInstructions + prompt + JSON.stringify(z.toJSONSchema(contextAnswerSchema))
  );
  if (inputTokenBound > 12000) throw new Error('input-too-large');
  return { packet, prompt, evidenceIds, inputTokenBound };
}

export function packetAnswerScores(
  answer: ContextAnswerSnapshot['answer'],
  evidenceIds: string[],
  labels: ContextAnswerLabels | null
) {
  return {
    citationValidity: citationScore(answer, evidenceIds),
    labelStatus: labels?.reviewerLabelStatus ?? 'unlabelled',
    retrieval: labels?.reviewerLabelStatus === 'owner-reviewed' ? retrievalScores(evidenceIds, labels) : null,
    humanReview: 'unreviewed' as const
  };
}

export async function runPacketAnswer(
  raw: ContextPacket,
  dependencies: {
    ownerId: string;
    model: LanguageModel;
    modelId: string;
    store: AnswerSnapshotStore;
    isCurrent: PacketFreshness;
    labels?: ContextAnswerLabels | null;
    sourceContext?: AnswerSourceContext;
    generate?: typeof generateContextAnswer;
    now?: () => Date;
  }
) {
  const evidence = packetAnswerEvidence(raw);
  // Clone and validate before any asynchronous work; callers cannot alter labels after seeing the answer.
  const labels = dependencies.labels == null ? null : contextAnswerLabelsSchema.parse(dependencies.labels);
  const input: PreparedAnswer = preparedAnswerSchema.parse({
    packet: evidence.packet,
    prompt: evidence.prompt,
    system: contextInstructions,
    version: packetAnswerVersion,
    modelId: dependencies.modelId,
    labels,
    sourceContext: dependencies.sourceContext
  });
  if (!(await dependencies.isCurrent(evidence.packet, input.sourceContext))) throw new Error('stale-context-packet');
  const id = await dependencies.store.prepare(dependencies.ownerId, input);
  if (!(await dependencies.isCurrent(evidence.packet, input.sourceContext))) throw new Error('stale-context-packet');
  const started = performance.now();
  const result = await (dependencies.generate ?? generateContextAnswer)(evidence, dependencies.model);
  const durationMs = performance.now() - started;
  const answer = contextAnswerSchema.parse(result.answer);
  if (answer.findings.some((finding) => finding.evidenceIds.some((id) => !evidence.evidenceIds.includes(id))))
    throw new Error('invalid-citation');
  if (!(await dependencies.isCurrent(evidence.packet, input.sourceContext))) throw new Error('stale-context-packet');
  const snapshot: ContextAnswerSnapshot = {
    id,
    packet: evidence.packet,
    answer,
    modelId: dependencies.modelId,
    createdAt: (dependencies.now?.() ?? new Date()).toISOString(),
    metrics: {
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs,
      estimatedGenerationUsd:
        dependencies.modelId === defaultContextModel && result.inputTokens !== null && result.outputTokens !== null
          ? (result.inputTokens + 5 * result.outputTokens) / 1_000_000
          : null
    }
  };
  await dependencies.store.complete(dependencies.ownerId, snapshot, dependencies.isCurrent);
  return { snapshot, scores: packetAnswerScores(answer, evidence.evidenceIds, labels) };
}
