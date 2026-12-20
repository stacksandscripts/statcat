import { isGrouping, type Grouping } from './queries';

/**
 * Report range handling.
 *
 * A malformed or absent parameter falls back to a sensible default rather than
 * erroring, because these values arrive in a query string that people edit,
 * bookmark and share. What is never tolerated is a value that would silently
 * change the meaning of the numbers: a reversed range is corrected, not run.
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A whole number of days, capped so one request cannot scan a decade of empty
 * calendar. A range may always reach back to the first recorded entry, however
 * long ago that was: see resolveRange.
 */
export const MAX_RANGE_DAYS = 1100;

/**
 * A real calendar day written YYYY-MM-DD: "2026-02-31" is not one. The one
 * check for a day that arrives in a URL; a pattern alone lets an impossible
 * day through to the database, which refuses it with an error page.
 */
export function isValidDate(value: string | null | undefined): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(y!, m! - 1, d!) + days * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * How many days a range holds, counting both ends: a day to itself is 1, a
 * whole September is 30. For the gap between two days, use daysApart.
 */
export function daysInRange(from: string, to: string): number {
  return daysApart(from, to) + 1;
}

/** Whole days from one day to a later one: a day to itself is 0, to the next is 1. */
export function daysApart(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const start = Date.UTC(fy!, fm! - 1, fd!);
  const end = Date.UTC(ty!, tm! - 1, td!);
  return Math.round((end - start) / 86_400_000);
}

export interface ReportRange {
  from: string;
  to: string;
  grouping: Grouping;
  /** Set when the request was adjusted, so the page can say why. */
  notice?: string;
}

export interface RangeParams {
  from?: string | undefined;
  to?: string | undefined;
  group?: string | undefined;
}

/**
 * Resolves query parameters into a range.
 *
 * `today` is injected rather than read from the clock so that tests, and the
 * CSV export, can agree on what "the last 30 days" meant.
 *
 * `firstRecorded` is the earliest business date with an entry, when the caller
 * knows it. The cap exists to stop a range reaching across years of nothing,
 * not to stop anyone seeing the whole history, so a range may always go back
 * as far as the first entry; "All time" would otherwise lose its oldest years
 * once the history passed three.
 */
export function resolveRange(
  params: RangeParams,
  today: string,
  firstRecorded?: string | null,
): ReportRange {
  const grouping: Grouping = params.group && isGrouping(params.group) ? params.group : 'day';

  let to = params.to && isValidDate(params.to) ? params.to : today;
  let from = params.from && isValidDate(params.from) ? params.from : addDays(to, -29);
  let notice: string | undefined;

  if (from > to) {
    // Reversed dates are far more likely a slip than an intent, and running
    // them would quietly return an empty report that looks like no trading.
    [from, to] = [to, from];
    notice = 'The start and end dates were the wrong way round, so they have been swapped.';
  }

  const history = firstRecorded && firstRecorded < to ? daysInRange(firstRecorded, to) : 0;
  const limit = Math.max(MAX_RANGE_DAYS, history);
  if (daysInRange(from, to) > limit) {
    from = addDays(to, -(limit - 1));
    notice =
      limit === MAX_RANGE_DAYS
        ? `Ranges are limited to ${MAX_RANGE_DAYS} days, so the start date has been moved.`
        : 'Nothing was recorded before the first entry, so the range now starts there.';
  }

  return notice === undefined ? { from, to, grouping } : { from, to, grouping, notice };
}

export interface Preset {
  key: string;
  label: string;
  from: string;
  to: string;
  grouping: Grouping;
}

/** Day of the week, 0 for Monday through 6 for Sunday, as ISO numbers them. */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
}

/**
 * The Monday-to-Sunday week the shop reports on.
 *
 * Reports are run on Sunday night after closing, so on a Sunday this is the
 * week ending today. On any other day the current week is unfinished, and it
 * is the week that ended last Sunday.
 */
export function lastWeek(today: string): { from: string; to: string } {
  const weekday = isoWeekday(today);
  const to = weekday === 6 ? today : addDays(today, -(weekday + 1));
  return { from: addDays(to, -6), to };
}

/** The last day of a date's month. */
function monthEnd(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}

/** The first of the month `months` away from a date's own. */
function monthStart(date: string, months: number): string {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 + months, 1)).toISOString().slice(0, 10);
}

/** The calendar month before today's, first day to last. */
export function lastMonth(today: string): { from: string; to: string } {
  const from = monthStart(today, -1);
  return { from, to: monthEnd(from) };
}

/**
 * How many whole calendar months a range is, or null when it is not exactly
 * that: 1 November to 30 November is one, 1 October to 31 December is three,
 * and 1 November to 29 November is none.
 */
export function wholeMonths(from: string, to: string): number | null {
  if (from > to || from.slice(8) !== '01' || to !== monthEnd(to)) return null;
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty! - fy!) * 12 + (tm! - fm!) + 1;
}

/**
 * The range of the same length just before (-1) or just after (1) this one.
 *
 * Whole calendar months move by months, so November steps back to all of
 * October and not to thirty days ending on the 31st. Anything else moves by
 * its own number of days: a Monday-to-Sunday week steps to the week before.
 */
export function shiftRange(
  range: { readonly from: string; readonly to: string },
  direction: -1 | 1,
): { from: string; to: string } {
  const months = wholeMonths(range.from, range.to);
  if (months !== null) {
    const from = monthStart(range.from, direction * months);
    return { from, to: monthEnd(monthStart(from, months - 1)) };
  }
  const days = daysInRange(range.from, range.to) * direction;
  return { from: addDays(range.from, days), to: addDays(range.to, days) };
}

/**
 * Where the picker's two arrows lead, or null where one leads nowhere.
 *
 * There is nothing later than a range that already reaches today, and nothing
 * earlier than one that starts at the first entry, when the page knows it.
 */
export function neighbours(
  range: { readonly from: string; readonly to: string },
  today: string,
  firstRecorded?: string | null,
): { earlier: { from: string; to: string } | null; later: { from: string; to: string } | null } {
  return {
    earlier: firstRecorded && range.from <= firstRecorded ? null : shiftRange(range, -1),
    later: range.to >= today ? null : shiftRange(range, 1),
  };
}

/**
 * Groups a range so its table stays readable however long it is: days up to
 * two months, weeks up to a year, months up to three years, then quarters up
 * to ten, then years.
 */
export function groupingForSpan(days: number): Grouping {
  if (days <= 62) return 'day';
  if (days <= 366) return 'week';
  if (days <= 3 * 366) return 'month';
  if (days <= 10 * 366) return 'quarter';
  return 'year';
}

/**
 * Groups spending for its chart. Spending comes in lumps, so a bar a day is
 * mostly empty: a fortnight or less goes by day, a range up to about three
 * months by week, then by month up to three years, then by quarter. A month
 * of spending is never one or two part-month bars.
 */
export function spendGroupingForSpan(days: number): Grouping {
  if (days <= 14) return 'day';
  if (days <= 92) return 'week';
  if (days <= 3 * 366) return 'month';
  return 'quarter';
}

/**
 * The ranges people actually ask for, rather than every range they could.
 *
 * "All time" is offered only when the caller passes the first recorded date,
 * and runs from there to today.
 */
export function presetsFor(today: string, firstRecorded?: string | null): Preset[] {
  const [year, month] = today.split('-').map(Number);
  const monthStart = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const quarterStartMonth = Math.floor((month! - 1) / 3) * 3 + 1;
  const quarterStart = `${String(year).padStart(4, '0')}-${String(quarterStartMonth).padStart(2, '0')}-01`;

  const week = lastWeek(today);
  // From the first entry, or today if every entry is dated ahead of it.
  const allTimeFrom = firstRecorded && firstRecorded < today ? firstRecorded : today;
  const allTime = firstRecorded
    ? [
        {
          key: 'all',
          label: 'All time',
          from: allTimeFrom,
          to: today,
          grouping: groupingForSpan(daysInRange(allTimeFrom, today)),
        },
      ]
    : [];

  return [
    { key: 'lastWeek', label: 'Last week', ...week, grouping: 'day' },
    { key: 'last7', label: 'Last 7 days', from: addDays(today, -6), to: today, grouping: 'day' },
    { key: 'last30', label: 'Last 30 days', from: addDays(today, -29), to: today, grouping: 'day' },
    {
      key: 'last90',
      label: 'Last 90 days',
      from: addDays(today, -89),
      to: today,
      grouping: 'week',
    },
    { key: 'lastMonth', label: 'Last month', ...lastMonth(today), grouping: 'day' },
    { key: 'mtd', label: 'Month to date', from: monthStart, to: today, grouping: 'day' },
    { key: 'qtd', label: 'Quarter to date', from: quarterStart, to: today, grouping: 'week' },
    {
      key: 'ytd',
      label: 'Year to date',
      from: `${String(year).padStart(4, '0')}-01-01`,
      to: today,
      grouping: 'month',
    },
    ...allTime,
  ];
}

/**
 * Every preset the shown range is, by key.
 *
 * More than one can match: on the first of a month, "Month to date" is today
 * alone, and so is "All time" while every entry is dated ahead of today. The
 * quick ranges used to mark only the first match, so choosing "All time" on
 * the 1st left it unmarked and "Month to date" marked instead. Each match is
 * marked, as the Expenses page already did. Grouping counts only where the
 * page has one.
 */
export function matchingPresets(
  presets: readonly Preset[],
  range: { readonly from: string; readonly to: string; readonly grouping?: Grouping },
): string[] {
  return presets
    .filter(
      (preset) =>
        preset.from === range.from &&
        preset.to === range.to &&
        (range.grouping === undefined || preset.grouping === range.grouping),
    )
    .map((preset) => preset.key);
}
