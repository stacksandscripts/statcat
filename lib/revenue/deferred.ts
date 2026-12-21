/**
 * Reading the credit ledger.
 *
 * Outstanding is always computed as the sale total minus its unvoided
 * payments, never stored. A stored balance is a second copy of the truth that
 * drifts the first time a payment is voided.
 */
import { businessToday } from '@/lib/reporting/today';
import { getPool } from '@/lib/db/client';
import type { UnitKind, MeasureUnit } from '@/lib/products';

export interface DeferredSaleRow {
  id: number;
  /** A charge on a credit invoice (migration 0017): its label; the goods fields are then blank. */
  chargeLabel?: string | null;
  businessDate: string;
  buyerId: number;
  buyerName: string;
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
  priceUnit: MeasureUnit | null;
  pricePerUnitCents: number | null;
  /** What the buyer owes for it: the goods plus any sales tax (migration 0016). */
  totalCents: number;
  /** The sales tax in that total; 0 off a taxed invoice. */
  taxCents: number;
  paidCents: number;
  /** Returns taken off what the buyer owes, with their tax (migration 0029). */
  returnedCents: number;
  outstandingCents: number;
  dueDate: string | null;
  notes: string | null;
  version: number;
  /** Set when the debt was given up on. The sale and its payments remain. */
  writtenOffAt: Date | null;
  writeOffReason: string | null;
  /** Days since the goods went out, for a debt that is still open. */
  ageDays: number;
}

export interface BuyerBalance {
  buyerId: number;
  buyerName: string;
  outstandingCents: number;
  openSales: number;
  oldestDate: string;
  oldestAgeDays: number;
}

export interface DeferredTotals {
  outstandingCents: number;
  openSales: number;
  buyerCount: number;
  /** Outstanding on sales whose agreed due date has passed. */
  overdueCents: number;
  /** Received in the last 30 days, which is what the ledger turns into revenue. */
  collectedRecentCents: number;
  /** Balance given up on. Excluded from outstanding, never from revenue. */
  writtenOffCents: number;
}

export interface DeferredPaymentRow {
  id: number;
  businessDate: string;
  amountCents: number;
  notes: string | null;
  version: number;
  saleId: number;
  buyerName: string;
  varietyName: string;
}

/**
 * Sale totals with what has been paid against them.
 *
 * `today` names the parameter holding the shop's business date. Ageing used
 * the database's current_date, which is UTC: every sale aged a day early from
 * 8pm Eastern, and a debt due today showed as overdue for the last hours of
 * its due date.
 */
const withBalance = (today: string) => `
  SELECT s.id, s.business_date::text AS "businessDate", s.buyer_id AS "buyerId",
         b.name AS "buyerName", s.charge_label AS "chargeLabel",
         coalesce(br.name, '') AS "brandName", coalesce(v.canonical_name, '') AS "varietyName",
         coalesce(t.name, '') AS "typeName", coalesce(t.unit_kind, 'count') AS "unitKind",
         t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
         coalesce(s.size_label, '') AS "sizeLabel", coalesce(s.size_amount, 1)::float8 AS "sizeAmount",
         s.variant_label AS "variantLabel",
         s.quantity, s.unit_price_cents AS "unitPriceCents",
         s.price_unit AS "priceUnit", s.price_per_unit_cents AS "pricePerUnitCents",
         (s.total_cents + s.tax_cents)::bigint AS "totalCents",
         s.tax_cents AS "taxCents",
         coalesce(p.paid, 0)::bigint AS "paidCents",
         (rt.cents + rt.tax_cents)::bigint AS "returnedCents",
         (s.total_cents + s.tax_cents - rt.cents - rt.tax_cents - coalesce(p.paid, 0))::bigint
           AS "outstandingCents",
         s.due_date::text AS "dueDate", s.notes, s.version,
         s.written_off_at AS "writtenOffAt", s.write_off_reason AS "writeOffReason",
         (${today}::date - s.business_date)::int AS "ageDays"
  FROM deferred_sales s
  JOIN buyers b ON b.id = s.buyer_id
  -- A charge on a credit invoice (migration 0017) has no product: kept by the left joins.
  LEFT JOIN brands br ON br.id = s.brand_id
  LEFT JOIN varieties v ON v.id = s.variety_id
  LEFT JOIN products pr ON pr.id = s.product_id
  LEFT JOIN product_types t ON t.id = pr.product_type_id
  LEFT JOIN (
    SELECT deferred_sale_id, sum(amount_cents)::bigint AS paid
    FROM deferred_payments WHERE voided_at IS NULL GROUP BY deferred_sale_id
  ) p ON p.deferred_sale_id = s.id
  -- Returns taken off what the buyer owes (migration 0029).
  CROSS JOIN LATERAL credit_returned(s.id) rt
  WHERE s.shop_id = $1 AND s.voided_at IS NULL`;

export async function getDeferredSales(
  shopId: number,
  status: 'open' | 'settled' | 'written_off' | 'all' = 'open',
  today?: string,
): Promise<DeferredSaleRow[]> {
  today ??= await businessToday();
  const filter =
    status === 'open'
      ? 'AND s.written_off_at IS NULL AND s.total_cents + s.tax_cents - rt.cents - rt.tax_cents > coalesce(p.paid, 0)'
      : status === 'settled'
        ? 'AND s.written_off_at IS NULL AND s.total_cents + s.tax_cents - rt.cents - rt.tax_cents <= coalesce(p.paid, 0)'
        : status === 'written_off'
          ? 'AND s.written_off_at IS NOT NULL'
          : '';

  // Oldest debt first: the one most likely to need chasing.
  const { rows } = await getPool().query<DeferredSaleRow>(
    `${withBalance('$2')} ${filter} ORDER BY s.business_date, s.id`,
    [shopId, today],
  );
  return rows;
}

export async function getDeferredSale(
  shopId: number,
  id: number,
  today?: string,
): Promise<DeferredSaleRow | null> {
  today ??= await businessToday();
  const { rows } = await getPool().query<DeferredSaleRow>(`${withBalance('$3')} AND s.id = $2`, [
    shopId,
    id,
    today,
  ]);
  return rows[0] ?? null;
}

export async function getOutstandingByBuyer(
  shopId: number,
  today?: string,
): Promise<BuyerBalance[]> {
  today ??= await businessToday();
  const { rows } = await getPool().query<BuyerBalance>(
    `WITH balances AS (${withBalance('$2')})
     SELECT "buyerId", "buyerName",
            sum("outstandingCents")::bigint AS "outstandingCents",
            count(*)::int AS "openSales",
            min("businessDate") AS "oldestDate",
            max("ageDays")::int AS "oldestAgeDays"
     FROM balances
     WHERE "outstandingCents" > 0 AND "writtenOffAt" IS NULL
     GROUP BY "buyerId", "buyerName"
     ORDER BY sum("outstandingCents") DESC, "buyerName"`,
    [shopId, today],
  );
  return rows;
}

export async function getDeferredTotals(shopId: number, today?: string): Promise<DeferredTotals> {
  today ??= await businessToday();
  const { rows } = await getPool().query<DeferredTotals>(
    `WITH balances AS (${withBalance('$2')}),
     open_debts AS (
       SELECT * FROM balances WHERE "outstandingCents" > 0 AND "writtenOffAt" IS NULL
     ),
     written_off AS (
       SELECT coalesce(sum("outstandingCents"), 0)::bigint AS cents
       FROM balances WHERE "writtenOffAt" IS NOT NULL
     ),
     collected AS (
       SELECT coalesce(sum(amount_cents), 0)::bigint AS cents
       FROM deferred_payments
       WHERE shop_id = $1 AND voided_at IS NULL
         AND business_date > $2::date - 30
     )
     SELECT coalesce(sum(o."outstandingCents"), 0)::bigint AS "outstandingCents",
            count(o.*)::int AS "openSales",
            count(DISTINCT o."buyerId")::int AS "buyerCount",
            coalesce(sum(o."outstandingCents") FILTER (
              WHERE o."dueDate" IS NOT NULL AND o."dueDate"::date < $2::date
            ), 0)::bigint AS "overdueCents",
            collected.cents AS "collectedRecentCents",
            written_off.cents AS "writtenOffCents"
     FROM collected CROSS JOIN written_off LEFT JOIN open_debts o ON true
     GROUP BY collected.cents, written_off.cents`,
    [shopId, today],
  );
  return (
    rows[0] ?? {
      outstandingCents: 0,
      openSales: 0,
      buyerCount: 0,
      overdueCents: 0,
      collectedRecentCents: 0,
      writtenOffCents: 0,
    }
  );
}

export async function getPaymentsForSale(
  shopId: number,
  saleId: number,
): Promise<DeferredPaymentRow[]> {
  const { rows } = await getPool().query<DeferredPaymentRow>(
    `SELECT p.id, p.business_date::text AS "businessDate", p.amount_cents AS "amountCents",
            p.notes, p.version, p.deferred_sale_id AS "saleId",
            b.name AS "buyerName", coalesce(v.canonical_name, s.charge_label) AS "varietyName"
     FROM deferred_payments p
     JOIN deferred_sales s ON s.id = p.deferred_sale_id
     JOIN buyers b ON b.id = s.buyer_id
     LEFT JOIN varieties v ON v.id = s.variety_id
     WHERE p.shop_id = $1 AND p.deferred_sale_id = $2 AND p.voided_at IS NULL
     ORDER BY p.business_date, p.id`,
    [shopId, saleId],
  );
  return rows;
}

/** Payments received on one day. This is the day's revenue from the ledger. */
export async function getPaymentsForDay(
  shopId: number,
  businessDate: string,
): Promise<DeferredPaymentRow[]> {
  const { rows } = await getPool().query<DeferredPaymentRow>(
    `SELECT p.id, p.business_date::text AS "businessDate", p.amount_cents AS "amountCents",
            p.notes, p.version, p.deferred_sale_id AS "saleId",
            b.name AS "buyerName", coalesce(v.canonical_name, s.charge_label) AS "varietyName"
     FROM deferred_payments p
     JOIN deferred_sales s ON s.id = p.deferred_sale_id
     JOIN buyers b ON b.id = s.buyer_id
     LEFT JOIN varieties v ON v.id = s.variety_id
     WHERE p.shop_id = $1 AND p.business_date = $2 AND p.voided_at IS NULL
     ORDER BY p.id`,
    [shopId, businessDate],
  );
  return rows;
}
