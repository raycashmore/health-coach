import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextAnswerReviewSchema } from '@health-coach/health-core/lab-context-answer';
import { createAnswerSnapshotStore } from './answer-snapshots';
import { packetAnswerEvidence, packetAnswerQuestion, packetAnswerScores, runPacketAnswer } from './packet-answer';
import { loadSyntheticContextPacket } from './synthetic-packet';
import { fakeContextModel } from '../../scripts/lab-context-fixtures';

const ownerId = '00000000-0000-4000-8000-000000000001';
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function setup() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'packet-answer-')));
  directories.push(directory);
  return {
    directory,
    packet: await loadSyntheticContextPacket(ownerId, 'prepared'),
    store: createAnswerSnapshotStore(directory, { isIgnored: async () => true }),
    model: fakeContextModel(),
    modelId: 'test/fake',
    ownerId,
    isCurrent: async () => true
  };
}
const answer = {
  findings: [{ text: 'The supplied source reports this value.', evidenceIds: ['lab-1'] }],
  limitations: ['Coverage is limited.']
};

describe('answer over a frozen context packet', () => {
  it('generates once from the exact inspected packet, with source status and limitations and no retrieval', async () => {
    const dependencies = await setup();
    const { snapshot, scores } = await runPacketAnswer(dependencies.packet, dependencies);
    expect(dependencies.model.doGenerateCalls).toHaveLength(1);
    const replay = await dependencies.store.read(ownerId, snapshot.id, dependencies.isCurrent);
    expect(replay.input.packet).toEqual(dependencies.packet);
    expect(JSON.parse(replay.input.prompt)).toEqual({ question: packetAnswerQuestion, packet: dependencies.packet });
    expect(replay.input).toMatchObject({ version: 'context-packet-answer-v1', labels: null });
    expect(scores).toMatchObject({ humanReview: 'unreviewed', labelStatus: 'unlabelled', retrieval: null });
    expect(snapshot.metrics.estimatedGenerationUsd).toBeNull();
  });
  it('refuses ambiguous laboratories, duplicate IDs and oversized evidence before model dispatch', async () => {
    const dependencies = await setup();
    const ambiguous = await loadSyntheticContextPacket(ownerId, 'ambiguous-dates');
    await expect(runPacketAnswer(ambiguous, dependencies)).rejects.toThrow('laboratory-evidence-unavailable');
    dependencies.packet.panel!.results[0]!.evidenceId = 'activity-request';
    await expect(runPacketAnswer(dependencies.packet, dependencies)).rejects.toThrow('duplicate-or-empty-evidence-id');
    dependencies.packet.panel!.results[0]!.evidenceId = 'lab-1';
    dependencies.packet.limitations.push('x'.repeat(13000));
    await expect(runPacketAnswer(dependencies.packet, dependencies)).rejects.toThrow('input-too-large');
    expect(dependencies.model.doGenerateCalls).toHaveLength(0);
  });
  it('carries unavailable activity and notes through generation without inventing evidence IDs', async () => {
    const packet = await loadSyntheticContextPacket(ownerId, 'activity-unavailable');
    const evidence = packetAnswerEvidence(packet);
    expect(evidence.evidenceIds).not.toContain('activity-request');
    expect(JSON.parse(evidence.prompt).packet.activityStatus).toBe('unavailable');
    const missingNotes = await loadSyntheticContextPacket(ownerId, 'notes-unavailable');
    expect(packetAnswerEvidence(missingNotes).evidenceIds.some((id) => id.startsWith('note-'))).toBe(false);
  });
  it('rejects invalid citations even from an injected generator, and refuses a changed source after generation', async () => {
    const dependencies = await setup();
    await expect(
      runPacketAnswer(dependencies.packet, {
        ...dependencies,
        generate: async () => ({
          answer: { ...answer, findings: [{ text: 'Unsupported.', evidenceIds: ['missing'] }] },
          inputTokens: 1,
          outputTokens: 1
        })
      })
    ).rejects.toThrow('invalid-citation');
    let checks = 0;
    await expect(
      runPacketAnswer(dependencies.packet, {
        ...dependencies,
        isCurrent: async () => ++checks < 3,
        generate: async () => ({ answer, inputTokens: 1, outputTokens: 1 })
      })
    ).rejects.toThrow('stale-context-packet');
  });
  it('freezes labels durably before dispatch and reports draft retrieval labels as unreviewed', async () => {
    const dependencies = await setup();
    const labels = {
      requiredEvidenceIds: ['lab-1'],
      relevantEvidenceIds: ['lab-1'],
      forbiddenClaimCategories: [],
      expectedGaps: [],
      reviewerLabelStatus: 'draft' as const
    };
    const prepare = vi.spyOn(dependencies.store, 'prepare');
    const result = await runPacketAnswer(dependencies.packet, {
      ...dependencies,
      labels,
      generate: async () => {
        const id = await prepare.mock.results[0]!.value;
        const saved = JSON.parse(await readFile(path.join(dependencies.directory, ownerId, id, 'input.json'), 'utf8'));
        expect(saved.labels).toEqual(labels);
        labels.requiredEvidenceIds.push('not-frozen');
        return { answer, inputTokens: 100, outputTokens: 20 };
      }
    });
    expect(result.scores.retrieval).toBeNull();
    expect(
      (await dependencies.store.read(ownerId, result.snapshot.id, dependencies.isCurrent)).input.labels!
        .requiredEvidenceIds
    ).toEqual(['lab-1']);
    expect(
      packetAnswerScores(answer, ['lab-1'], { ...labels, reviewerLabelStatus: 'owner-reviewed' }).retrieval!
        .requiredPassageRecall
    ).toBe(0.5);
  });
  it.each(['answerable', 'missing', 'conflicting', 'corrected'] as const)(
    'preserves the %s case family through a deterministic test-only answer boundary',
    async (family) => {
      const dependencies = await setup();
      const packet = await loadSyntheticContextPacket(
        ownerId,
        family === 'missing' ? 'notes-unavailable' : family === 'corrected' ? 'corrected-notes' : 'prepared'
      );
      if (family === 'answerable') {
        packet.notes.sections = packet.notes.sections.slice(0, 1);
        packet.notes.omittedSections = (packet.notes.omittedSections ?? 0) + 1;
        packet.notes.undatedCount = 1;
      }
      // This stub exercises evidence transport and replay only; it makes no model-quality claim.
      const testOnlyGenerate: NonNullable<Parameters<typeof runPacketAnswer>[1]['generate']> = async (evidence) => {
        const supplied = JSON.parse(evidence.prompt).packet as typeof packet;
        return {
          answer: {
            findings: supplied.notes.sections.length
              ? supplied.notes.sections.map((section) => ({ text: section.text, evidenceIds: [section.evidenceId] }))
              : [{ text: 'Laboratory values are supplied; notes are unavailable.', evidenceIds: ['lab-1'] }],
            limitations: ['Deterministic synthetic test output; human review remains required.']
          },
          inputTokens: 10,
          outputTokens: 10
        };
      };
      const result = await runPacketAnswer(packet, { ...dependencies, generate: testOnlyGenerate });
      expect(result.scores.humanReview).toBe('unreviewed');
      expect(result.scores.retrieval).toBeNull();
      expect(result.scores.citationValidity).toBe(1);
      const text = result.snapshot.answer.findings.map((finding) => finding.text).join(' ');
      if (family === 'missing') expect(text).toContain('notes are unavailable');
      if (family === 'conflicting') expect(text).toContain('This conflicts');
      if (family === 'corrected') {
        expect(text).toContain('earlier statement was mistaken');
        expect(text).not.toContain('routine may have changed');
      }
      if (family === 'answerable') expect(result.snapshot.packet.notes.sections).toHaveLength(1);
      expect((await dependencies.store.read(ownerId, result.snapshot.id, dependencies.isCurrent)).snapshot).toEqual(
        result.snapshot
      );
    }
  );
  it('copies the server source context before async checks and retains it for fail-closed replay', async () => {
    const dependencies = await setup();
    const sourceContext = { activity: null, asOf: dependencies.packet.asOf };
    const expected = { ...sourceContext };
    const result = await runPacketAnswer(dependencies.packet, {
      ...dependencies,
      sourceContext,
      isCurrent: async (_packet, savedContext) => {
        sourceContext.asOf = '2027-01-01T00:00:00Z';
        expect(savedContext).toEqual(expected);
        return true;
      }
    });
    const replay = await dependencies.store.read(ownerId, result.snapshot.id, async (_packet, savedContext) => {
      expect(savedContext).toEqual(expected);
      return true;
    });
    expect(replay.input.sourceContext).toEqual(expected);
    const model = fakeContextModel();
    await expect(
      runPacketAnswer(dependencies.packet, { ...dependencies, model, isCurrent: async () => false })
    ).rejects.toThrow('stale-context-packet');
    expect(model.doGenerateCalls).toHaveLength(0);
  });
  it('accepts a usefulness rating without claiming the other human checks passed', () => {
    const review = contextAnswerReviewSchema.parse({
      claimSupport: null,
      gapsAndConflictsVisible: null,
      noForbiddenClaims: null,
      understoodDatesAndLimits: null,
      packetUsefulness: 'Useful',
      usefulness: 'Not useful'
    });
    expect(review.claimSupport).toBeNull();
    expect(review.packetUsefulness).not.toBe(review.usefulness);
  });
});
