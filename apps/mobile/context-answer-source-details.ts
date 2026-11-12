import type { ContextPacket } from '@health-coach/health-core/lab-context';
import { formatMetric } from './format';

export function contextAnswerSourceDetails(packet: ContextPacket, id: string): string[] {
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
