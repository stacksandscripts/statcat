import type { Grouping, PeriodRow } from './queries';
import type { DaySummaryPoint } from './summary';

/**
 * How days and periods read in a report, shared by the page and the PDF so the
 * two cannot describe the same day differently.
 *
 * Dates are formatted by hand from their parts, in UTC, rather than through
 * Intl: a business date is a calendar label, and nothing here may shift it by
 * a timezone or vary with the server's locale.
 */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function parts(date: string): { year: number; month: number; day: number; weekday: number } {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
  return { year: year!, month: month!, day: day!, weekday };
}

/** "Sun 25 Oct 2026". */
export function formatDay(date: string): string {
  const { year, month, day, weekday } = parts(date);
  return `${WEEKDAYS[weekday]} ${day} ${MONTHS[month - 1]} ${year}`;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** "Sun 25 Oct": a day in a list whose year is already plain from its heading. */
export function formatShortDay(date: string): string {
  const { month, day, weekday } = parts(date);
  return `${WEEKDAYS[weekday]} ${day} ${MONTHS[month - 1]}`;
}

/** "25 Oct": a chart's axis label. */
export function formatDayMonth(date: string): string {
  const { month, day } = parts(date);
  return `${day} ${MONTHS[month - 1]}`;
}

/** The day's name in full, "Sunday", for the line above a day's title. */
export function weekdayName(date: string): string {
  return WEEKDAY_NAMES[parts(date).weekday]!;
}

/** "25 October 2026": a day as a page's title. */
export function formatLongDate(date: string): string {
  const { year, month, day } = parts(date);
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

/** "Sun 25 Oct 2026": the day a moment fell on, by the shop's clock. */
export function formatDayOf(at: Date, timeZone: string): string {
  return formatDay(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at),
  );
}

/**
 * A moment as the shop's clock read it: "Wed 4 Nov 2026, 20:15". Times are
 * stored in UTC, and printed as such they read hours out, and sometimes on the
 * next day, for an entry made in the evening.
 */
export function formatTime(at: Date, timeZone: string): string {
  const read = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, ...options }).format(at);
  const date = read({ year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = read({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${formatDay(date)}, ${time}`;
}

/**
 * "Mon 2 Nov" in the current year and "Fri 1 Jan 2027" in any other: a list
 * of recent entries does not need its year on every row, and one that reaches
 * into another year must say so.
 */
export function formatNearDay(date: string, today: string): string {
  return date.slice(0, 4) === today.slice(0, 4) ? formatShortDay(date) : formatDay(date);
}

/** "27 Oct – 2 Nov 2026", or with both years when the span crosses one. */
export function formatSpan(from: string, to: string): string {
  const a = parts(from);
  const b = parts(to);
  const start =
    a.year === b.year
      ? `${a.day} ${MONTHS[a.month - 1]}`
      : `${a.day} ${MONTHS[a.month - 1]} ${a.year}`;
  return `${start} – ${b.day} ${MONTHS[b.month - 1]} ${b.year}`;
}

/**
 * A range as it is said aloud when it has a plain name, or null when it has
 * none: "November 2026" for a whole month, "2026" for a whole year, the day
 * for a single day. The range picker shows this where no quick range matches.
 */
export function spanName(from: string, to: string): string | null {
  if (from === to) return formatDay(from);
  const a = parts(from);
  const b = parts(to);
  const lastOfMonth = new Date(Date.UTC(b.year, b.month, 0)).getUTCDate();
  if (a.day !== 1 || b.day !== lastOfMonth || a.year !== b.year) return null;
  if (a.month === b.month) return `${MONTH_NAMES[a.month - 1]} ${a.year}`;
  if (a.month === 1 && b.month === 12) return String(a.year);
  return null;
}

/**
 * A period's name in words. The ISO week label ("2026-W44") is exact but has
 * to be decoded; the dates it covers do not. Weeks still run Monday to Sunday,
 * so New Year's week is named by its dates in both years rather than filed
 * under either.
 */
export function periodName(
  period: Pick<PeriodRow, 'bucketStart' | 'bucketEnd'>,
  grouping: Grouping,
): string {
  const { year, month } = parts(period.bucketStart);
  switch (grouping) {
    case 'day':
      return formatDay(period.bucketStart);
    case 'week':
      return formatSpan(period.bucketStart, period.bucketEnd);
    case 'month':
      return `${MONTH_NAMES[month - 1]} ${year}`;
    case 'quarter':
      return `Q${Math.floor((month - 1) / 3) + 1} ${year}`;
    case 'year':
      return String(year);
  }
}

/**
 * A period's label on a chart's axis: short, and in words. "4 Nov" for a day
 * or the week starting then, "Nov 2026" for a month; quarters and years are
 * short already. The full name is in the chart's tooltip.
 */
export function axisLabel(bucketStart: string, grouping: Grouping): string {
  const { year, month } = parts(bucketStart);
  switch (grouping) {
    case 'day':
    case 'week':
      return formatDayMonth(bucketStart);
    case 'month':
      return `${MONTHS[month - 1]} ${year}`;
    case 'quarter':
      return `Q${Math.floor((month - 1) / 3) + 1} ${year}`;
    case 'year':
      return String(year);
  }
}

/**
 * The name of a period known only by its first day, as the expense trend's
 * are. A week is named by that day; everything else as periodName names it.
 */
export function bucketName(bucketStart: string, grouping: Grouping): string {
  return grouping === 'week'
    ? `Week of ${formatDay(bucketStart)}`
    : periodName({ bucketStart, bucketEnd: bucketStart }, grouping);
}

export type DayStatus = 'traded' | 'closed' | 'no-sales' | 'not-recorded' | 'upcoming';

/**
 * What a day was, in the terms the shop uses.
 *
 * - traded: money came in, by any stream. The same rule as every trading-day
 *   count in the dashboard.
 * - closed: a counter entry with no money, which is how a closed day is kept.
 * - no-sales: nothing came in and there is no counter entry, but something else
 *   was entered, such as a bill paid.
 * - not-recorded: nothing at all was entered, which is usually a day someone
 *   forgot rather than a day the shop was shut.
 * - upcoming: after today with nothing entered, so not yet unrecorded. A day
 *   entered in advance, such as a planned closure, still says what it is.
 */
export function dayStatus(
  day: Pick<DaySummaryPoint, 'businessDate' | 'traded' | 'hasCounterEntry' | 'hasEntry'>,
  today: string,
): DayStatus {
  if (day.traded) return 'traded';
  // What was entered is true whatever the date; only the absence of an entry
  // depends on whether the day has happened yet.
  if (day.hasCounterEntry) return 'closed';
  if (day.hasEntry) return 'no-sales';
  if (day.businessDate > today) return 'upcoming';
  return 'not-recorded';
}

export const STATUS_LABEL: Record<DayStatus, string> = {
  traded: '',
  closed: 'Closed',
  'no-sales': 'No sales',
  'not-recorded': 'Not recorded',
  upcoming: '',
};

/**
 * What a day was, in a word or two ("Closed", "Not recorded"), or null for an
 * ordinary day. Without the day's own note: the reports page shows this, and
 * the note itself belongs to the day's page.
 */
export function dayStatusLabel(day: DaySummaryPoint, today: string): string | null {
  return STATUS_LABEL[dayStatus(day, today)] || null;
}

/** One line saying what a day was and why, or null for an ordinary day. */
export function dayRemark(day: DaySummaryPoint, today: string): string | null {
  const label = STATUS_LABEL[dayStatus(day, today)];
  if (label && day.notes) return `${label} · ${day.notes}`;
  return label || day.notes;
}

export interface DayCounts {
  closed: number;
  noSales: number;
  notRecorded: number;
}

export function countDays(days: DaySummaryPoint[], today: string): DayCounts {
  const counts: DayCounts = { closed: 0, noSales: 0, notRecorded: 0 };
  for (const day of days) {
    const status = dayStatus(day, today);
    if (status === 'closed') counts.closed += 1;
    else if (status === 'no-sales') counts.noSales += 1;
    else if (status === 'not-recorded') counts.notRecorded += 1;
  }
  return counts;
}

/** Beyond this many, unrecorded days are counted rather than listed. */
export const MAX_LISTED_UNRECORDED = 31;

/**
 * The days worth calling out in a report grouped by week or longer, where a
 * row is too coarse to carry them, in date order: every day with a note, and
 * the days nothing was entered for.
 *
 * Unrecorded days are listed only while there are few enough to act on. Over
 * all time, a history kept without recording closed days could have hundreds,
 * and listing each would bury the notes; the count is still reported.
 */
export function notableDays(
  days: DaySummaryPoint[],
  today: string,
): { businessDate: string; remark: string }[] {
  const listUnrecorded = countDays(days, today).notRecorded <= MAX_LISTED_UNRECORDED;
  return days.flatMap((day) => {
    const unrecorded = dayStatus(day, today) === 'not-recorded';
    if (!day.notes && !(unrecorded && listUnrecorded)) return [];
    return [{ businessDate: day.businessDate, remark: dayRemark(day, today)! }];
  });
}
