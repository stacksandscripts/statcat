/**
 * Today, as the shop reckons it, in the business's timezone (its settings;
 * the install's APP_TIMEZONE until the owner saves them).
 *
 * The server runs in UTC, so at 8pm in New York the UTC date is already
 * tomorrow. Reports that used the server date would file an evening's takings
 * under the wrong trading day for four or five hours every night.
 *
 * A business open past midnight says when its day ends (migration 0048): at
 * 6, a sale entered at 4am still belongs to the night before. The database
 * reckons the same day (business_day_at): the local date, less one day while
 * the local hour is before the day's end.
 */
export function todayIn(timeZone: string, now: Date = new Date(), dayEndsHour = 0): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((each) => each.type === type)!.value);
  const year = part('year');
  const month = part('month');
  const day = part('day');
  // Before the day's end, the hours after midnight are still the day before.
  const back = part('hour') < dayEndsHour ? 1 : 0;
  // Arithmetic on a calendar date, in UTC, so no clock change can move it.
  const date = new Date(Date.UTC(year, month - 1, day - back));
  return date.toISOString().slice(0, 10);
}
