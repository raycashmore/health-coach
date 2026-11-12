import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ContextPacket } from '@health-coach/health-core/lab-context';
import type { ContextAnswerReview, ContextAnswerSnapshot } from '@health-coach/health-core/lab-context-answer';
import { fixedContextQuestion } from '@health-coach/health-core/lab-context-answer';
import { ActionButton } from './action-button';
import { ContextPacketEvidence } from './context-packet-evidence';
import { formatMetric } from './format';
import { generateContextAnswer, replayContextAnswer, reviewContextAnswer } from './read-context-answer';
import { SectionHeading } from './section-heading';
import { rule, typography } from './theme';

const emptyReview = {
  claimSupport: null,
  gapsAndConflictsVisible: null,
  noForbiddenClaims: null,
  understoodDatesAndLimits: null,
  packetUsefulness: null,
  usefulness: null
} satisfies ContextAnswerReview;
const ratings = ['Useful', 'Not useful', 'Concerning'] as const;
const humanChecks = [
  ['claimSupport', 'Are the claims supported by the cited sources?'],
  ['gapsAndConflictsVisible', 'Are gaps and conflicts visible?'],
  ['noForbiddenClaims', 'Does the answer avoid diagnosis and unsupported advice?'],
  ['understoodDatesAndLimits', 'Do you understand the dates and limits?']
] as const;

export function CitedContextAnswer({ packet }: { packet: ContextPacket }) {
  const [evidence, setEvidence] = useState<ContextPacket | null>(packet);
  const [snapshot, setSnapshot] = useState<ContextAnswerSnapshot | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [citation, setCitation] = useState<string | null>(null);
  const [review, setReview] = useState<ContextAnswerReview>({ ...emptyReview });
  const [busy, setBusy] = useState<'generate' | 'replay' | 'review' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const request = useRef(0);
  const pending = useRef(false);
  useEffect(
    () => () => {
      request.current += 1;
    },
    []
  );
  if (!__DEV__) return null;

  async function load(action: 'generate' | 'replay') {
    if (pending.current || (action === 'replay' && !savedId)) return;
    pending.current = true;
    const current = ++request.current;
    setSnapshot(null);
    setRevealed(false);
    setEvidence(null);
    setCitation(null);
    setReview({ ...emptyReview });
    setMessage(null);
    setBusy(action);
    try {
      const next = action === 'generate' ? await generateContextAnswer() : await replayContextAnswer(savedId!);
      if (current !== request.current) return;
      setSnapshot(next);
      setEvidence(next.packet);
      setSavedId(next.id);
    } catch (error) {
      if (current === request.current)
        setMessage(error instanceof Error ? error.message : 'The cited answer could not be loaded.');
    } finally {
      if (current === request.current) {
        pending.current = false;
        setBusy(null);
      }
    }
  }

  async function saveReview() {
    if (pending.current || !snapshot || !revealed || !review.packetUsefulness) return;
    pending.current = true;
    const current = ++request.current;
    setBusy('review');
    setMessage(null);
    try {
      await reviewContextAnswer(snapshot.id, review);
      if (current === request.current) setMessage('Review saved. Unanswered checks remain unreviewed.');
    } catch (error) {
      if (current === request.current) {
        setSnapshot(null);
        setRevealed(false);
        setEvidence(null);
        setCitation(null);
        setMessage(error instanceof Error ? error.message : 'The review could not be saved.');
      }
    } finally {
      if (current === request.current) {
        pending.current = false;
        setBusy(null);
      }
    }
  }

  return (
    <View style={styles.sections}>
      {evidence && !revealed ? <ContextPacketEvidence packet={evidence} /> : null}
      {snapshot && !revealed ? (
        <View style={styles.group}>
          <SectionHeading title="Evidence packet alone" />
          <Text style={typography.note}>
            Inspect this exact evidence packet and rate its usefulness before revealing the saved answer.
          </Text>
          {ratings.map((rating) => (
            <ActionButton
              key={rating}
              label={`Packet: ${rating}`}
              variant="secondary"
              disabled={busy !== null}
              selected={review.packetUsefulness === rating}
              onPress={() => setReview((previous) => ({ ...previous, packetUsefulness: rating }))}
            />
          ))}
          <ActionButton
            label="Show cited answer"
            disabled={busy !== null || review.packetUsefulness === null}
            onPress={() => {
              if (review.packetUsefulness !== null) setRevealed(true);
            }}
          />
        </View>
      ) : null}
      <View style={styles.group}>
        <SectionHeading title="Cited context answer" />
        <Text style={typography.body}>{fixedContextQuestion}</Text>
        <Text style={typography.note}>
          Generate one answer to this fixed question from a fresh evidence packet. This is a development experiment; it
          may be wrong. Check its sources and limits.
        </Text>
        <ActionButton
          label={busy === 'generate' ? 'Generating cited answer…' : 'Generate cited answer'}
          disabled={busy !== null}
          onPress={() => void load('generate')}
        />
        {savedId ? (
          <ActionButton
            label={busy === 'replay' ? 'Reloading saved answer…' : 'Reload saved answer'}
            disabled={busy !== null}
            variant="secondary"
            onPress={() => void load('replay')}
          />
        ) : null}
      </View>
      {snapshot && revealed ? (
        <View style={styles.group}>
          <SectionHeading title="Answer and sources" />
          <Text style={typography.meta}>
            Saved {snapshot.createdAt} · {snapshot.modelId}
          </Text>
          {snapshot.answer.findings.map((finding, index) => (
            <View key={index} style={styles.group}>
              <Text style={typography.body}>{finding.text}</Text>
              {finding.evidenceIds.map((id) => (
                <Text
                  key={id}
                  accessibilityRole="link"
                  style={typography.prompt}
                  accessibilityLabel={`Show source ${id}`}
                  onPress={() => setCitation(id)}
                >
                  Source: {id}
                </Text>
              ))}
            </View>
          ))}
          {citation ? (
            <View style={styles.group}>
              <SectionHeading title={`Source: ${citation}`} />
              {sourceDetails(snapshot.packet, citation).map((detail, index) => (
                <Text key={index} style={typography.body}>
                  {detail}
                </Text>
              ))}
            </View>
          ) : null}
          <SectionHeading title="Answer limits and gaps" />
          {snapshot.answer.limitations.map((limit, index) => (
            <Text key={index} style={typography.note}>
              {limit}
            </Text>
          ))}
          {snapshot.packet.limitations.map((limit, index) => (
            <Text key={`packet-${index}`} style={typography.note}>
              {limit}
            </Text>
          ))}
          <View style={rule.light} />
          <SectionHeading title="Compare usefulness" />
          <Text style={typography.note}>Evidence packet alone: {review.packetUsefulness}</Text>
          <View style={styles.group}>
            <Text style={typography.signal}>Cited answer</Text>
            {ratings.map((rating) => (
              <ActionButton
                key={rating}
                label={`Answer: ${rating}`}
                variant="secondary"
                disabled={busy !== null}
                selected={review.usefulness === rating}
                onPress={() => {
                  setReview((previous) => ({ ...previous, usefulness: rating }));
                  setMessage(null);
                }}
              />
            ))}
          </View>
          <Text style={typography.note}>Optional checks. Leave unanswered if you have not reviewed them.</Text>
          {humanChecks.map(([field, label]) => (
            <View key={field} style={styles.group}>
              <Text style={typography.signal}>{label}</Text>
              {([true, false] as const).map((value) => (
                <ActionButton
                  key={String(value)}
                  label={value ? 'Yes' : 'No'}
                  accessibilityLabel={`${label} ${value ? 'Yes' : 'No'}`}
                  variant="secondary"
                  disabled={busy !== null}
                  selected={review[field] === value}
                  onPress={() => {
                    setReview((previous) => ({ ...previous, [field]: previous[field] === value ? null : value }));
                    setMessage(null);
                  }}
                />
              ))}
            </View>
          ))}
          <ActionButton
            label={busy === 'review' ? 'Saving review…' : 'Save answer review'}
            disabled={busy !== null}
            onPress={() => void saveReview()}
          />
        </View>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={typography.note}>
          {message}
        </Text>
      ) : null}
      {evidence && revealed ? <ContextPacketEvidence packet={evidence} /> : null}
    </View>
  );
}

function sourceDetails(packet: ContextPacket, id: string): string[] {
  const result = packet.panel?.results.find((entry) => entry.evidenceId === id);
  if (result && packet.panel)
    return [
      `${result.name}: ${result.value} ${result.unit}`,
      `Collected ${packet.panel.collectionDate ?? 'unknown'} · Source range: ${result.referenceRange ?? 'not supplied'}`,
      `Source: ${packet.panel.sourceId} · Panel: ${packet.panel.id} · Result: ${result.id}`
    ];
  const window = packet.windows.find((entry) => entry.id === id);
  if (window)
    return [
      `${window.id === 'activity-collection' ? 'Before collection' : 'Before this request'}: ${window.start} – ${window.end} · ${window.timeZone}`,
      `Steps ${window.coveredStepsDays}/${window.expectedDays} days · Sleep ${window.coveredSleepDays}/${window.expectedDays} days · Snapshot: ${packet.activitySnapshotId}`,
      ...window.days.map(
        (day) =>
          `${day.date} · Steps: ${day.steps === null ? 'unknown' : formatMetric('steps', day.steps)} · Sleep: ${day.sleepMinutes === null ? 'unknown' : formatMetric('sleepMinutes', day.sleepMinutes)}`
      )
    ];
  const section = packet.notes.sections.find((entry) => entry.evidenceId === id);
  if (section)
    return [
      section.headingPath.join(' / ') || 'Untitled section',
      section.text,
      `Document: ${section.documentId} · Section: ${section.id} · Lines ${section.startLine}–${section.endLine}`,
      `Authored: ${section.authoredDate ?? 'unknown; chronology unverified'} · Revision: ${packet.notes.revision} · Checked: ${packet.notes.checkedAt}`
    ];
  return ['This source could not be verified.'];
}
const styles = StyleSheet.create({ sections: { gap: 28 }, group: { gap: 12 } });
