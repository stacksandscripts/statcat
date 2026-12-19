import { getPool } from '@/lib/db/client';

/**
 * The figures a person asks for when they say "how did we do".
 *
 * The average, median, best and weakest day describe an ordinary day at the
 * counter, so they use counter revenue only, over the days the counter took
 * money. Product sales, credit payments and loan interest arrive in lumps at
 * other price points: one wholesale sale made a day look like the best of the
 * month and pulled the average up with it. Those streams stay in the totals.
 *
 * Only days with counter sales are counted. A shop that closed on Sunday did
 * not have a bad Sunday, and a day whose only money was a product sale or a
 * credit payment is not a weak counter day either.
 */

export interface DaySummaryPoint {
  businessDate: string;
  revenueCents: number;
  /** The day's counter revenue alone, without weight, credit or interest. */
  counterCents: number;
  expensesCents: number;
  netCents: number;
  /** Any money came in: counter, weight, credit or interest. */
  traded: boolean;
  /** The day's counter entry exists, even at zero: how a closed day is kept. */
  hasCounterEntry: boolean;
  /** Anything at all was entered for the day, an expense included. */
  hasEntry: boolean;
  /** The note on the day's counter entry, such as why the shop was shut. */
  notes: string | null;
}

export interface RangeBreakdown {
  calendarDays: number;
  tradingDays: number;
  /** Days the counter took money: what the averages and extremes are over. */
  counterDays: number;
  totalRevenueCents: number;
  counterRevenueCents: number;
  bulkRevenueCents: number;
  /** Credit payments received in the range. */
  deferredRevenueCents: number;
  /** Interest received on cash loans in the range. */
  interestRevenueCents: number;
  totalExpensesCents: number;
  netCents: number;
  /** Counter revenue averaged over counter days. */
  averageCounterDayCents: number;
  medianCounterDayCents: number;
  /** The days with the most and least counter revenue, read from `counterCents`. */
  bestCounterDay: DaySummaryPoint | null;
  weakestCounterDay: DaySummaryPoint | null;
  /** Expenses as a share of revenue, 0 to 1. Null when there was no revenue. */
  expenseRatio: number | null;
  days: DaySummaryPoint[];
}

export async function getRangeBreakdown(
  shopId: number,
  from: string,
  to: string,
): Promise<RangeBreakdown> {
  const { rows } = await getPool().query<{
    businessDate: string;
    counterCents: number;
    bulkCents: number;
    deferredCents: number;
    interestCents: number;
    expensesCents: number;
    hasCounterEntry: boolean;
    hasEntry: boolean;
    notes: string | null;
  }>(
    `WITH spine AS (
       SELECT generate_series($2::date, $3::date, interval '1 day')::date AS d
     )
     SELECT spine.d::text AS "businessDate",
            coalesce(r.amount_cents, 0)::bigint AS "counterCents",
            coalesce(w.total, 0)::bigint AS "bulkCents",
            coalesce(d.total, 0)::bigint AS "deferredCents",
            coalesce(i.total, 0)::bigint AS "interestCents",
            coalesce(e.total, 0)::bigint AS "expensesCents",
            r.id IS NOT NULL AS "hasCounterEntry",
            -- The same test as the home page's "nothing recorded".
            (r.id IS NOT NULL OR w.total IS NOT NULL OR d.total IS NOT NULL
             OR i.total IS NOT NULL OR e.total IS NOT NULL) AS "hasEntry",
            nullif(btrim(r.notes), '') AS notes
     FROM spine
     LEFT JOIN counter_revenue r
       ON r.shop_id = $1 AND r.business_date = spine.d AND r.voided_at IS NULL
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM product_sale_revenue WHERE shop_id = $1 GROUP BY business_date
     ) w ON w.business_date = spine.d
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM credit_payment_revenue WHERE shop_id = $1 GROUP BY business_date
     ) d ON d.business_date = spine.d
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM loan_interest_received WHERE shop_id = $1 GROUP BY business_date
     ) i ON i.business_date = spine.d
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM expenses WHERE shop_id = $1 AND voided_at IS NULL GROUP BY business_date
     ) e ON e.business_date = spine.d
     ORDER BY spine.d`,
    [shopId, from, to],
  );

  const days: DaySummaryPoint[] = rows.map((row) => {
    const revenueCents = row.counterCents + row.bulkCents + row.deferredCents + row.interestCents;
    return {
      businessDate: row.businessDate,
      revenueCents,
      counterCents: row.counterCents,
      expensesCents: row.expensesCents,
      netCents: revenueCents - row.expensesCents,
      // A day counts as traded when money came in. A day with only an expense
      // is not a trading day, it is a day the shop paid a bill.
      traded: revenueCents > 0,
      hasCounterEntry: row.hasCounterEntry,
      hasEntry: row.hasEntry,
      notes: row.notes,
    };
  });

  const trading = days.filter((day) => day.traded);
  const counterDays = days.filter((day) => day.counterCents > 0);
  const counterRevenueCents = rows.reduce((sum, row) => sum + row.counterCents, 0);
  const bulkRevenueCents = rows.reduce((sum, row) => sum + row.bulkCents, 0);
  const deferredRevenueCents = rows.reduce((sum, row) => sum + row.deferredCents, 0);
  const interestRevenueCents = rows.reduce((sum, row) => sum + row.interestCents, 0);
  const totalRevenueCents =
    counterRevenueCents + bulkRevenueCents + deferredRevenueCents + interestRevenueCents;
  const totalExpensesCents = days.reduce((sum, day) => sum + day.expensesCents, 0);

  const sorted = [...counterDays].sort((a, b) => a.counterCents - b.counterCents);
  const median =
    sorted.length === 0
      ? 0
      : sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]!.counterCents
        : Math.round(
            (sorted[sorted.length / 2 - 1]!.counterCents +
              sorted[sorted.length / 2]!.counterCents) /
              2,
          );

  return {
    calendarDays: days.length,
    tradingDays: trading.length,
    counterDays: counterDays.length,
    totalRevenueCents,
    counterRevenueCents,
    bulkRevenueCents,
    deferredRevenueCents,
    interestRevenueCents,
    totalExpensesCents,
    netCents: totalRevenueCents - totalExpensesCents,
    averageCounterDayCents:
      counterDays.length === 0 ? 0 : Math.round(counterRevenueCents / counterDays.length),
    medianCounterDayCents: median,
    bestCounterDay: sorted.at(-1) ?? null,
    weakestCounterDay: sorted[0] ?? null,
    expenseRatio: totalRevenueCents === 0 ? null : totalExpensesCents / totalRevenueCents,
    days,
  };
}
