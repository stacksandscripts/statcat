/**
 * Money handling.
 *
 * Every monetary value in this system is an integer number of cents. Binary
 * floating point is never used to hold or accumulate money, because repeated
 * addition of values such as 0.1 does not produce the total a shop owner would
 * arrive at by hand.
 *
 * The parsing rules: currency symbols and surrounding whitespace are stripped,
 * thousands separators are taken out only where they really group thousands,
 * the remainder must be an exact decimal, and more than two decimal places is
 * an error rather than something to round away silently.
 */

/**
 * The most one amount, or one line of a sale, can be: 1,000,000,000.00.
 *
 * Not a judgement about plausible sales. Without a limit an amount with a few
 * digits too many is saved, and then a quantity times it, or a report's total
 * of it, is past what the database or a JavaScript number can hold exactly,
 * and the page that shows it fails instead of the form that took it.
 */
export const MAX_MONEY_CENTS = 100_000_000_000;

export type MoneyParseFailure =
  'empty' | 'not_a_number' | 'too_many_decimal_places' | 'out_of_range' | 'misplaced_separator';

export type MoneyParseResult =
  | { readonly ok: true; readonly cents: number }
  | { readonly ok: false; readonly reason: MoneyParseFailure };

const SYMBOLS = /[$£€]/g;
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** A comma or a space between digits. */
const SEPARATOR = /[,\s]/;

/**
 * A number whose separators group thousands: one kind of separator, between
 * groups of exactly three digits, and none after the point. "1,250.00" and
 * "1 000" qualify; "12,50", "1,2345" and "1,000 000" do not.
 */
const GROUPED = /^-?\d{1,3}(?:(,|\s)\d{3})(?:\1\d{3})*(?:\.\d+)?$/;

/**
 * Parses an amount as typed into integer cents.
 *
 * Accounting-style parentheses, as in `(12.34)`, are read as negative. Callers
 * decide whether a negative result is acceptable for their column; expenses and
 * daily revenue both reject it at the database layer.
 */
export function parseMoneyToCents(input: string | number): MoneyParseResult {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return { ok: false, reason: 'not_a_number' };
    // Route numeric cells through the string path so the same decimal-place
    // rule applies. Numbers carrying float noise beyond two places are
    // rejected rather than rounded.
    return parseMoneyToCents(input.toString());
  }

  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'empty' };

  const parenthesised = /^\(.*\)$/.test(trimmed);
  const unwrapped = parenthesised ? trimmed.slice(1, -1) : trimmed;
  let cleaned = unwrapped.replace(SYMBOLS, '').trim();
  if (cleaned.length === 0) return { ok: false, reason: 'empty' };

  // A separator is dropped only where it groups thousands. Stripping every
  // comma read "12,50", written with a decimal comma, as 1,250.00: a hundred
  // times the amount, saved without a word.
  if (SEPARATOR.test(cleaned)) {
    if (!GROUPED.test(cleaned)) return { ok: false, reason: 'misplaced_separator' };
    cleaned = cleaned.replace(/[,\s]/g, '');
  }

  const match = DECIMAL.exec(cleaned);
  if (!match) return { ok: false, reason: 'not_a_number' };

  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > 2) return { ok: false, reason: 'too_many_decimal_places' };

  // `(-12.34)` states the sign twice and is more likely a typo than an intent.
  if (sign === '-' && parenthesised) return { ok: false, reason: 'not_a_number' };
  const negative = sign === '-' || parenthesised;

  const magnitude = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(magnitude) || magnitude > MAX_MONEY_CENTS) {
    return { ok: false, reason: 'out_of_range' };
  }

  return { ok: true, cents: negative ? -magnitude : magnitude };
}

/** The business's currency and how it writes numbers (its settings). */
export interface MoneyFormat {
  readonly currency: string;
  readonly locale: string;
}

const formatters = new Map<string, Intl.NumberFormat>();

/**
 * Formats integer cents in the business's currency and locale: `-123456` is
 * `-$1,234.56` in USD and en-US, `-1.234,56 €` in EUR and de-DE.
 *
 * The format is required rather than defaulted. A default was how every
 * amount came to be printed in dollars whatever the business traded in.
 */
export function formatCents(
  cents: number,
  format: MoneyFormat,
  /** "code" writes "USD 12.00", for places that cannot print every sign. */
  display: 'symbol' | 'code' = 'symbol',
): string {
  if (!Number.isInteger(cents)) {
    throw new TypeError(`formatCents expects integer cents, received ${cents}`);
  }
  const key = `${format.locale}|${format.currency}|${display}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(format.locale, {
      style: 'currency',
      currency: format.currency,
      currencyDisplay: display,
    });
    formatters.set(key, formatter);
  }
  return formatter.format(cents / 100);
}

/** The currency's own symbol, as the locale writes it: "$", "€", "R". */
export function currencySymbol(format: MoneyFormat): string {
  return (
    new Intl.NumberFormat(format.locale, { style: 'currency', currency: format.currency })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value ?? format.currency
  );
}

/** Sums integer cents, rejecting any non-integer input rather than coercing. */
export function sumCents(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isInteger(value)) {
      throw new TypeError(`sumCents expects integer cents, received ${value}`);
    }
    total += value;
  }
  if (!Number.isSafeInteger(total)) {
    throw new RangeError('sumCents overflowed the safe integer range');
  }
  return total;
}

/**
 * Integer cents as a plain decimal with two places and no symbol: 123450 is
 * "1234.50", -150 is "-1.50". What a money field is refilled with and what a
 * spreadsheet reads as a number. Whole-number arithmetic throughout: this was
 * written a dozen ways across the forms, some through a float and some that
 * printed "-1.-50" for a negative amount.
 */
export function centsToDecimal(cents: number): string {
  if (!Number.isInteger(cents)) {
    throw new TypeError(`centsToDecimal expects integer cents, received ${cents}`);
  }
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
