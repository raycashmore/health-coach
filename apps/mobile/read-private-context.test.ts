import { expect, it, vi } from 'vitest';
import type { WearableSnapshot } from '@health-coach/health-core/wearable-review';
import { shiftDate } from '@health-coach/health-core/wearable-review';
vi.mock('./supabase-client', () => ({ supabase: null }));
import { privateCaseActivity } from './read-private-context';

it('keeps steps on their activity date and sleep on its wake date, excluding today', () => {
  const snapshot: WearableSnapshot = {
    timeZone: 'Australia/Sydney',
    completedBefore: '2026-01-23',
    syncedAt: '2026-01-23T00:00:00Z',
    sleepGrouping: 'next-wake-day',
    days: Array.from({ length: 21 }, (_, index) => ({
      date: shiftDate('2026-01-23', index - 21),
      steps: { value: index === 7 ? 0 : index * 100, origins: ['generic-source'] },
      sleepMinutes: { value: 400 + index, origins: ['generic-source'] }
    }))
  };
  const activity = privateCaseActivity(snapshot);
  expect(activity.timeZone).toBe(snapshot.timeZone);
  expect(activity.days).toHaveLength(14);
  expect(activity.days[0]).toEqual({ date: '2026-01-09', steps: 0, sleepMinutes: 406 });
  expect(activity.days.at(-1)).toEqual({ date: '2026-01-22', steps: 2000, sleepMinutes: 419 });
  expect(activity.days.some((day) => day.date === snapshot.completedBefore)).toBe(false);
  expect(privateCaseActivity({ ...snapshot, sleepGrouping: undefined }).days[0]?.sleepMinutes).toBe(407);
});
