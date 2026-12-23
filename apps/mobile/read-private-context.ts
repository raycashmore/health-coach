import { snapshotSchema } from '@health-coach/health-core/lab-context';
import type { WearableSnapshot } from '@health-coach/health-core/wearable-review';
import { shiftDate } from '@health-coach/health-core/wearable-review';

export function privateCaseActivity(snapshot: WearableSnapshot) {
  const start = shiftDate(snapshot.completedBefore, -14);
  const wakeDaySleep = snapshot.sleepGrouping === 'next-wake-day';
  return snapshotSchema.parse({
    // The server replaces this unassigned ID with a fresh snapshot identifier.
    id: '00000000-0000-4000-8000-000000000000',
    timeZone: snapshot.timeZone,
    days: snapshot.days
      .filter((day) => day.date >= start && day.date < snapshot.completedBefore)
      .map((day) => ({
        date: day.date,
        steps: day.steps?.value ?? null,
        sleepMinutes:
          (wakeDaySleep ? snapshot.days.find((source) => source.date === shiftDate(day.date, -1)) : day)?.sleepMinutes
            ?.value ?? null
      }))
  });
}
