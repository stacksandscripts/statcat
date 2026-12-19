/**
 * Today, as the shop reckons it, in the business's timezone (its settings;
 * the install's APP_TIMEZONE until the owner saves them).
 *
 * The server runs in UTC, so at 8pm in New York the UTC date is already
 * tomorrow. Reports that used the server date would file an evening's takings
 * under the wrong trading day for four or five hours every night.
 */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  // en-CA yields YYYY-MM-DD, which is the form used everywhere else.
  return formatter.format(now);
}
