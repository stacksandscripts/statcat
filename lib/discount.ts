import { parseMoneyToCents } from './money';
import { centsToDecimal } from '@/lib/money';

/**
 * A discount on a sale line (migration 0027): an amount off the line, or a
 * percent of its quantity times unit price. Free of database code, so a form
 * can show what a discount comes to before it is saved.
 *
 * A percent is kept as typed and the database works its cents out, rounded
 * half up to the cent, on every insert and correction; `discountCents` here
 * does exactly the same sum, so the form shows the figure that will be saved.
 */
export type Discount = { readonly percent: string } | { readonly cents: number };

const PERCENT = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%$/;

/**
 * Reads what was typed in a discount box: blank for none, "10%" or "12.5 %"
 * for a percent (at most two decimals, above 0 and at most 100), anything else
 * as an amount of money. Never guesses: anything it cannot read exactly is an
 * error to show.
 */
export function parseDiscount(
  raw: string | null | undefined,
): { ok: true; discount: Discount | null } | { ok: false; message: string } {
  const text = (raw ?? '').trim();
  if (text === '') return { ok: true, discount: null };
  if (text.endsWith('%')) {
    const match = PERCENT.exec(text);
    if (!match) {
      return {
        ok: false,
        message: 'Enter a percent like 10% or 12.5%, with at most two decimals.',
      };
    }
    const percent = `${Number(match[1])}${match[2] ? `.${match[2]}` : ''}`;
    if (Number(percent) <= 0 || Number(percent) > 100) {
      return { ok: false, message: 'A percent discount is above 0% and at most 100%.' };
    }
    return { ok: true, discount: { percent } };
  }
  const money = parseMoneyToCents(text);
  if (!money.ok)
    return { ok: false, message: 'Enter the discount as an amount, or a percent like 10%.' };
  if (money.cents < 0) return { ok: false, message: 'A discount cannot be negative.' };
  if (money.cents === 0) return { ok: true, discount: null };
  return { ok: true, discount: { cents: money.cents } };
}

/** Hundredths of a percent in a percent as typed: "12.5" is 1250. */
function basisPoints(percent: string): bigint {
  const [whole, fraction = ''] = percent.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/**
 * What a discount takes off a line worth `grossCents` (quantity times unit
 * price): an amount as given, or the percent of it rounded half up to the
 * cent, as the database rounds it.
 */
export function discountCents(grossCents: number, discount: Discount | null): number {
  if (discount === null) return 0;
  if ('cents' in discount) return discount.cents;
  const scaled = BigInt(grossCents) * basisPoints(discount.percent);
  // Half up: add half of 10,000 before dividing, all in whole numbers.
  return Number((scaled * 2n + 10_000n) / 20_000n);
}

/**
 * Why a discount does not fit its line, or null if it does. A credit line
 * must leave something owed, as its price must be above zero.
 */
export function discountProblem(
  grossCents: number,
  discount: Discount | null,
  credit: boolean,
): string | null {
  if (discount === null) return null;
  const off = discountCents(grossCents, discount);
  if (credit ? off >= grossCents : off > grossCents) {
    return credit
      ? 'A discount on a credit sale must leave something owed.'
      : 'A discount cannot be more than the line comes to.';
  }
  return null;
}

/** The discount as it was given, for a form or a printed line: "10%" or "2.50". */
export function discountText(percent: string | null, cents: number): string {
  if (percent !== null) return `${Number(percent)}%`;
  return cents > 0 ? centsToDecimal(cents) : '';
}
