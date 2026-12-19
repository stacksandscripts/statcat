import { getPool } from '@/lib/db/client';
import { businessName } from '@/lib/branding';
import type { BusinessSettings, FeatureKey, Features } from '@/lib/settings/options';
import { centsToDecimal, toCsvRow } from './csv';

/**
 * The books as listings, one row per entry, for the business's accountant
 * (the accounting review, 2026-12-18).
 *
 * The report and expense exports are summaries; an accountant works from the
 * entries behind them. Each listing here is one kind of entry in one shop
 * over a range of dates, as it stands now: voided entries are left out, and
 * a corrected entry shows its corrected figures. Money is a plain decimal and
 * every typed value is guarded against being read as a formula, as in every
 * other export (lib/reporting/csv.ts).
 *
 * What a product cost is the owner's (cost:read), so the cost columns are
 * written only for someone who may see cost.
 */

export const LEDGER_KINDS = [
  'counter',
  'till-checks',
  'sales',
  'returns',
  'credit-sales',
  'credit-payments',
  'bills',
  'money-in',
  'loans',
  'loan-repayments',
  'stock',
] as const;

export type LedgerKind = (typeof LEDGER_KINDS)[number];

export function isLedgerKind(value: string): value is LedgerKind {
  return (LEDGER_KINDS as readonly string[]).includes(value);
}

/**
 * The feature a listing belongs to. The page offers a listing only while its
 * feature is on; the file itself is always served, because what a
 * switched-off feature recorded stays in the books.
 */
const LEDGER_FEATURE: Partial<Record<LedgerKind, FeatureKey>> = {
  sales: 'stock',
  returns: 'stock',
  stock: 'stock',
  'credit-sales': 'credit',
  'credit-payments': 'credit',
  loans: 'loans',
  'loan-repayments': 'loans',
};

/** The listings to offer a business, by the features it has on. */
export function offeredLedgerKinds(features: Features): LedgerKind[] {
  return LEDGER_KINDS.filter((kind) => {
    const feature = LEDGER_FEATURE[kind];
    return feature === undefined || features[feature];
  });
}

type Cell = string | number | null;

interface Column {
  readonly header: string;
  /** The key of the query's column that fills it. */
  readonly key: string;
  /** Cents, written as a decimal. */
  readonly money?: boolean;
  /** Written only for someone who may see what products cost. */
  readonly cost?: boolean;
}

interface Listing {
  readonly title: string;
  /** What the file holds, said once above the rows. */
  readonly note: string;
  readonly columns: readonly Column[];
  /** $1 the shop, $2 and $3 the first and last day. */
  readonly sql: string;
}

/** A product's name as the app writes it: brand, name and type. */
const PRODUCT = `concat_ws(' ', b.name, v.canonical_name)`;

const RECORDED_BY = `coalesce(u.display_name, u.email)`;

export const LISTINGS: Record<LedgerKind, Listing> = {
  counter: {
    title: 'Counter revenue',
    note: 'One row per day: the counter takings recorded for it, the sales tax in them, what was held for others such as tips, and the revenue left.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Takings', key: 'amount', money: true },
      { header: 'Sales tax in takings', key: 'tax', money: true },
      { header: 'Held for others', key: 'held', money: true },
      { header: 'Revenue', key: 'revenue', money: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT r.business_date::text AS date, r.amount_cents AS amount,
                 c.tax_cents AS tax, c.held_cents AS held, c.amount_cents AS revenue, r.notes,
                 ${RECORDED_BY} AS by
            FROM daily_revenue r
            JOIN counter_revenue c ON c.id = r.id
            LEFT JOIN app_users u ON u.id = r.created_by
           WHERE r.shop_id = $1 AND r.voided_at IS NULL AND r.business_date BETWEEN $2 AND $3
           ORDER BY r.business_date, r.id`,
  },
  'till-checks': {
    title: 'Till checks',
    note: 'One row per day the till was checked: the cash it started with, taken and paid out, what it should have held, what was counted, and the difference (over when positive, short when negative). None of it is revenue.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Cash at the start', key: 'float', money: true },
      { header: 'Cash taken', key: 'taken', money: true },
      { header: 'Cash paid out', key: 'paid', money: true },
      { header: 'Should be in the till', key: 'expected', money: true },
      { header: 'Cash counted', key: 'counted', money: true },
      { header: 'Over or short', key: 'difference', money: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT t.business_date::text AS date, t.float_cents AS float, t.cash_in_cents AS taken,
                 t.cash_out_cents AS paid, t.expected_cents AS expected,
                 t.counted_cents AS counted, t.difference_cents AS difference, t.notes,
                 ${RECORDED_BY} AS by
            FROM till_checks t
            LEFT JOIN app_users u ON u.id = t.created_by
           WHERE t.shop_id = $1 AND t.voided_at IS NULL AND t.business_date BETWEEN $2 AND $3
           ORDER BY t.business_date, t.id`,
  },
  'money-in': {
    title: 'Other money in',
    note: 'One row per amount that came in and is not a sale: put in by the owner, borrowed, refunded by a supplier, other income, or other. Only other income, such as rent received, is revenue. A refund names the supplier and the expense category it comes off.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Kind', key: 'kind' },
      { header: 'Amount', key: 'amount', money: true },
      { header: 'Supplier', key: 'supplier' },
      { header: 'Category', key: 'category' },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT m.business_date::text AS date,
                 CASE m.kind WHEN 'capital' THEN 'Put in by the owner' WHEN 'borrowed' THEN 'Borrowed'
                             WHEN 'refund' THEN 'Refund from a supplier'
                             WHEN 'other' THEN 'Other money in'
                             WHEN 'income' THEN 'Other income' ELSE m.kind END AS kind,
                 m.amount_cents AS amount, p.name AS supplier, c.name AS category, m.notes,
                 ${RECORDED_BY} AS by
            FROM money_in m
            LEFT JOIN payees p ON p.id = m.payee_id
            LEFT JOIN expense_categories c ON c.id = m.category_id
            LEFT JOIN app_users u ON u.id = m.created_by
           WHERE m.shop_id = $1 AND m.voided_at IS NULL AND m.business_date BETWEEN $2 AND $3
           ORDER BY m.business_date, m.id`,
  },
  sales: {
    title: 'Product sales',
    note: 'One row per line sold for cash, dated the day of the sale. Total is after the discount and before tax. Returns are listed in their own file.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Invoice', key: 'invoice' },
      { header: 'Product type', key: 'type' },
      { header: 'Product', key: 'product' },
      { header: 'Variant', key: 'variant' },
      { header: 'Sold as', key: 'size' },
      { header: 'Quantity', key: 'quantity' },
      { header: 'Unit price', key: 'unitPrice', money: true },
      { header: 'Discount', key: 'discount', money: true },
      { header: 'Total', key: 'total', money: true },
      { header: 'Tax %', key: 'taxPercent' },
      { header: 'Tax', key: 'tax', money: true },
      { header: 'Unit cost', key: 'unitCost', money: true, cost: true },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT s.business_date::text AS date, i.number AS invoice, t.name AS type,
                 coalesce(s.charge_label, ${PRODUCT}) AS product, s.variant_label AS variant,
                 s.size_label AS size, s.quantity, s.unit_price_cents AS "unitPrice",
                 s.quantity::bigint * s.unit_price_cents - s.line_total_cents AS discount,
                 s.line_total_cents AS total, s.tax_percent::float8 AS "taxPercent",
                 s.tax_cents AS tax, s.unit_cost_cents AS "unitCost", ${RECORDED_BY} AS by
            FROM bulk_sales s
            LEFT JOIN invoices i ON i.id = s.invoice_id
            LEFT JOIN products p ON p.id = s.product_id
            LEFT JOIN product_types t ON t.id = p.product_type_id
            LEFT JOIN brands b ON b.id = s.brand_id
            LEFT JOIN varieties v ON v.id = s.variety_id
            LEFT JOIN app_users u ON u.id = s.created_by
           WHERE s.shop_id = $1 AND s.voided_at IS NULL AND s.business_date BETWEEN $2 AND $3
           ORDER BY s.business_date, s.id`,
  },
  returns: {
    title: 'Returns',
    note: 'One row per return, dated the day the goods came back. Refund includes its tax. A cash refund went back to the buyer; an account refund came off what they owe.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Sale date', key: 'saleDate' },
      { header: 'Sale', key: 'sale' },
      { header: 'Invoice', key: 'invoice' },
      { header: 'Buyer', key: 'buyer' },
      { header: 'Product', key: 'product' },
      { header: 'Quantity', key: 'quantity' },
      { header: 'Refund', key: 'refund', money: true },
      { header: 'Of which tax', key: 'tax', money: true },
      { header: 'Refunded', key: 'method' },
      { header: 'Back in stock', key: 'restock' },
      { header: 'Reason', key: 'reason' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT r.business_date::text AS date,
                 coalesce(s.business_date, d.business_date)::text AS "saleDate",
                 CASE WHEN r.bulk_sale_id IS NOT NULL THEN 'Cash sale' ELSE 'Credit sale' END AS sale,
                 i.number AS invoice, y.name AS buyer,
                 coalesce(s.charge_label, d.charge_label, ${PRODUCT}) AS product,
                 r.quantity, r.refund_cents AS refund, r.refund_tax_cents AS tax,
                 CASE r.refund_method WHEN 'account' THEN 'Off the account' WHEN 'cash' THEN 'In cash'
                                      ELSE r.refund_method END AS method,
                 CASE WHEN r.restock THEN 'yes' ELSE 'no' END AS restock,
                 r.reason, ${RECORDED_BY} AS by
            FROM sale_returns r
            LEFT JOIN bulk_sales s ON s.id = r.bulk_sale_id
            LEFT JOIN deferred_sales d ON d.id = r.deferred_sale_id
            LEFT JOIN invoices i ON i.id = coalesce(s.invoice_id, d.invoice_id)
            LEFT JOIN buyers y ON y.id = d.buyer_id
            LEFT JOIN brands b ON b.id = coalesce(s.brand_id, d.brand_id)
            LEFT JOIN varieties v ON v.id = coalesce(s.variety_id, d.variety_id)
            LEFT JOIN app_users u ON u.id = r.created_by
           WHERE r.shop_id = $1 AND r.voided_at IS NULL AND r.business_date BETWEEN $2 AND $3
           ORDER BY r.business_date, r.id`,
  },
  'credit-sales': {
    title: 'Credit sales',
    note: 'One row per line sold on credit, dated the day of the sale. Owed is the total with its tax; paid and returned are to date, not to the end of the range.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Buyer', key: 'buyer' },
      { header: 'Invoice', key: 'invoice' },
      { header: 'Product type', key: 'type' },
      { header: 'Product', key: 'product' },
      { header: 'Variant', key: 'variant' },
      { header: 'Sold as', key: 'size' },
      { header: 'Quantity', key: 'quantity' },
      { header: 'Unit price', key: 'unitPrice', money: true },
      { header: 'Discount', key: 'discount', money: true },
      { header: 'Total', key: 'total', money: true },
      { header: 'Tax %', key: 'taxPercent' },
      { header: 'Tax', key: 'tax', money: true },
      { header: 'Due', key: 'due' },
      { header: 'Paid to date', key: 'paid', money: true },
      { header: 'Returned off the account', key: 'returned', money: true },
      { header: 'Written off', key: 'writtenOff' },
      { header: 'Unit cost', key: 'unitCost', money: true, cost: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT d.business_date::text AS date, y.name AS buyer, i.number AS invoice,
                 t.name AS type, coalesce(d.charge_label, ${PRODUCT}) AS product,
                 d.variant_label AS variant, d.size_label AS size, d.quantity,
                 d.unit_price_cents AS "unitPrice",
                 d.quantity::bigint * d.unit_price_cents - d.total_cents AS discount,
                 d.total_cents AS total, d.tax_percent::float8 AS "taxPercent", d.tax_cents AS tax,
                 d.due_date::text AS due,
                 (SELECT coalesce(sum(p.amount_cents), 0)::bigint FROM deferred_payments p
                   WHERE p.deferred_sale_id = d.id AND p.voided_at IS NULL) AS paid,
                 (SELECT coalesce(sum(r.refund_cents), 0)::bigint FROM sale_returns r
                   WHERE r.deferred_sale_id = d.id AND r.voided_at IS NULL
                     AND r.refund_method = 'account') AS returned,
                 CASE WHEN d.written_off_at IS NULL THEN 'no' ELSE 'yes' END AS "writtenOff",
                 d.unit_cost_cents AS "unitCost", d.notes, ${RECORDED_BY} AS by
            FROM deferred_sales d
            JOIN buyers y ON y.id = d.buyer_id
            LEFT JOIN invoices i ON i.id = d.invoice_id
            LEFT JOIN products p ON p.id = d.product_id
            LEFT JOIN product_types t ON t.id = p.product_type_id
            LEFT JOIN brands b ON b.id = d.brand_id
            LEFT JOIN varieties v ON v.id = d.variety_id
            LEFT JOIN app_users u ON u.id = d.created_by
           WHERE d.shop_id = $1 AND d.voided_at IS NULL AND d.business_date BETWEEN $2 AND $3
           ORDER BY d.business_date, d.id`,
  },
  'credit-payments': {
    title: 'Credit payments',
    note: 'One row per payment received against a credit sale, dated the day the money arrived. Revenue and tax are the two parts of the amount.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Buyer', key: 'buyer' },
      { header: 'Invoice', key: 'invoice' },
      { header: 'Sale date', key: 'saleDate' },
      { header: 'Amount', key: 'amount', money: true },
      { header: 'Revenue', key: 'revenue', money: true },
      { header: 'Tax', key: 'tax', money: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT p.business_date::text AS date, y.name AS buyer, i.number AS invoice,
                 d.business_date::text AS "saleDate", p.amount_cents AS amount,
                 coalesce(x.amount_cents, p.amount_cents) AS revenue,
                 coalesce(x.tax_cents, 0) AS tax, p.notes, ${RECORDED_BY} AS by
            FROM deferred_payments p
            JOIN deferred_sales d ON d.id = p.deferred_sale_id
            JOIN buyers y ON y.id = d.buyer_id
            LEFT JOIN invoices i ON i.id = d.invoice_id
            LEFT JOIN deferred_payment_revenue x ON x.payment_id = p.id
            LEFT JOIN app_users u ON u.id = p.created_by
           WHERE p.shop_id = $1 AND p.voided_at IS NULL AND p.business_date BETWEEN $2 AND $3
           ORDER BY p.business_date, p.id`,
  },
  bills: {
    title: 'Supplier bills',
    note: 'One row per bill, dated the day on the bill. Paid is to date, not to the end of the range; each payment is an expense in the expenses file, on the day it was paid.',
    columns: [
      { header: 'Bill date', key: 'date' },
      { header: 'Due', key: 'due' },
      { header: 'Supplier', key: 'supplier' },
      { header: 'Category', key: 'category' },
      { header: 'Reference', key: 'reference' },
      { header: 'Amount', key: 'amount', money: true },
      { header: 'Paid to date', key: 'paid', money: true },
      { header: 'Still owed', key: 'owed', money: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT l.business_date::text AS date, l.due_date::text AS due, y.name AS supplier,
                 c.name AS category, l.reference, l.amount_cents AS amount, k.paid,
                 l.amount_cents - k.paid AS owed, l.notes, ${RECORDED_BY} AS by
            FROM supplier_bills l
            JOIN payees y ON y.id = l.payee_id
            JOIN expense_categories c ON c.id = l.category_id
            LEFT JOIN app_users u ON u.id = l.created_by
            CROSS JOIN LATERAL (
              SELECT coalesce(sum(e.amount_cents), 0)::bigint AS paid FROM expenses e
               WHERE e.bill_id = l.id AND e.voided_at IS NULL) k
           WHERE l.shop_id = $1 AND l.voided_at IS NULL AND l.business_date BETWEEN $2 AND $3
           ORDER BY l.business_date, l.id`,
  },
  loans: {
    title: 'Cash loans',
    note: 'One row per loan given, dated the day the money went out. Repaid is to date, not to the end of the range.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Borrower', key: 'borrower' },
      { header: 'Principal', key: 'principal', money: true },
      { header: 'Interest agreed', key: 'interest', money: true },
      { header: 'To repay', key: 'total', money: true },
      { header: 'Due', key: 'due' },
      { header: 'Repaid to date', key: 'repaid', money: true },
      { header: 'Written off', key: 'writtenOff' },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT l.business_date::text AS date, y.name AS borrower,
                 l.principal_cents AS principal, l.interest_cents AS interest,
                 l.total_cents AS total, l.due_date::text AS due,
                 (SELECT coalesce(sum(r.amount_cents), 0)::bigint FROM loan_repayments r
                   WHERE r.cash_loan_id = l.id AND r.voided_at IS NULL) AS repaid,
                 CASE WHEN l.written_off_at IS NULL THEN 'no' ELSE 'yes' END AS "writtenOff",
                 l.notes, ${RECORDED_BY} AS by
            FROM cash_loans l
            JOIN buyers y ON y.id = l.buyer_id
            LEFT JOIN app_users u ON u.id = l.created_by
           WHERE l.shop_id = $1 AND l.voided_at IS NULL AND l.business_date BETWEEN $2 AND $3
           ORDER BY l.business_date, l.id`,
  },
  'loan-repayments': {
    title: 'Loan repayments',
    note: 'One row per repayment, dated the day the money came back. A repayment returns the principal first; only the interest part is revenue.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Borrower', key: 'borrower' },
      { header: 'Loan date', key: 'loanDate' },
      { header: 'Amount', key: 'amount', money: true },
      { header: 'Of which interest', key: 'interest', money: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT r.business_date::text AS date, y.name AS borrower,
                 l.business_date::text AS "loanDate", r.amount_cents AS amount,
                 coalesce(x.amount_cents, 0) AS interest, r.notes, ${RECORDED_BY} AS by
            FROM loan_repayments r
            JOIN cash_loans l ON l.id = r.cash_loan_id
            JOIN buyers y ON y.id = l.buyer_id
            LEFT JOIN loan_interest_received x ON x.repayment_id = r.id
            LEFT JOIN app_users u ON u.id = r.created_by
           WHERE r.shop_id = $1 AND r.voided_at IS NULL AND r.business_date BETWEEN $2 AND $3
           ORDER BY r.business_date, r.id`,
  },
  stock: {
    title: 'Stock entries',
    note: 'One row per stock entry: received, counted up or down, sent to or received from another shop, or put back by a return. Amount is in the unit beside it; sales take stock too and are in the sales files.',
    columns: [
      { header: 'Date', key: 'date' },
      { header: 'Entry', key: 'kind' },
      { header: 'Product type', key: 'type' },
      { header: 'Product', key: 'product' },
      { header: 'Variant', key: 'variant' },
      { header: 'Amount', key: 'amount' },
      { header: 'Unit', key: 'unit' },
      { header: 'Reason', key: 'reason' },
      { header: 'Sent to', key: 'toShop' },
      { header: 'From shop', key: 'fromShop' },
      { header: 'Cost given', key: 'cost', money: true, cost: true },
      { header: 'Notes', key: 'notes' },
      { header: 'Recorded by', key: 'by' },
    ],
    sql: `SELECT m.business_date::text AS date,
                 CASE m.kind WHEN 'receipt' THEN 'Received' WHEN 'adjustment' THEN 'Adjusted'
                             WHEN 'transfer' THEN
                               CASE WHEN m.to_shop_id = $1 THEN 'Received from another shop'
                                    ELSE 'Sent to another shop' END
                             WHEN 'return' THEN 'Returned by a buyer'
                             ELSE m.kind END AS kind,
                 t.name AS type, ${PRODUCT} AS product, w.label AS variant,
                 m.amount::text AS amount,
                 CASE t.unit_kind WHEN 'weight' THEN 'g' WHEN 'volume' THEN 'ml' ELSE 'units' END AS unit,
                 m.reason,
                 CASE WHEN m.to_shop_id <> $1 THEN o.name END AS "toShop",
                 CASE WHEN m.to_shop_id = $1 THEN f.name END AS "fromShop",
                 m.cost_cents AS cost, m.notes, ${RECORDED_BY} AS by
            FROM stock_movements m
            JOIN products p ON p.id = m.product_id
            JOIN product_types t ON t.id = p.product_type_id
            LEFT JOIN brands b ON b.id = p.brand_id
            LEFT JOIN varieties v ON v.id = p.variety_id
            LEFT JOIN product_variants w ON w.id = m.variant_id
            LEFT JOIN shops o ON o.id = m.to_shop_id
            JOIN shops f ON f.id = m.shop_id
            LEFT JOIN app_users u ON u.id = m.created_by
           -- A move is saved under the shop that sent it, and is the
           -- receiving shop's entry too.
           WHERE (m.shop_id = $1 OR m.to_shop_id = $1) AND m.voided_at IS NULL AND m.business_date BETWEEN $2 AND $3
           ORDER BY m.business_date, m.id`,
  },
};

export interface LedgerExportContext {
  readonly business: Pick<BusinessSettings, 'name' | 'shortName' | 'currency'>;
  readonly shopName: string;
  readonly generatedAt: Date;
  readonly generatedBy: string;
  /** Whether the reader may see what products cost. */
  readonly seesCost: boolean;
}

export interface LedgerExport {
  readonly csv: string;
  readonly rows: number;
}

/** One kind of entry in a shop over a range, as a CSV file. */
export async function buildLedgerCsv(
  kind: LedgerKind,
  shopId: number,
  from: string,
  to: string,
  context: LedgerExportContext,
): Promise<LedgerExport> {
  const listing = LISTINGS[kind];
  const columns = listing.columns.filter((column) => !column.cost || context.seesCost);
  const { rows } = await getPool().query<Record<string, Cell>>(listing.sql, [shopId, from, to]);

  const cell = (column: Column, row: Record<string, Cell>): Cell => {
    const value = row[column.key] ?? null;
    if (value === null || !column.money) return value;
    // bigint columns arrive as text; cents are whole numbers either way.
    return centsToDecimal(Number(value));
  };

  const lines = [
    toCsvRow([`# ${businessName(context.business)}: ${listing.title.toLowerCase()}`]),
    toCsvRow(['# Source', `${businessName(context.business)} dashboard (local database)`]),
    toCsvRow(['# Shop', context.shopName]),
    toCsvRow(['# Generated at', context.generatedAt.toISOString()]),
    toCsvRow(['# Generated by', context.generatedBy]),
    toCsvRow(['# Range from', from]),
    toCsvRow(['# Range to', to]),
    toCsvRow(['# Rows', listing.note]),
    toCsvRow(['# Amounts', `Decimal ${context.business.currency}. Voided entries excluded.`]),
    '',
    toCsvRow(columns.map((column) => column.header)),
    ...rows.map((row) => toCsvRow(columns.map((column) => cell(column, row)))),
  ];

  // CRLF: the line ending Excel expects on every platform.
  return { csv: lines.join('\r\n') + '\r\n', rows: rows.length };
}
