import type { DaySummaryPoint, RangeBreakdown } from './summary';
import type { CategoryRow, Grouping, ProductSalesRow, Report } from './queries';
import { addDays, daysInRange } from './range';
import { dayStatus, weekdayName } from './days';

/**
 * The figures the PDF report summarises with, worked out apart from the
 * drawing so they can be tested as numbers: how coarse the detail table
 * runs, the period before to compare with, what moved, and the products and
 * categories that matter most.
 */

const ORDER: readonly Grouping[] = ['day', 'week', 'month', 'quarter', 'year'];

/** Day rows up to a month, weeks up to six months, months up to three years. */
export const PDF_DAILY_MAX_DAYS = 31;
export const PDF_WEEKLY_MAX_DAYS = 186;
export const PDF_MONTHLY_MAX_DAYS = 1100;

/**
 * How the PDF's detail table and chart are grouped: what the person chose,
 * or coarser when that would run to pages. A year by day is 365 rows; by
 * month it is 12, and every day can still go in the appendix.
 */
export function pdfGrouping(from: string, to: string, chosen: Grouping): Grouping {
  const days = daysInRange(from, to);
  const fits: Grouping =
    days <= PDF_DAILY_MAX_DAYS
      ? 'day'
      : days <= PDF_WEEKLY_MAX_DAYS
        ? 'week'
        : days <= PDF_MONTHLY_MAX_DAYS
          ? 'month'
          : 'quarter';
  return ORDER.indexOf(chosen) >= ORDER.indexOf(fits) ? chosen : fits;
}

/** The same number of days just before the range: what it is compared with. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const days = daysInRange(from, to);
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

/**
 * The change from one figure to another as a fraction (0.084 for 8.4%), or
 * null when there is nothing to compare with: a percentage of nothing is no
 * comparison at all.
 */
export function change(now: number, before: number | null | undefined): number | null {
  if (before === null || before === undefined || before === 0) return null;
  return (now - before) / Math.abs(before);
}

/**
 * A fraction as a percent, without its sign: 0.084 is "8.4%", 0.12 is "12%".
 * One decimal under 10%, whole above. Not percentText in
 * lib/revenue/invoice-text.ts, which writes a percent as it was typed; the two
 * shared a name while meaning different things.
 */
export function fractionText(fraction: number): string {
  const percent = Math.abs(fraction * 100);
  return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

/** A change against an earlier period, signed: "+8.4%", "−12%", or a dash for none. */
export function changeText(delta: number | null): string {
  if (delta === null) return '—';
  return `${delta >= 0 ? '+' : '−'}${fractionText(delta)}`;
}

/** The day of the week the counter averaged most on, over days it took money. */
export function busiestWeekday(
  days: readonly DaySummaryPoint[],
): { name: string; averageCents: number; days: number } | null {
  const totals = new Map<string, { cents: number; days: number }>();
  for (const day of days) {
    if (day.counterCents <= 0) continue;
    const name = weekdayName(day.businessDate);
    const entry = totals.get(name) ?? { cents: 0, days: 0 };
    entry.cents += day.counterCents;
    entry.days += 1;
    totals.set(name, entry);
  }
  let best: { name: string; averageCents: number; days: number } | null = null;
  for (const [name, { cents, days: count }] of totals) {
    // One lucky Sunday is not a pattern.
    if (count < 2) continue;
    const averageCents = Math.round(cents / count);
    if (!best || averageCents > best.averageCents) best = { name, averageCents, days: count };
  }
  return best;
}

/** Closed days, with how many fell on the weekday the shop most often shuts. */
export function closedDays(
  days: readonly DaySummaryPoint[],
  today: string,
): { total: number; weekday: string | null; onWeekday: number } {
  const byWeekday = new Map<string, number>();
  let total = 0;
  for (const day of days) {
    if (dayStatus(day, today) !== 'closed') continue;
    total += 1;
    const name = weekdayName(day.businessDate);
    byWeekday.set(name, (byWeekday.get(name) ?? 0) + 1);
  }
  let weekday: string | null = null;
  let onWeekday = 0;
  for (const [name, count] of byWeekday) {
    if (count > onWeekday) {
      weekday = name;
      onWeekday = count;
    }
  }
  // Only a habit when it happened at least three times.
  return onWeekday >= 3 ? { total, weekday, onWeekday } : { total, weekday: null, onWeekday: 0 };
}

export interface ProductLine {
  readonly product: ProductSalesRow;
  readonly share: number;
}

/**
 * The best-selling products by revenue, and what the rest come to together,
 * so a shop with four hundred products still gets one page.
 */
export function topProducts(
  products: readonly ProductSalesRow[],
  limit: number,
): { top: ProductLine[]; rest: { count: number; cents: number }; totalCents: number } {
  const totalCents = products.reduce((sum, product) => sum + product.amountCents, 0);
  const sorted = [...products].sort(
    (a, b) =>
      b.amountCents - a.amountCents ||
      a.typeName.localeCompare(b.typeName) ||
      a.brandName.localeCompare(b.brandName) ||
      a.varietyName.localeCompare(b.varietyName),
  );
  const share = (cents: number) => (totalCents === 0 ? 0 : cents / totalCents);
  const top = sorted
    .slice(0, limit)
    .map((product) => ({ product, share: share(product.amountCents) }));
  const restRows = sorted.slice(limit);
  return {
    top,
    rest: { count: restRows.length, cents: restRows.reduce((sum, p) => sum + p.amountCents, 0) },
    totalCents,
  };
}

/** Product sales added up by product type, largest first. */
export function productTypes(
  products: readonly ProductSalesRow[],
): { typeName: string; products: number; cents: number }[] {
  const byType = new Map<string, { products: number; cents: number }>();
  for (const product of products) {
    const entry = byType.get(product.typeName) ?? { products: 0, cents: 0 };
    entry.products += 1;
    entry.cents += product.amountCents;
    byType.set(product.typeName, entry);
  }
  return [...byType.entries()]
    .map(([typeName, entry]) => ({ typeName, ...entry }))
    .sort((a, b) => b.cents - a.cents || a.typeName.localeCompare(b.typeName));
}

/** Each category beside what it was the period before, largest first. */
export function categoriesWithBefore(
  now: readonly CategoryRow[],
  before: readonly CategoryRow[] | null,
): (CategoryRow & { beforeCents: number | null })[] {
  const earlier = new Map(before?.map((row) => [row.categoryName, row.amountCents]) ?? []);
  return [...now]
    .sort((a, b) => b.amountCents - a.amountCents || a.categoryName.localeCompare(b.categoryName))
    .map((row) => ({ ...row, beforeCents: before ? (earlier.get(row.categoryName) ?? 0) : null }));
}

export interface Comparison {
  readonly report: Pick<Report, 'totals' | 'categories' | 'periods'>;
  readonly breakdown: RangeBreakdown;
  readonly from: string;
  readonly to: string;
}

export interface Stream {
  readonly name: string;
  readonly cents: number;
  readonly beforeCents: number | null;
}

/**
 * A short list of facts worth reading, worked out by fixed rules from the
 * figures, never guessed: what moved most against the period before, where
 * the money went, and anything that needs doing (days left unrecorded).
 */
export function worthALook(input: {
  readonly streams: readonly Stream[];
  readonly breakdown: RangeBreakdown;
  readonly previous: Comparison | null;
  readonly categories: readonly (CategoryRow & { beforeCents: number | null })[];
  readonly products: readonly ProductSalesRow[];
  readonly notRecorded: number;
  readonly taxCents: number;
  readonly money: (cents: number) => string;
  readonly days: number;
}): string[] {
  const { streams, breakdown, previous, categories, products, money } = input;
  const facts: string[] = [];

  if (input.notRecorded > 0) {
    facts.push(
      `${input.notRecorded} ${input.notRecorded === 1 ? 'day has' : 'days have'} nothing recorded. Enter or close them so the totals are complete.`,
    );
  }

  if (previous) {
    // The stream that moved most, among those that matter (5% of revenue).
    const moved = streams
      .map((stream) => ({ stream, delta: change(stream.cents, stream.beforeCents) }))
      .filter(
        (entry): entry is { stream: Stream; delta: number } =>
          entry.delta !== null &&
          Math.abs(entry.delta) >= 0.05 &&
          entry.stream.cents >= breakdown.totalRevenueCents * 0.05,
      )
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
    if (moved) {
      facts.push(
        `${moved.stream.name} ${moved.delta > 0 ? 'rose' : 'fell'} ${fractionText(moved.delta)} against the ${input.days} days before.`,
      );
    }
  }

  const expenses = breakdown.totalExpensesCents;
  const largest = categories[0];
  if (largest && expenses > 0) {
    const share = largest.amountCents / expenses;
    const beforeTotal = previous?.breakdown.totalExpensesCents ?? 0;
    const beforeShare =
      largest.beforeCents !== null && beforeTotal > 0 ? largest.beforeCents / beforeTotal : null;
    facts.push(
      `${largest.categoryName} took ${Math.round(share * 100)}% of expenses` +
        (beforeShare !== null && Math.round(beforeShare * 100) !== Math.round(share * 100)
          ? `, against ${Math.round(beforeShare * 100)}% the period before.`
          : '.'),
    );
  }

  const weekday = busiestWeekday(breakdown.days);
  if (weekday && breakdown.averageCounterDayCents > 0) {
    const above = weekday.averageCents / breakdown.averageCounterDayCents - 1;
    if (above >= 0.05) {
      facts.push(
        `${weekday.name}s averaged ${money(weekday.averageCents)} at the counter, ${fractionText(above)} above the average day.`,
      );
    }
  }

  if (products.length >= 10) {
    const { top, totalCents } = topProducts(products, 5);
    const share = top.reduce((sum, line) => sum + line.product.amountCents, 0) / (totalCents || 1);
    facts.push(
      `The top 5 of ${products.length} products made ${Math.round(share * 100)}% of product sales.`,
    );
  }

  if (input.taxCents !== 0) {
    facts.push(`Sales tax collected, not counted as revenue: ${money(input.taxCents)}.`);
  }

  return facts.slice(0, 5);
}
