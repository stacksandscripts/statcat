import { getPool } from '@/lib/db/client';
import { goodsLabel } from '@/lib/products';
import { ageBucket, AGE_BUCKETS, type AgeBucket } from './invoices';

/**
 * A customer statement: what one buyer owed at the start of a period, every
 * credit sale, payment and write-off in it, what they owe at its end, and
 * how old that is. Built from the credit ledger as it stands, so it always
 * agrees with the Credit and Invoices pages: voided sales and payments are
 * left out, as if they never happened.
 *
 * The lines of one invoice are one entry, under its number; a credit sale
 * off any invoice is an entry of its own. A payment against an invoice is
 * spread over its lines by the app, so a day's payments on one invoice are
 * one entry too. What a sale owes includes its sales tax (migration 0016).
 * A write-off is dated by the day it was made in the business's timezone
 * (never before the sale), and is what was still owed then.
 */

export type StatementEntryKind = 'invoice' | 'sale' | 'payment' | 'return' | 'write_off';

export interface StatementEntry {
  readonly date: string;
  readonly kind: StatementEntryKind;
  /** The invoice number, or what a sale off any invoice was of. */
  readonly reference: string;
  /** When an invoice or sale is due; null for payments and write-offs, or none agreed. */
  readonly dueDate: string | null;
  /** Added to what is owed (a sale), or 0. */
  readonly chargeCents: number;
  /** Taken off what is owed (a payment, return to the account or write-off), or 0. */
  readonly creditCents: number;
  /** What is owed after this entry. */
  readonly balanceCents: number;
}

export interface Statement {
  readonly buyerId: number;
  readonly buyerName: string;
  readonly from: string;
  readonly to: string;
  /** Owed at the start of `from`. */
  readonly openingCents: number;
  readonly entries: readonly StatementEntry[];
  /** Owed at the end of `to`. */
  readonly closingCents: number;
  /** The closing balance by days past due on `to`. */
  readonly ageing: Readonly<Record<AgeBucket, number>>;
}

interface SaleRow {
  id: number;
  key: string;
  invoiceNumber: string | null;
  businessDate: string;
  dueDate: string | null;
  owedCents: number;
  brandName: string;
  varietyName: string;
  typeName: string;
  variantLabel: string | null;
  sizeLabel: string;
  quantity: number;
  writtenOffOn: string | null;
}

interface PaymentRow {
  key: string;
  saleId: number;
  businessDate: string;
  amountCents: number;
}

/** Whole days from one YYYY-MM-DD to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * One buyer's statement for `from` to `to` (inclusive). Null when the buyer
 * is not the shop's. Reads nothing after `to`, so a statement for a past
 * period is the same whenever it is printed, unless an entry in it is voided.
 */
export async function getStatement(
  shopId: number,
  buyerId: number,
  from: string,
  to: string,
  timezone: string,
): Promise<Statement | null> {
  const pool = getPool();
  const buyer = await pool.query<{ name: string }>(
    'SELECT name FROM buyers WHERE id = $1 AND shop_id = $2',
    [buyerId, shopId],
  );
  if (!buyer.rows[0]) return null;

  const [sales, payments, returned] = await Promise.all([
    pool.query<SaleRow>(
      `SELECT s.id::int AS id,
              CASE WHEN s.invoice_id IS NULL THEN 's' || s.id ELSE 'i' || s.invoice_id END AS key,
              i.number AS "invoiceNumber",
              coalesce(i.business_date, s.business_date)::text AS "businessDate",
              coalesce(i.due_date, s.due_date)::text AS "dueDate",
              (s.total_cents + s.tax_cents)::float8 AS "owedCents",
              coalesce(br.name, '') AS "brandName", coalesce(v.canonical_name, '') AS "varietyName",
              coalesce(t.name, '') AS "typeName", s.variant_label AS "variantLabel",
              s.size_label AS "sizeLabel", s.quantity,
              CASE WHEN s.written_off_at IS NULL
                     OR greatest((s.written_off_at AT TIME ZONE $4)::date, s.business_date) > $3::date
                   THEN NULL
                   ELSE greatest((s.written_off_at AT TIME ZONE $4)::date, s.business_date)::text
              END AS "writtenOffOn"
         FROM deferred_sales s
         LEFT JOIN invoices i ON i.id = s.invoice_id
         LEFT JOIN brands br ON br.id = s.brand_id
         LEFT JOIN varieties v ON v.id = s.variety_id
         LEFT JOIN products pr ON pr.id = s.product_id
         LEFT JOIN product_types t ON t.id = pr.product_type_id
        WHERE s.shop_id = $1 AND s.buyer_id = $2 AND s.voided_at IS NULL
          AND s.business_date <= $3::date
        ORDER BY s.business_date, s.id`,
      [shopId, buyerId, to, timezone],
    ),
    pool.query<PaymentRow>(
      `SELECT CASE WHEN s.invoice_id IS NULL THEN 's' || s.id ELSE 'i' || s.invoice_id END AS key,
              s.id::int AS "saleId", p.business_date::text AS "businessDate",
              p.amount_cents::float8 AS "amountCents"
         FROM deferred_payments p
         JOIN deferred_sales s ON s.id = p.deferred_sale_id
        WHERE s.shop_id = $1 AND s.buyer_id = $2 AND s.voided_at IS NULL
          AND p.voided_at IS NULL AND p.business_date <= $3::date
        ORDER BY p.business_date, p.id`,
      [shopId, buyerId, to],
    ),
    // Goods brought back and taken off the account (migration 0029). A cash
    // refund leaves the balance as it was: the goods and the money both
    // went back. So does the cash part of a return off the account, which
    // gave back what had been paid (migration 0041).
    pool.query<PaymentRow>(
      `SELECT CASE WHEN s.invoice_id IS NULL THEN 's' || s.id ELSE 'i' || s.invoice_id END AS key,
              s.id::int AS "saleId", r.business_date::text AS "businessDate",
              (r.refund_cents + r.refund_tax_cents - r.cash_back_cents - r.cash_back_tax_cents)::float8
                AS "amountCents"
         FROM sale_returns r
         JOIN deferred_sales s ON s.id = r.deferred_sale_id
        WHERE s.shop_id = $1 AND s.buyer_id = $2 AND s.voided_at IS NULL
          AND r.voided_at IS NULL AND r.refund_method = 'account'
          AND r.refund_cents + r.refund_tax_cents > r.cash_back_cents + r.cash_back_tax_cents
          AND r.business_date <= $3::date
        ORDER BY r.business_date, r.id`,
      [shopId, buyerId, to],
    ),
  ]);

  // Everything that moved the balance, as one list of dated amounts.
  interface Movement {
    key: string;
    date: string;
    kind: StatementEntryKind;
    cents: number;
  }
  const movements: Movement[] = [];
  const references = new Map<string, { reference: string; dueDate: string | null }>();
  const paidBySale = new Map<number, number>();
  for (const payment of payments.rows) {
    paidBySale.set(payment.saleId, (paidBySale.get(payment.saleId) ?? 0) + payment.amountCents);
    movements.push({
      key: payment.key,
      date: payment.businessDate,
      kind: 'payment',
      cents: -payment.amountCents,
    });
  }
  for (const back of returned.rows) {
    paidBySale.set(back.saleId, (paidBySale.get(back.saleId) ?? 0) + back.amountCents);
    movements.push({
      key: back.key,
      date: back.businessDate,
      kind: 'return',
      cents: -back.amountCents,
    });
  }
  for (const sale of sales.rows) {
    if (!references.has(sale.key)) {
      references.set(sale.key, {
        reference:
          sale.invoiceNumber ??
          `${sale.quantity > 1 ? `${sale.quantity} × ` : ''}${sale.sizeLabel} ${goodsLabel(sale)}`,
        dueDate: sale.dueDate,
      });
    }
    movements.push({
      key: sale.key,
      date: sale.businessDate,
      kind: sale.invoiceNumber ? 'invoice' : 'sale',
      cents: sale.owedCents,
    });
    if (sale.writtenOffOn) {
      // Nothing is paid on a sale once it is written off (enforce_deferred_payment).
      const left = sale.owedCents - (paidBySale.get(sale.id) ?? 0);
      if (left > 0) {
        movements.push({ key: sale.key, date: sale.writtenOffOn, kind: 'write_off', cents: -left });
      }
    }
  }

  // What each invoice or sale still owes on `to`, for the ageing.
  const owedByKey = new Map<string, number>();
  for (const movement of movements) {
    owedByKey.set(movement.key, (owedByKey.get(movement.key) ?? 0) + movement.cents);
  }
  const ageing = Object.fromEntries(AGE_BUCKETS.map((bucket) => [bucket, 0])) as Record<
    AgeBucket,
    number
  >;
  for (const [key, owed] of owedByKey) {
    if (owed <= 0) continue;
    const first = sales.rows.find((sale) => sale.key === key)!;
    ageing[ageBucket(daysBetween(first.dueDate ?? first.businessDate, to))] += owed;
  }

  // Before the period, one opening balance; within it, an entry per
  // invoice, sale, day's payments on one of them, or write-off.
  let opening = 0;
  const grouped = new Map<string, Movement>();
  for (const movement of movements) {
    if (movement.date < from) {
      opening += movement.cents;
      continue;
    }
    const id = `${movement.date}|${movement.kind}|${movement.key}`;
    const seen = grouped.get(id);
    if (seen) seen.cents += movement.cents;
    else grouped.set(id, { ...movement });
  }
  const order: Record<StatementEntryKind, number> = {
    invoice: 0,
    sale: 0,
    payment: 1,
    return: 1,
    write_off: 2,
  };
  const inPeriod = [...grouped.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      order[a.kind] - order[b.kind] ||
      (references.get(a.key)?.reference ?? '').localeCompare(
        references.get(b.key)?.reference ?? '',
      ),
  );
  let balance = opening;
  const entries = inPeriod.map((movement): StatementEntry => {
    balance += movement.cents;
    const about = references.get(movement.key)!;
    const charges = movement.kind === 'invoice' || movement.kind === 'sale';
    return {
      date: movement.date,
      kind: movement.kind,
      reference: about.reference,
      dueDate: charges ? about.dueDate : null,
      chargeCents: charges ? movement.cents : 0,
      creditCents: charges ? 0 : -movement.cents,
      balanceCents: balance,
    };
  });

  return {
    buyerId,
    buyerName: buyer.rows[0].name,
    from,
    to,
    openingCents: opening,
    entries,
    closingCents: balance,
    ageing,
  };
}
