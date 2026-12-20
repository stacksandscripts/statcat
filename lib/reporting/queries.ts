import type { UnitKind, MeasureUnit } from '@/lib/products';
import { getPool } from '@/lib/db/client';
import { listRevenueLines, type RevenueLine } from '@/lib/revenue/lines';

/**
 * Reporting aggregates.
 *
 * Every total is computed in PostgreSQL. Nothing is summed in the browser,
 * partly for correctness with integer cents and partly so an exported CSV and
 * the on-screen table are guaranteed to come from the same arithmetic.
 *
 * Periods are built from a generated date spine, so a week or month with no
 * trading still appears with zeroes rather than vanishing from the series.
 */

export type Grouping = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** Whitelisted, because the unit is interpolated into SQL rather than bound. */
const TRUNC_UNIT: Record<Grouping, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
  quarter: 'quarter',
  year: 'year',
};

/**
 * The length of one bucket, used to derive its end date.
 *
 * Not the same strings as the truncation units: `date_trunc('quarter', ...)` is
 * valid but `interval '1 quarter'` is not, and a week is seven days rather than
 * a named interval unit.
 */
const BUCKET_LENGTH: Record<Grouping, string> = {
  day: '1 day',
  week: '7 days',
  month: '1 month',
  quarter: '3 months',
  year: '1 year',
};

/**
 * Bucket labels.
 *
 * Weeks use the ISO year and week number, not the calendar year, so the days
 * either side of New Year are labelled unambiguously. 2026 has an ISO week 53
 * running Mon 2026-12-28 to Sun 2027-01-03, so New Year's Day 2027 reports
 * under 2026-W53. Labelling that week by its calendar year would file it as
 * 2027-W53, a week that does not exist.
 */
const LABEL_FORMAT: Record<Grouping, string> = {
  day: 'YYYY-MM-DD',
  week: 'IYYY-"W"IW',
  month: 'YYYY-MM',
  quarter: 'YYYY-"Q"Q',
  year: 'YYYY',
};

const GROUPINGS: readonly Grouping[] = ['day', 'week', 'month', 'quarter', 'year'];

export function isGrouping(value: string): value is Grouping {
  return (GROUPINGS as readonly string[]).includes(value);
}

export interface PeriodRow {
  bucketStart: string;
  bucketEnd: string;
  label: string;
  counterRevenueCents: number;
  /**
   * The counter figure by line, keyed by line id, for a shop that counts in
   * lines. Empty for one that does not. The lines add up to the counter figure.
   */
  lineCents: Record<string, number>;
  bulkRevenueCents: number;
  /** Credit payments received in this period. */
  deferredRevenueCents: number;
  /** Interest received on cash loans in this period. The loans themselves are not revenue. */
  interestRevenueCents: number;
  totalRevenueCents: number;
  expensesCents: number;
  netCents: number;
  /** True when the bucket extends outside the requested range. */
  isPartial: boolean;
}

export interface ReportTotals {
  counterRevenueCents: number;
  /** As on each period: the counter figure by line id, or empty. */
  lineCents: Record<string, number>;
  bulkRevenueCents: number;
  /** Credit payments received in the range. */
  deferredRevenueCents: number;
  /** Interest received on cash loans in the range. */
  interestRevenueCents: number;
  totalRevenueCents: number;
  expensesCents: number;
  netCents: number;
  tradingDays: number;
}

export interface CategoryRow {
  categoryName: string;
  amountCents: number;
  entryCount: number;
}

/**
 * Product sales of one product over a range. `quantity` counts items of any
 * size; `amount` is what they took from stock, in the product's unit, and is
 * never added to another product's.
 */
export interface ProductSalesRow {
  brandName: string;
  varietyName: string;
  typeName: string;
  unitKind: UnitKind;
  measureUnit?: MeasureUnit | null;
  costUnit?: MeasureUnit | null;
  quantity: number;
  amount: number;
  amountCents: number;
}

export interface Report {
  from: string;
  to: string;
  grouping: Grouping;
  /** The lines the shop counts its counter sales in, in order. Empty for most shops. */
  lines: RevenueLine[];
  periods: PeriodRow[];
  totals: ReportTotals;
  categories: CategoryRow[];
  products: ProductSalesRow[];
  /** Sales tax collected in the period, kept out of revenue (migration 0016). */
  tax: TaxCollectedRow[];
  /**
   * Takings held for others, such as tips, by line (migration 0053): in the
   * till, kept out of revenue. Empty for a shop with no such line.
   */
  held?: HeldRow[];
}

/** What one counter line held for others took in a period. */
export interface HeldRow {
  lineId: number;
  name: string;
  cents: number;
}

/** Sales tax collected under one name and percent in a period. */
export interface TaxCollectedRow {
  name: string;
  percent: number;
  cents: number;
}

export async function getPeriods(
  shopId: number,
  from: string,
  to: string,
  grouping: Grouping,
): Promise<PeriodRow[]> {
  const unit = TRUNC_UNIT[grouping];
  const label = LABEL_FORMAT[grouping];
  const length = BUCKET_LENGTH[grouping];

  const { rows } = await getPool().query<PeriodRow>(
    `WITH spine AS (
       SELECT generate_series($2::date, $3::date, interval '1 day')::date AS d
     ),
     buckets AS (
       SELECT DISTINCT date_trunc('${unit}', d)::date AS bucket_start FROM spine
     ),
     counter AS (
       SELECT date_trunc('${unit}', business_date)::date AS bucket_start,
              sum(amount_cents)::bigint AS cents
       FROM counter_revenue
       WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
       GROUP BY 1
     ),
     weight AS (
       SELECT date_trunc('${unit}', business_date)::date AS bucket_start,
              sum(amount_cents)::bigint AS cents
       FROM product_sale_revenue
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
       GROUP BY 1
     ),
     deferred AS (
       SELECT date_trunc('${unit}', business_date)::date AS bucket_start,
              sum(amount_cents)::bigint AS cents
       FROM credit_payment_revenue
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
       GROUP BY 1
     ),
     interest AS (
       SELECT date_trunc('${unit}', business_date)::date AS bucket_start,
              sum(amount_cents)::bigint AS cents
       FROM loan_interest_received
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
       GROUP BY 1
     ),
     spend AS (
       SELECT date_trunc('${unit}', business_date)::date AS bucket_start,
              sum(amount_cents)::bigint AS cents
       FROM expenses
       WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
       GROUP BY 1
     ),
     lines AS (
       SELECT bucket_start, jsonb_object_agg(line_id, cents) AS cents FROM (
         SELECT date_trunc('${unit}', l.business_date)::date AS bucket_start, l.line_id,
                sum(l.revenue_cents)::bigint AS cents
         FROM counter_revenue_lines l
         JOIN daily_revenue r ON r.id = l.daily_revenue_id
         WHERE l.shop_id = $1 AND r.voided_at IS NULL AND l.business_date BETWEEN $2 AND $3
         GROUP BY 1, 2
       ) per_line
       GROUP BY bucket_start
     )
     SELECT b.bucket_start::text AS "bucketStart",
            (b.bucket_start + (interval '${length}' - interval '1 day'))::date::text AS "bucketEnd",
            to_char(b.bucket_start, '${label}') AS label,
            coalesce(counter.cents, 0)::bigint AS "counterRevenueCents",
            coalesce(lines.cents, '{}'::jsonb) AS "lineCents",
            coalesce(weight.cents, 0)::bigint AS "bulkRevenueCents",
            coalesce(deferred.cents, 0)::bigint AS "deferredRevenueCents",
            coalesce(interest.cents, 0)::bigint AS "interestRevenueCents",
            (coalesce(counter.cents, 0) + coalesce(weight.cents, 0)
             + coalesce(deferred.cents, 0) + coalesce(interest.cents, 0))::bigint AS "totalRevenueCents",
            coalesce(spend.cents, 0)::bigint AS "expensesCents",
            (coalesce(counter.cents, 0) + coalesce(weight.cents, 0) + coalesce(deferred.cents, 0)
             + coalesce(interest.cents, 0) - coalesce(spend.cents, 0))::bigint AS "netCents",
            -- A first or last bucket clipped by the range would otherwise look
            -- like a bad week rather than an incomplete one.
            (b.bucket_start < $2::date
             OR (b.bucket_start + (interval '${length}' - interval '1 day'))::date > $3::date)
              AS "isPartial"
     FROM buckets b
     LEFT JOIN counter ON counter.bucket_start = b.bucket_start
     LEFT JOIN weight ON weight.bucket_start = b.bucket_start
     LEFT JOIN deferred ON deferred.bucket_start = b.bucket_start
     LEFT JOIN interest ON interest.bucket_start = b.bucket_start
     LEFT JOIN spend ON spend.bucket_start = b.bucket_start
     LEFT JOIN lines ON lines.bucket_start = b.bucket_start
     ORDER BY b.bucket_start`,
    [shopId, from, to],
  );
  return rows;
}

export async function getTotals(shopId: number, from: string, to: string): Promise<ReportTotals> {
  const { rows } = await getPool().query<ReportTotals>(
    `WITH counter AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM counter_revenue
       WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
     ),
     trading AS (
       -- A day the shop traded, which is not the same as a day counter
       -- revenue was recorded. A wholesale-only day, or one whose only money
       -- in was a credit payment, is a trading day too. Counting just the
       -- counter divided every average by too small a number and made such a
       -- day read as one the shop was shut.
       --
       -- UNION rather than UNION ALL: a date that appears in two streams is
       -- still one day.
       --
       -- And only when money actually came in. A "Shop closed" day recorded
       -- with a Count of zero is not a trading day either; counting any row
       -- made this disagree with the reports page and the PDF, which count
       -- money in above zero. One rule now, in all three places.
       SELECT count(*)::bigint AS days FROM (
         SELECT business_date FROM (
           SELECT business_date, amount_cents AS cents FROM counter_revenue
            WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
           UNION ALL
           SELECT business_date, amount_cents FROM product_sale_revenue
            WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
           UNION ALL
           SELECT business_date, amount_cents FROM credit_payment_revenue
            WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
           UNION ALL
           SELECT business_date, amount_cents FROM loan_interest_received
            WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
         ) money
         GROUP BY business_date
         HAVING sum(cents) > 0
       ) d
     ),
     weight AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM product_sale_revenue
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
     ),
     deferred AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM credit_payment_revenue
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
     ),
     interest AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM loan_interest_received
       WHERE shop_id = $1 AND business_date BETWEEN $2 AND $3
     ),
     spend AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM expenses
       WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
     ),
     lines AS (
       SELECT coalesce(jsonb_object_agg(line_id, cents), '{}'::jsonb) AS cents FROM (
         SELECT l.line_id, sum(l.revenue_cents)::bigint AS cents
         FROM counter_revenue_lines l
         JOIN daily_revenue r ON r.id = l.daily_revenue_id
         WHERE l.shop_id = $1 AND r.voided_at IS NULL AND l.business_date BETWEEN $2 AND $3
         GROUP BY l.line_id
       ) per_line
     )
     SELECT counter.cents AS "counterRevenueCents",
            lines.cents AS "lineCents",
            weight.cents AS "bulkRevenueCents",
            deferred.cents AS "deferredRevenueCents",
            interest.cents AS "interestRevenueCents",
            (counter.cents + weight.cents + deferred.cents + interest.cents)::bigint
              AS "totalRevenueCents",
            spend.cents AS "expensesCents",
            (counter.cents + weight.cents + deferred.cents + interest.cents - spend.cents)::bigint
              AS "netCents",
            trading.days::int AS "tradingDays"
     FROM counter, weight, deferred, interest, spend, trading, lines`,
    [shopId, from, to],
  );
  return rows[0]!;
}

export async function getExpensesByCategory(
  shopId: number,
  from: string,
  to: string,
): Promise<CategoryRow[]> {
  const { rows } = await getPool().query<CategoryRow>(
    `SELECT c.name AS "categoryName",
            sum(e.amount_cents)::bigint AS "amountCents",
            count(*)::int AS "entryCount"
     FROM expenses e
     JOIN expense_categories c ON c.id = e.category_id
     WHERE e.shop_id = $1 AND e.voided_at IS NULL AND e.business_date BETWEEN $2 AND $3
     GROUP BY c.name
     ORDER BY sum(e.amount_cents) DESC, c.name`,
    [shopId, from, to],
  );
  return rows;
}

export async function getBulkSalesByProduct(
  shopId: number,
  from: string,
  to: string,
  limit = 10,
): Promise<ProductSalesRow[]> {
  const { rows } = await getPool().query<ProductSalesRow>(
    // Grouped by product: its type, brand and name together. Several brands
    // carry the same name, and one name can be sold as two types, so grouping
    // by less would add up different products, and grams to units.
    `SELECT b.name AS "brandName",
            v.canonical_name AS "varietyName",
            t.name AS "typeName",
            t.unit_kind AS "unitKind", t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
            sum(w.quantity)::int AS quantity,
            sum(w.size_amount * w.quantity)::float8 AS amount,
            sum(w.line_total_cents)::bigint AS "amountCents"
     FROM bulk_sales w
     JOIN products p ON p.id = w.product_id
     JOIN product_types t ON t.id = p.product_type_id
     JOIN varieties v ON v.id = p.variety_id
     JOIN brands b ON b.id = p.brand_id
     WHERE w.shop_id = $1 AND w.voided_at IS NULL AND w.business_date BETWEEN $2 AND $3
     GROUP BY p.id, b.name, v.canonical_name, t.name, t.unit_kind, t.measure_unit, t.cost_unit
     ORDER BY sum(w.line_total_cents) DESC, v.canonical_name, b.name, t.name
     LIMIT $4`,
    [shopId, from, to, limit],
  );
  return rows;
}

/**
 * Sales tax collected in a period, by the name and percent it was charged
 * under: a cash invoice's tax on its date, a credit invoice's as each
 * payment brings it in (deferred_payment_revenue), a product sale's off an
 * invoice on its day (migration 0050), and the tax in counter takings on
 * their day (migration 0046). It is held for the tax
 * authority, so it is not revenue.
 */
export async function getTaxCollected(
  shopId: number,
  from: string,
  to: string,
): Promise<TaxCollectedRow[]> {
  const { rows } = await getPool().query<TaxCollectedRow>(
    `SELECT t.name, t.percent::float8 AS percent, sum(t.cents)::bigint::float8 AS cents
       FROM (
        SELECT i.tax_name AS name, i.tax_percent AS percent, x.cents
       FROM (
         -- Less the tax paid back with cash refunds, on the day it went back.
         SELECT w.invoice_id, w.tax_cents AS cents FROM product_sale_revenue w
          WHERE w.shop_id = $1 AND w.tax_cents <> 0
            AND w.business_date BETWEEN $2 AND $3
         UNION ALL
         SELECT r.invoice_id, r.tax_cents FROM credit_payment_revenue r
          WHERE r.shop_id = $1 AND r.tax_cents <> 0 AND r.business_date BETWEEN $2 AND $3
       ) x
       JOIN invoices i ON i.id = x.invoice_id
        UNION ALL
        -- Product sales off an invoice, at the rate each sale was made under
        -- (migration 0050), less the tax paid back with their cash refunds.
        SELECT b.tax_name, b.tax_percent, b.tax_cents
          FROM bulk_sales b
         WHERE b.shop_id = $1 AND b.invoice_id IS NULL AND b.voided_at IS NULL
           AND b.tax_cents <> 0 AND b.business_date BETWEEN $2 AND $3
        UNION ALL
        SELECT b.tax_name, b.tax_percent, -c.tax_cents
          FROM cash_refunds c
          JOIN bulk_sales b ON b.id = c.bulk_sale_id
         WHERE c.shop_id = $1 AND b.invoice_id IS NULL AND c.tax_cents <> 0
           AND c.business_date BETWEEN $2 AND $3
        UNION ALL
        -- The tax in counter takings, at the rate each entry was taken under.
        SELECT l.tax_name, l.tax_percent, l.tax_cents
          FROM counter_revenue_lines l
          JOIN daily_revenue d ON d.id = l.daily_revenue_id
         WHERE l.shop_id = $1 AND d.voided_at IS NULL AND l.tax_cents <> 0
           AND l.business_date BETWEEN $2 AND $3
       ) t
      GROUP BY t.name, t.percent
      ORDER BY t.name, t.percent`,
    [shopId, from, to],
  );
  return rows;
}

/**
 * Takings held for others in a period, by line (migration 0053): tips and
 * the like, counted in the till on their day but not the business's revenue.
 * Paid out with an expense in a category that is not a cost (0042).
 */
export async function getHeldForOthers(
  shopId: number,
  from: string,
  to: string,
): Promise<HeldRow[]> {
  const { rows } = await getPool().query<HeldRow>(
    `SELECT rl.id::int AS "lineId", rl.name, sum(l.held_cents)::bigint::float8 AS cents
       FROM counter_revenue_lines l
       JOIN daily_revenue d ON d.id = l.daily_revenue_id
       JOIN revenue_lines rl ON rl.id = l.line_id
      WHERE l.shop_id = $1 AND d.voided_at IS NULL AND l.held
        AND l.business_date BETWEEN $2 AND $3
      GROUP BY rl.id, rl.name, rl.sort_order
      ORDER BY rl.sort_order, lower(rl.name), rl.id`,
    [shopId, from, to],
  );
  return rows;
}

export async function getReport(
  shopId: number,
  from: string,
  to: string,
  grouping: Grouping,
): Promise<Report> {
  const [lines, periods, totals, categories, products, tax, held] = await Promise.all([
    listRevenueLines(shopId, { from, to }),
    getPeriods(shopId, from, to, grouping),
    getTotals(shopId, from, to),
    getExpensesByCategory(shopId, from, to),
    getBulkSalesByProduct(shopId, from, to),
    getTaxCollected(shopId, from, to),
    getHeldForOthers(shopId, from, to),
  ]);
  return { from, to, grouping, lines, periods, totals, categories, products, tax, held };
}

/**
 * The earliest business date with any entry, or null for a shop with none.
 * Where "All time" starts. Voided entries are left out, as everywhere else in
 * reporting: one keyed with a wrong year would otherwise drag the start back
 * across years of nothing.
 */
export async function getFirstRecordedDate(shopId: number): Promise<string | null> {
  const { rows } = await getPool().query<{ first: string | null }>(
    `SELECT min(d)::text AS first FROM (
       SELECT min(business_date) AS d FROM daily_revenue WHERE shop_id = $1 AND voided_at IS NULL
       UNION ALL SELECT min(business_date) FROM bulk_sales WHERE shop_id = $1 AND voided_at IS NULL
       UNION ALL SELECT min(business_date) FROM expenses WHERE shop_id = $1 AND voided_at IS NULL
       UNION ALL SELECT min(business_date) FROM deferred_payments WHERE shop_id = $1 AND voided_at IS NULL
       UNION ALL SELECT min(business_date) FROM loan_interest_received WHERE shop_id = $1
     ) firsts`,
    [shopId],
  );
  return rows[0]?.first ?? null;
}
