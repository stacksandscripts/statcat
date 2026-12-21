import { getBusinessSettings } from '@/lib/settings/business';
import { formatTime } from './days';
import { todayIn } from './today-in';

// Kept apart so a client component can reckon the day without the database.
export { todayIn };

/** Today in the business's timezone, as its day runs (it may end after midnight). */
export async function businessToday(now: Date = new Date()): Promise<string> {
  const { timezone, dayEndsHour } = await getBusinessSettings();
  return todayIn(timezone, now, dayEndsHour);
}

/** A stored moment in the shop's time: "Wed 4 Nov 2026, 20:15". */
export function shopTime(at: Date, timeZone: string): string {
  return formatTime(at, timeZone);
}
