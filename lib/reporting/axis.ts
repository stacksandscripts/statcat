/**
 * Axis scaling for the money charts.
 *
 * The scale is built from the tick step rather than from the maximum. Rounding
 * the maximum and then dividing it into four is what produces an axis labelled
 * $3,750 and $11,250: the ceiling is round but the steps between are not, and
 * the steps are the part a reader actually reads.
 *
 * So a readable step is chosen first and the top follows from it, which makes
 * every label round by construction.
 */

import type { MoneyFormat } from '@/lib/money';

/** Multipliers that give a step someone can do arithmetic with. */
const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

export interface MoneyAxis {
  /** Domain maximum. Always a whole number of steps above zero. */
  top: number;
  /** Tick positions, from zero to the top inclusive. */
  ticks: number[];
  /**
   * Label formatter for this axis.
   *
   * Chosen once for the whole axis rather than per tick. Deciding per tick
   * produced axes reading "$8,000" then "$12k", which makes two labels on the
   * same scale look like two different units.
   */
  format: (cents: number) => string;
}

/**
 * A zero-based axis covering `peak` in `count` even, readable steps.
 *
 * Always anchored at zero: a money axis that starts anywhere else exaggerates
 * the difference between two bars.
 */
export function moneyAxis(peak: number, money: MoneyFormat, count = 4): MoneyAxis {
  if (!Number.isFinite(peak) || peak <= 0) {
    return {
      top: count,
      ticks: Array.from({ length: count + 1 }, (_, i) => i),
      format: exact(money),
    };
  }

  const rough = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalised = rough / magnitude;
  const step = (STEPS.find((candidate) => normalised <= candidate) ?? 10) * magnitude;

  const top = step * count;

  return {
    top,
    // Built by multiplication from the step so the last tick lands exactly on
    // the top rather than a floating-point hair away from it.
    ticks: Array.from({ length: count + 1 }, (_, index) => step * index),
    format: top >= ABBREVIATE_ABOVE ? abbreviated(money) : exact(money),
  };
}

/** Above this the labels would crowd the axis, so the whole axis abbreviates. */
const ABBREVIATE_ABOVE = 2_000_000;

/**
 * Axis labels read in whole units of the business's currency, written the way
 * its locale writes money: "$2,000", "2.000 €". The cents are in the table
 * beneath. These used to print "$" whatever the business traded in, while the
 * tooltip beside them used the right sign.
 */
function exact(money: MoneyFormat): (cents: number) => string {
  const whole = new Intl.NumberFormat(money.locale, {
    style: 'currency',
    currency: money.currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  return (cents) => whole.format(Math.round(cents / 100));
}

/**
 * Thousands, with the currency's sign where the locale puts it: "$25k",
 * "25k €". One scale for the whole axis, never "k" on some ticks and "M" on
 * others, which is why this is not the locale's compact notation.
 */
function abbreviated(money: MoneyFormat): (cents: number) => string {
  const zero = exact(money);
  const thousands = new Intl.NumberFormat(money.locale, {
    style: 'currency',
    currency: money.currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  });
  return (cents) => {
    // Zero is zero on any scale; "$0k" just reads as a typo.
    if (cents === 0) return zero(0);
    const parts = thousands.formatToParts(cents / 100_000);
    let lastDigit = -1;
    parts.forEach((part, index) => {
      if (part.type === 'integer' || part.type === 'fraction') lastDigit = index;
    });
    return parts
      .map((part, index) => (index === lastDigit ? `${part.value}k` : part.value))
      .join('');
  };
}
