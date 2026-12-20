import { getPool } from '@/lib/db/client';
import type { UnitKind, MeasureUnit } from '@/lib/products';
import { businessToday } from '@/lib/reporting/today';
import type { DeferredPaymentRow } from './deferred';
import { listReturnsForDay, paidBackCents, type SaleReturn } from './returns';

/**
 * Reads for the daily workflow.
 *
 * Totals are computed in PostgreSQL rather than in the browser, and the two
 * revenue streams are summed, never cross-checked: counter revenue and weight
 * sales are independent, as recorded in the data dictionary.
 */

export interface CounterRevenue {
  id: number;
  businessDate: string;
  amountCents: number;
  notes: string | null;
  version: number;
  /** How the figure splits, for a shop that counts in lines. Empty otherwise. */
  lines: {
    lineId: number;
    amountCents: number;
    taxCents: number;
    taxPercent: number;
    /** Held for others, such as tips (migration 0053): not revenue. */
    heldCents: number;
  }[];
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
}

export interface ExpenseRow {
  id: number;
  amountCents: number;
  categoryId: number;
  categoryName: string;
  notes: string | null;
  version: number;
  createdByName: string | null;
  /** Salary: only the owner may see who it paid, or correct it. */
  paysStaff: boolean;
  /** Who it paid. Render only for pay:read. */
  staffName: string | null;
  /** Who any other expense paid (migration 0033). Anyone may see it. */
  payeeName: string | null;
}

export interface BulkSaleRow {
  id: number;
  /** A charge on a cash invoice (migration 0017): its label; the goods fields are then blank. */
  chargeLabel?: string | null;
  brandName: string;
  varietyName: string;
  typeName: string;
  unitKind: UnitKind;
  measureUnit?: MeasureUnit | null;
  costUnit?: MeasureUnit | null;
  sizeLabel: string;
  /** The variant sold (migration 0009), as it was labelled then. */
  variantLabel?: string | null;
  /** One item's amount in the product's unit. */
  sizeAmount: number;
  quantity: number;
  unitPriceCents: number;
  /** Sold by weight (migration 0006): what the price was per, and the price per one. */
  priceUnit?: MeasureUnit | null;
  pricePerUnitCents?: number | null;
  /** Taken off the line (migration 0027); 0 for none. */
  discountCents?: number;
  discountPercent?: number | null;
  /** After any discount. */
  lineTotalCents: number;
  /**
   * The sales tax on the line (migration 0016): an invoice's, or off an
   * invoice its product type's (migration 0050). 0 for none.
   */
  taxCents: number;
  /** Off an invoice, the tax's name; null on an invoice or for none (0050). */
  taxName?: string | null;
  taxPercent?: number;
  /** The tax was in the price, so the line total is the price less it (0050). */
  taxIncluded?: boolean;
  /**
   * What the sale cost, for the line: null for a sale of a product with no
   * cost yet. The owner's only
   * (pay:read); the page shows it to no one else.
   */
  lineCostCents: number | null;
  version: number;
  createdByName: string | null;
  /** The invoice the sale is a line of (migration 0008), if any. */
  invoiceId?: number | null;
  invoiceNumber?: string | null;
}

export interface DayView {
  businessDate: string;
  isClosed: boolean;
  counterRevenue: CounterRevenue | null;
  expenses: ExpenseRow[];
  bulkSales: BulkSaleRow[];
  /** Credit payments received on this day. Revenue, dated by arrival. */
  deferredPayments: DeferredPaymentRow[];
  /** Goods brought back on this day; cash refunds come off its revenue. */
  returns: SaleReturn[];
  counterRevenueCents: number;
  bulkRevenueCents: number;
  deferredRevenueCents: number;
  /** Interest received on cash loans on this day. */
  otherIncomeCents: number;
  totalRevenueCents: number;
  expensesCents: number;
  netCents: number;
}

export async function isDateClosed(shopId: number, businessDate: string): Promise<boolean> {
  const { rows } = await getPool().query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM closed_periods
       WHERE shop_id = $1 AND reopened_at IS NULL
         AND $2::date BETWEEN period_start AND period_end
     ) AS exists`,
    [shopId, businessDate],
  );
  return rows[0]?.exists ?? false;
}

export async function getDay(shopId: number, businessDate: string): Promise<DayView> {
  const pool = getPool();

  const [revenue, expenses, bulkSales, deferredPayments, interest, closed, dayReturns] =
    await Promise.all([
      pool.query<CounterRevenue>(
        `SELECT r.id, r.business_date::text AS "businessDate", r.amount_cents AS "amountCents",
              r.notes, r.version, r.created_at AS "createdAt", r.updated_at AS "updatedAt",
              coalesce(c.display_name, c.email) AS "createdByName",
              coalesce(u.display_name, u.email) AS "updatedByName",
              coalesce(
                (SELECT json_agg(json_build_object('lineId', l.line_id, 'amountCents', l.amount_cents,
                                                   'taxCents', l.tax_cents, 'taxPercent', l.tax_percent::float8,
                                                   'heldCents', l.held_cents)
                                 ORDER BY rl.sort_order, lower(rl.name))
                   FROM counter_revenue_lines l
                   JOIN revenue_lines rl ON rl.id = l.line_id
                  WHERE l.daily_revenue_id = r.id),
                '[]'
              ) AS lines
       FROM daily_revenue r
       LEFT JOIN app_users c ON c.id = r.created_by
       LEFT JOIN app_users u ON u.id = r.updated_by
       WHERE r.shop_id = $1 AND r.business_date = $2 AND r.voided_at IS NULL`,
        [shopId, businessDate],
      ),
      pool.query<ExpenseRow>(
        `SELECT e.id, e.amount_cents AS "amountCents", e.category_id AS "categoryId",
              c.name AS "categoryName", e.notes, e.version,
              coalesce(a.display_name, a.email) AS "createdByName",
              c.pays_staff AS "paysStaff", st.name AS "staffName", p.name AS "payeeName"
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN staff st ON st.id = e.staff_id
       LEFT JOIN payees p ON p.id = e.payee_id
       LEFT JOIN app_users a ON a.id = e.created_by
       WHERE e.shop_id = $1 AND e.business_date = $2 AND e.voided_at IS NULL
       ORDER BY e.id`,
        [shopId, businessDate],
      ),
      pool.query<Omit<BulkSaleRow, 'sizeAmount'> & { sizeAmount: string }>(
        `SELECT w.id, w.charge_label AS "chargeLabel",
              coalesce(b.name, '') AS "brandName", coalesce(v.canonical_name, '') AS "varietyName",
              coalesce(t.name, '') AS "typeName", coalesce(t.unit_kind, 'count') AS "unitKind",
              t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
              coalesce(w.size_label, '') AS "sizeLabel", coalesce(w.size_amount, 1)::text AS "sizeAmount", w.quantity,
              w.variant_label AS "variantLabel",
              w.unit_price_cents AS "unitPriceCents", w.line_total_cents AS "lineTotalCents",
              w.tax_cents::float8 AS "taxCents", w.tax_name AS "taxName",
              w.tax_percent::float8 AS "taxPercent", w.tax_included AS "taxIncluded",
              w.discount_cents::float8 AS "discountCents",
              w.discount_percent::float8 AS "discountPercent",
              w.price_unit AS "priceUnit", w.price_per_unit_cents AS "pricePerUnitCents",
              (w.unit_cost_cents * w.quantity)::bigint AS "lineCostCents",
              w.version, coalesce(a.display_name, a.email) AS "createdByName",
              w.invoice_id::int AS "invoiceId", i.number AS "invoiceNumber"
       FROM bulk_sales w
       LEFT JOIN invoices i ON i.id = w.invoice_id
       -- A charge on a cash invoice (migration 0017) has no product: kept by the left joins.
       LEFT JOIN varieties v ON v.id = w.variety_id
       LEFT JOIN brands b ON b.id = w.brand_id
       LEFT JOIN products p ON p.id = w.product_id
       LEFT JOIN product_types t ON t.id = p.product_type_id
       LEFT JOIN app_users a ON a.id = w.created_by
       WHERE w.shop_id = $1 AND w.business_date = $2 AND w.voided_at IS NULL
       ORDER BY w.id`,
        [shopId, businessDate],
      ),
      // Revenue is each payment less the sales tax it carries (migration 0016).
      pool.query<DeferredPaymentRow & { revenueCents: number }>(
        `SELECT p.id, p.business_date::text AS "businessDate", p.amount_cents AS "amountCents",
              p.notes, p.version, p.deferred_sale_id AS "saleId",
              b.name AS "buyerName", coalesce(v.canonical_name, s.charge_label) AS "varietyName",
              r.amount_cents::float8 AS "revenueCents"
       FROM deferred_payments p
       JOIN deferred_payment_revenue r ON r.payment_id = p.id
       JOIN deferred_sales s ON s.id = p.deferred_sale_id
       JOIN buyers b ON b.id = s.buyer_id
       LEFT JOIN varieties v ON v.id = s.variety_id
       WHERE p.shop_id = $1 AND p.business_date = $2 AND p.voided_at IS NULL
       ORDER BY p.id`,
        [shopId, businessDate],
      ),
      pool.query<{ cents: number }>(
        `SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM other_income WHERE shop_id = $1 AND business_date = $2`,
        [shopId, businessDate],
      ),
      isDateClosed(shopId, businessDate),
      listReturnsForDay(shopId, businessDate),
    ]);

  const counterRevenue = revenue.rows[0] ?? null;
  // Revenue is the takings less the sales tax in them (migration 0046), and
  // less what is held for others, such as tips (migration 0053).
  const counterRevenueCents =
    (counterRevenue?.amountCents ?? 0) -
    (counterRevenue?.lines.reduce(
      (sum, line) => sum + Number(line.taxCents) + Number(line.heldCents),
      0,
    ) ?? 0);
  const bulkSaleRows = bulkSales.rows.map((row) => ({
    ...row,
    sizeAmount: Number(row.sizeAmount),
  }));
  // Money paid back over the counter comes off the day it went back (0029).
  const refunded = (kind: SaleReturn['saleKind']) =>
    dayReturns
      .filter((each) => each.saleKind === kind)
      .reduce((sum, each) => sum + paidBackCents(each), 0);
  const bulkRevenueCents =
    bulkSaleRows.reduce((sum, row) => sum + row.lineTotalCents, 0) - refunded('bulk');
  const expensesCents = expenses.rows.reduce((sum, row) => sum + row.amountCents, 0);
  const deferredRevenueCents =
    deferredPayments.rows.reduce((sum, row) => sum + row.revenueCents, 0) - refunded('deferred');
  const otherIncomeCents = interest.rows[0]?.cents ?? 0;
  const totalRevenueCents =
    counterRevenueCents + bulkRevenueCents + deferredRevenueCents + otherIncomeCents;

  return {
    businessDate,
    isClosed: closed,
    counterRevenue,
    expenses: expenses.rows,
    bulkSales: bulkSaleRows,
    deferredPayments: deferredPayments.rows,
    returns: dayReturns,
    counterRevenueCents,
    bulkRevenueCents,
    deferredRevenueCents,
    otherIncomeCents,
    totalRevenueCents,
    expensesCents,
    netCents: totalRevenueCents - expensesCents,
  };
}

export interface DaySummary {
  businessDate: string;
  counterRevenueCents: number;
  /** The counter figure by line id, for a shop that counts in lines; else empty. */
  lineCents: Record<string, number>;
  bulkRevenueCents: number;
  /** Payments received against credit sales on this day. */
  deferredRevenueCents: number;
  /** Interest received on cash loans on this day. */
  otherIncomeCents: number;
  totalRevenueCents: number;
  expensesCents: number;
  netCents: number;
  hasEntry: boolean;
  /** Money came in: counter, wholesale or credit payments above zero. */
  traded: boolean;
}

/**
 * Recent days, built over a generated date spine.
 *
 * A day with product sales but no counter figure, or the reverse, still appears.
 * Listing only days that happen to have rows would hide exactly the gaps
 * someone needs to notice.
 */
/**
 * The last `days` business days, newest first.
 *
 * Ends on the shop's business day, passed in, not on the database's
 * `current_date`. The database session runs in UTC, so `current_date` turned
 * over at 8pm Eastern in summer and 7pm in winter: for four or five hours every
 * evening the window ended on an empty tomorrow and dropped a real day off the
 * far end, and the trends and the sparkline shifted with no new data.
 */
export async function getRecentDays(
  shopId: number,
  days: number,
  today?: string,
): Promise<DaySummary[]> {
  today ??= await businessToday();
  const { rows } = await getPool().query<DaySummary>(
    `WITH spine AS (
       SELECT generate_series(
         $3::date - ($2::int - 1),
         $3::date,
         interval '1 day'
       )::date AS business_date
     )
     SELECT spine.business_date::text AS "businessDate",
            coalesce(r.amount_cents, 0)::bigint AS "counterRevenueCents",
            coalesce(
              (SELECT jsonb_object_agg(l.line_id, l.revenue_cents)
                 FROM counter_revenue_lines l WHERE l.daily_revenue_id = r.id),
              '{}'::jsonb
            ) AS "lineCents",
            coalesce(w.total, 0)::bigint AS "bulkRevenueCents",
            (coalesce(r.amount_cents, 0) + coalesce(w.total, 0)
             + coalesce(d.total, 0) + coalesce(i.total, 0))::bigint AS "totalRevenueCents",
            coalesce(d.total, 0)::bigint AS "deferredRevenueCents",
            coalesce(i.total, 0)::bigint AS "otherIncomeCents",
            coalesce(e.total, 0)::bigint AS "expensesCents",
            (coalesce(r.amount_cents, 0) + coalesce(w.total, 0) + coalesce(d.total, 0)
             + coalesce(i.total, 0) - coalesce(e.total, 0))::bigint AS "netCents",
            (r.id IS NOT NULL OR w.total IS NOT NULL OR d.total IS NOT NULL
             OR i.total IS NOT NULL OR e.total IS NOT NULL) AS "hasEntry",
            -- Traded means money came in. Not merely that something was recorded:
            -- a day that only paid rent, or a \"Shop closed\" day with a Count of
            -- zero, was counted as traded here and not on the reports page. See
            -- lib/reporting/queries.ts, which now uses the same rule.
            (coalesce(r.amount_cents, 0) + coalesce(w.total, 0) + coalesce(d.total, 0)
             + coalesce(i.total, 0)) > 0
              AS traded
     FROM spine
     LEFT JOIN counter_revenue r
       ON r.shop_id = $1 AND r.business_date = spine.business_date AND r.voided_at IS NULL
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM product_sale_revenue WHERE shop_id = $1 GROUP BY business_date
     ) w ON w.business_date = spine.business_date
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM expenses WHERE shop_id = $1 AND voided_at IS NULL GROUP BY business_date
     ) e ON e.business_date = spine.business_date
     -- Money received against credit sales. Dated by when it arrived, which is
     -- what makes it this day's revenue rather than the sale's.
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM credit_payment_revenue WHERE shop_id = $1 GROUP BY business_date
     ) d ON d.business_date = spine.business_date
     -- Other income: interest received on cash loans, and money in recorded
     -- as other income such as rent received (migration 0054). The loans,
     -- repayments and other money in are not revenue.
     LEFT JOIN (
       SELECT business_date, sum(amount_cents)::bigint AS total
       FROM other_income WHERE shop_id = $1 GROUP BY business_date
     ) i ON i.business_date = spine.business_date
     ORDER BY spine.business_date DESC`,
    [shopId, days, today],
  );
  return rows;
}

export interface AuditEntry {
  id: number;
  tableName: string;
  operation: string;
  occurredAt: Date;
  actorName: string | null;
  rowBefore: Record<string, unknown> | null;
  rowAfter: Record<string, unknown> | null;
  /**
   * For an invoice's rows only: what the invoice comes to, tax included, over
   * its lines that still stand. An invoice's own row holds no money (its lines
   * do), so without this its history row would show no figure.
   */
  invoiceTotalCents: number | null;
}

/** The change history for one business day, across all three streams. */
export async function getDayHistory(shopId: number, businessDate: string): Promise<AuditEntry[]> {
  const { rows } = await getPool().query<AuditEntry>(
    `SELECT a.id, a.table_name AS "tableName", a.operation::text AS operation,
            a.occurred_at AS "occurredAt",
            coalesce(u.display_name, u.email) AS "actorName",
            a.row_before AS "rowBefore", a.row_after AS "rowAfter",
            CASE WHEN a.table_name = 'invoices' THEN (
              SELECT sum(l.cents)::bigint::float8 FROM (
                SELECT w.line_total_cents + w.tax_cents AS cents FROM bulk_sales w
                 WHERE w.invoice_id = a.row_id::bigint AND w.voided_at IS NULL
                UNION ALL
                SELECT s.total_cents + s.tax_cents FROM deferred_sales s
                 WHERE s.invoice_id = a.row_id::bigint AND s.voided_at IS NULL
              ) l
            ) END AS "invoiceTotalCents"
     FROM revenue_audit a
     LEFT JOIN app_users u ON u.id = a.actor_id
     WHERE coalesce(a.row_after ->> 'business_date', a.row_before ->> 'business_date') = $2
       AND coalesce(a.row_after ->> 'shop_id', a.row_before ->> 'shop_id') = $1::text
     ORDER BY a.id DESC
     LIMIT 200`,
    [shopId, businessDate],
  );
  return rows;
}

export interface ExpenseCategoryOption {
  id: number;
  name: string;
  /** An expense here is pay, and names who it paid (migration 0032). */
  paysStaff: boolean;
}

export async function listExpenseCategories(): Promise<ExpenseCategoryOption[]> {
  const { rows } = await getPool().query<ExpenseCategoryOption>(
    `SELECT id, name, pays_staff AS "paysStaff"
       FROM expense_categories WHERE is_active ORDER BY sort_order, name`,
  );
  return rows;
}

/**
 * What a shop has sold without stock before (migration 0051), most used
 * first, for the sale form to offer as it is typed: the same service named
 * the same way keeps the sales by name readable.
 */
export async function listPastChargeLabels(shopId: number, limit = 40): Promise<string[]> {
  const { rows } = await getPool().query<{ label: string }>(
    `SELECT charge_label AS label
       FROM bulk_sales
      WHERE shop_id = $1 AND charge_label IS NOT NULL AND invoice_id IS NULL
        AND voided_at IS NULL
      GROUP BY charge_label
      ORDER BY count(*) DESC, lower(charge_label)
      LIMIT $2`,
    [shopId, limit],
  );
  return rows.map((row) => row.label);
}
