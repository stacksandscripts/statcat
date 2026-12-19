/**
 * How often a person is paid, and the rest of their pay terms (migration
 * 0023). Free of server code, so the Pay page's form can use it.
 */

export const PAY_CYCLES = ['daily', 'weekly', 'fortnightly', 'monthly', 'irregular'] as const;
export type PayCycle = (typeof PAY_CYCLES)[number];

export const PAY_CYCLE_LABELS: Record<PayCycle, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  fortnightly: 'Every two weeks',
  monthly: 'Monthly',
  irregular: 'No fixed cycle',
};

/**
 * How a person's pay is worked out (migration 0026): a fixed amount each
 * time they are paid, or a rate for each day or hour worked. Separate from
 * how often they are paid, so any pairing works.
 */
export const PAY_BASES = ['fixed', 'day', 'hour'] as const;
export type PayBasis = (typeof PAY_BASES)[number];

export const PAY_BASIS_LABELS: Record<PayBasis, string> = {
  fixed: 'Fixed amount',
  day: 'By the day',
  hour: 'By the hour',
};

/** What the amount on a profile is called, for each pay type. */
export const PAY_AMOUNT_LABELS: Record<PayBasis, string> = {
  fixed: 'Amount each time',
  day: 'Rate per day',
  hour: 'Rate per hour',
};

/** "per day", "per hour", or nothing for a fixed amount. */
export function rateSuffix(basis: PayBasis): string {
  return basis === 'fixed' ? '' : ` per ${basis}`;
}

/** "3 days", "1 hour", "7.5 hours". */
export function unitsText(units: number, unit: 'day' | 'hour'): string {
  return `${units} ${unit}${units === 1 ? '' : 's'}`;
}

/**
 * What a number of days or hours comes to at a rate, in cents. A part of a
 * cent is rounded to the nearest one; the form shows the result, to change.
 */
export function payForUnits(units: number, rateCents: number): number {
  return Math.round(units * rateCents);
}

export interface PayTerms {
  readonly payCents: number | null;
  /** How `payCents` is meant. Left out by older callers, which meant a fixed amount. */
  readonly payBasis?: PayBasis;
  readonly payCycle: PayCycle | null;
  readonly startedOn: string | null;
  readonly endedOn: string | null;
}

/**
 * What kind of pay a payment was (migration 0024). An advance (0025) is pay
 * handed over early, which later pay settles by being that much less.
 */
export const PAY_KINDS = ['regular', 'bonus', 'advance'] as const;
export type PayKind = (typeof PAY_KINDS)[number];

export const PAY_KIND_LABELS: Record<PayKind, string> = {
  regular: 'Regular pay',
  bonus: 'Bonus',
  advance: 'Advance',
};

/** The days a payment is for, first and last, both included. */
export interface PayPeriod {
  readonly start: string;
  readonly end: string;
}

function shiftDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The same day `months` later, or that month's last day when it has no such day. */
function shiftMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(d!, lastDay));
  return first.toISOString().slice(0, 10);
}

function daysFrom(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty!, tm! - 1, td!) - Date.UTC(fy!, fm! - 1, fd!)) / 86_400_000);
}

/** The last day of the period of `cycle` that starts on `start`. */
function periodEnd(
  cycle: 'daily' | 'weekly' | 'fortnightly' | 'monthly',
  start: string,
  today: string,
): string {
  // Someone paid daily is due for every day not yet recorded, up to today,
  // as one period: days off do not pile up as a backlog of overdue days.
  if (cycle === 'daily') return start > today ? start : today;
  if (cycle === 'monthly') return shiftDays(shiftMonths(start, 1), -1);
  return shiftDays(start, cycle === 'weekly' ? 6 : 13);
}

/**
 * The next period a person is to be paid for, or null when nothing is
 * expected: no usual amount, no fixed cycle, or they have finished.
 *
 * It follows the last day their regular pay covered (`paidThrough`), so a
 * missed week stays due rather than being skipped. Someone never paid starts
 * from their first day when that is within one cycle of today, and otherwise
 * from the period that ends today: a person on the list for years is not
 * shown as years behind on the day the shop starts using the Pay page.
 *
 * Pay is in arrears: a period falls due on its last day.
 */
export function nextPayPeriod(
  terms: PayTerms,
  paidThrough: string | null,
  today: string,
): PayPeriod | null {
  const cycle = terms.payCycle;
  if (terms.payCents === null || cycle === null || cycle === 'irregular') return null;

  let start: string;
  if (paidThrough !== null) {
    start = shiftDays(paidThrough, 1);
  } else {
    // The period that ends today.
    const recent =
      cycle === 'daily'
        ? today
        : cycle === 'monthly'
          ? shiftDays(shiftMonths(today, -1), 1)
          : shiftDays(today, cycle === 'weekly' ? -6 : -13);
    start = terms.startedOn !== null && terms.startedOn > recent ? terms.startedOn : recent;
  }
  if (terms.endedOn !== null && start > terms.endedOn) return null;

  const end = periodEnd(cycle, start, today);
  return { start, end: terms.endedOn !== null && end > terms.endedOn ? terms.endedOn : end };
}

/** How a period stands today: days overdue (above zero), due today (zero), or days to go (below). */
export function daysOverdue(period: PayPeriod, today: string): number {
  return daysFrom(period.end, today);
}

/** "Overdue by 3 days", "Due today", "Due in 4 days". */
export function dueText(period: PayPeriod, today: string): string {
  const days = daysOverdue(period, today);
  if (days === 0) return 'Due today';
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
  return days > 0 ? `Overdue by ${count}` : `Due in ${count}`;
}

/** How many days a period covers, both ends included. */
export function periodDays(period: PayPeriod): number {
  return daysFrom(period.start, period.end) + 1;
}
