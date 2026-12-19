import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { BY_WEIGHT, type UnitKind, type MeasureUnit } from '@/lib/products';
import { todayIn } from '@/lib/reporting/today';
import { readBusinessSettings } from '@/lib/settings/business';
import { buyerNameFor } from './buyers';
import {
  ConcurrentEditError,
  CorrectionRefusedError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  translateDatabaseError,
} from './errors';
import { insertBulkSaleLine, insertDeferredSaleLine, voidReason } from './mutations';
import { productForSale, saleLine } from './product-cost';
import {
  invoiceInput,
  type InvoiceInput,
  type InvoiceLineFields,
  type InvoicePaymentInput,
  type SaleGoods,
} from './schemas';

/**
 * Invoices (migrations 0008, 0013, 0016 and 0017): one sale of several lines, under one
 * number from the business's one series.
 *
 * A cash invoice's lines are product sales; a credit invoice's are credit
 * sales to its buyer. The lines are written exactly as single sales are, so
 * stock, cost, reports and corrections need nothing new; the invoice adds the
 * header they share. The database gives the number and checks, at commit,
 * that the invoice and its lines agree (SC042).
 *
 * An invoice may first be a draft: no number, no lines and no stock taken,
 * only the lines as typed, which can be changed until it is issued. Issuing
 * checks them exactly as a new invoice is checked and writes them as sales.
 */

export type InvoiceKind = 'cash' | 'credit';

/**
 * Where an invoice stands, worked out from what it records: a draft; void;
 * paid (a cash invoice always is); written off; overdue (owed past its due
 * date); part paid; sent; or issued and not yet sent.
 */
export type InvoiceStatus =
  'draft' | 'void' | 'paid' | 'written_off' | 'overdue' | 'part_paid' | 'sent' | 'unsent';

export const INVOICE_STATUSES: readonly InvoiceStatus[] = [
  'draft',
  'unsent',
  'sent',
  'part_paid',
  'overdue',
  'paid',
  'written_off',
  'void',
];

/** How long what is owed on an invoice has been past due. */
export type AgeBucket = 'current' | '1-30' | '31-60' | '61-90' | '90+';
export const AGE_BUCKETS: readonly AgeBucket[] = ['current', '1-30', '31-60', '61-90', '90+'];

export interface InvoiceSummary {
  readonly id: number;
  /** Null while it is a draft. */
  readonly number: string | null;
  readonly kind: InvoiceKind;
  readonly draft: boolean;
  readonly businessDate: string;
  readonly buyerId: number | null;
  readonly buyerName: string | null;
  readonly dueDate: string | null;
  readonly paymentTermsDays: number | null;
  readonly customerReference: string | null;
  readonly sentOn: string | null;
  readonly lineCount: number;
  /**
   * An issued invoice's total with its tax; a draft's is worked out when it
   * is issued, so 0 here.
   */
  readonly totalCents: number;
  /** The lines before tax, and the tax on them (migration 0016). */
  readonly subtotalCents: number;
  /** The part of the subtotal on lines that are taxed: what the tax is worked out on. */
  readonly taxedCents: number;
  readonly taxCents: number;
  /** The sales tax chosen; on an issued invoice, its name and percent as issued. */
  readonly taxRateId: number | null;
  readonly taxName: string | null;
  readonly taxPercent: number | null;
  /** Credit only: what has been paid against its lines. A cash invoice is paid in full. */
  readonly paidCents: number;
  readonly outstandingCents: number;
  /** Credit only: lines written off. */
  readonly writtenOffCents: number;
  /** Credit only: returns taken off what the buyer owes (migration 0029). */
  readonly returnedCents: number;
  readonly voided: boolean;
  readonly status: InvoiceStatus;
  /** Days past its due date (or its date, with none agreed) while money is owed; else null. */
  readonly daysOverdue: number | null;
}

/** The seller as an issued invoice prints it: the business's details when it was issued. */
export interface InvoiceSeller {
  readonly name?: string;
  readonly legalName?: string;
  readonly address?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly taxNumber?: string;
  readonly paymentInstructions?: string;
  readonly footer?: string;
}

/** The buyer as an issued invoice prints it, under "Bill to". */
export interface InvoiceBillTo {
  readonly name?: string;
  readonly contactName?: string;
  readonly address?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly taxNumber?: string;
  /** Set when the buyer is exempt from sales tax (migration 0016). */
  readonly taxExemptNumber?: string;
}

export interface InvoiceLine {
  readonly id: number;
  /**
   * A charge that is not stock (migration 0017): its label. The goods fields
   * are then blank, the size amount 1 and the unit kind "count".
   */
  readonly chargeLabel?: string | null;
  readonly brandName: string;
  readonly varietyName: string;
  readonly typeName: string;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  readonly sizeLabel: string;
  /** The variant sold (migration 0009), as it was labelled then. */
  readonly variantLabel?: string | null;
  readonly sizeAmount: number;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly priceUnit: MeasureUnit | null;
  readonly pricePerUnitCents: number | null;
  /** Taken off the line (migration 0027); 0 for none, with its percent if one was given. */
  readonly discountCents?: number;
  readonly discountPercent?: number | null;
  /** Before tax, after any discount. */
  readonly lineTotalCents: number;
  /** The line's sales tax: 0 when it is not taxed. */
  readonly taxCents: number;
  readonly taxPercent: number;
  readonly paidCents: number;
  readonly writtenOff: boolean;
}

export interface InvoicePayment {
  readonly id: number;
  readonly businessDate: string;
  readonly amountCents: number;
  readonly notes: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  readonly version: number;
  readonly notes: string | null;
  readonly voidReason: string | null;
  readonly issuedAt: string | null;
  readonly lines: readonly InvoiceLine[];
  /** A draft's lines as typed, to edit; empty once issued. */
  readonly draftLines: readonly InvoiceLineFields[];
  /** Money received against it, each receipt once however many lines it paid. */
  readonly payments: readonly InvoicePayment[];
  /** Null on a draft, which is printed with the details as they stand. */
  readonly seller: InvoiceSeller | null;
  readonly billTo: InvoiceBillTo | null;
}

/** One live line of either kind, with what was paid against it. */
const LINES = `
  SELECT 'cash' AS kind, w.invoice_id, w.id, w.product_id, w.brand_id, w.variety_id,
         w.charge_label, w.size_label, w.size_amount, w.quantity, w.unit_price_cents, w.price_unit,
         w.price_per_unit_cents, w.variant_label, w.line_total_cents AS total_cents,
         w.tax_cents, w.tax_percent, w.voided_at, w.discount_cents, w.discount_percent,
         NULL::timestamptz AS written_off_at, 0::bigint AS paid, 0::bigint AS credited
    FROM bulk_sales w WHERE w.invoice_id IS NOT NULL
  UNION ALL
  SELECT 'credit', s.invoice_id, s.id, s.product_id, s.brand_id, s.variety_id,
         s.charge_label, s.size_label, s.size_amount, s.quantity, s.unit_price_cents, s.price_unit,
         s.price_per_unit_cents, s.variant_label, s.total_cents, s.tax_cents, s.tax_percent,
         s.voided_at, s.discount_cents, s.discount_percent, s.written_off_at,
         coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                    WHERE p.deferred_sale_id = s.id AND p.voided_at IS NULL), 0)::bigint,
         -- Returns taken off what the buyer owes (migration 0029).
         (SELECT r.cents + r.tax_cents FROM credit_returned(s.id) r)::bigint
    FROM deferred_sales s WHERE s.invoice_id IS NOT NULL`;

const SUMMARY = `
  SELECT i.id::int, i.number, i.kind, i.status = 'draft' AS draft,
         i.business_date::text AS "businessDate",
         i.buyer_id::int AS "buyerId", b.name AS "buyerName", i.due_date::text AS "dueDate",
         i.payment_terms_days AS "paymentTermsDays", i.customer_reference AS "customerReference",
         i.sent_on::text AS "sentOn",
         CASE WHEN i.status = 'draft' THEN coalesce(jsonb_array_length(i.draft_lines), 0)
              ELSE count(l.id) FILTER (WHERE l.voided_at IS NULL) END::int AS "lineCount",
         coalesce(sum(l.total_cents + l.tax_cents) FILTER (WHERE l.voided_at IS NULL), 0)
           ::bigint::float8 AS "totalCents",
         coalesce(sum(l.total_cents) FILTER (WHERE l.voided_at IS NULL), 0)::bigint::float8
           AS "subtotalCents",
         coalesce(sum(l.total_cents) FILTER (WHERE l.voided_at IS NULL AND l.tax_percent > 0), 0)
           ::bigint::float8 AS "taxedCents",
         coalesce(sum(l.tax_cents) FILTER (WHERE l.voided_at IS NULL), 0)::bigint::float8
           AS "taxCents",
         i.tax_rate_id::int AS "taxRateId", i.tax_name AS "taxName",
         i.tax_percent::float8 AS "taxPercent",
         coalesce(sum(CASE WHEN i.kind = 'cash' THEN l.total_cents + l.tax_cents ELSE l.paid END)
                  FILTER (WHERE l.voided_at IS NULL), 0)::bigint::float8 AS "paidCents",
         coalesce(sum(l.total_cents + l.tax_cents - l.paid - l.credited)
                  FILTER (WHERE l.voided_at IS NULL AND l.written_off_at IS NOT NULL),
                  0)::bigint::float8 AS "writtenOffCents",
         coalesce(sum(l.credited) FILTER (WHERE l.voided_at IS NULL), 0)::bigint::float8
           AS "returnedCents",
         i.voided_at IS NOT NULL AS voided
    FROM invoices i
    LEFT JOIN buyers b ON b.id = i.buyer_id
    LEFT JOIN (${LINES}) l ON l.invoice_id = i.id`;

type SummaryRow = Omit<InvoiceSummary, 'outstandingCents' | 'status' | 'daysOverdue'>;

/** Whole days from one YYYY-MM-DD to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Where an invoice stands on `today`, from what it records. */
export function invoiceStatus(
  row: Pick<
    InvoiceSummary,
    | 'draft'
    | 'voided'
    | 'kind'
    | 'paidCents'
    | 'outstandingCents'
    | 'writtenOffCents'
    | 'dueDate'
    | 'sentOn'
  >,
  today: string,
): InvoiceStatus {
  if (row.voided) return 'void';
  if (row.draft) return 'draft';
  if (row.kind === 'cash') return 'paid';
  if (row.outstandingCents <= 0) return row.writtenOffCents > 0 ? 'written_off' : 'paid';
  if (row.dueDate !== null && row.dueDate < today) return 'overdue';
  if (row.paidCents > 0) return 'part_paid';
  return row.sentOn !== null ? 'sent' : 'unsent';
}

/** Which age an amount owed falls in, from its days past due. */
export function ageBucket(daysOverdue: number): AgeBucket {
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return '1-30';
  if (daysOverdue <= 60) return '31-60';
  if (daysOverdue <= 90) return '61-90';
  return '90+';
}

function summarised<T extends SummaryRow>(row: T, today: string): T & InvoiceSummaryExtras {
  const owed =
    row.kind === 'credit' && !row.voided && !row.draft
      ? Math.max(0, row.totalCents - row.paidCents - row.returnedCents - row.writtenOffCents)
      : 0;
  const withOwed = { ...row, outstandingCents: owed };
  return {
    ...withOwed,
    status: invoiceStatus(withOwed, today),
    daysOverdue: owed > 0 ? daysBetween(row.dueDate ?? row.businessDate, today) : null,
  };
}

type InvoiceSummaryExtras = Pick<InvoiceSummary, 'outstandingCents' | 'status' | 'daysOverdue'>;

/**
 * The number the next invoice will take, as things stand, worked out as the
 * database does (issue_invoice_row): the first number, or one past the
 * highest issued if that is higher. Shown in Settings; issuing decides.
 */
export async function nextInvoiceNumber(): Promise<string> {
  const { rows } = await getPool().query<{ number: string }>(
    `SELECT coalesce((SELECT invoice_prefix FROM business_settings WHERE id = 1), 'INV-')
            || greatest(coalesce((SELECT invoice_start FROM business_settings WHERE id = 1), 1001),
                        coalesce((SELECT max(sequence) FROM invoices), 0) + 1) AS number`,
  );
  return rows[0]!.number;
}

/** Today in the business's timezone, for a caller that did not say. */
async function todayOr(today: string | undefined): Promise<string> {
  if (today) return today;
  const { timezone, dayEndsHour } = await readBusinessSettings();
  return todayIn(timezone, new Date(), dayEndsHour);
}

export interface InvoiceFilter {
  /** The day to judge overdue by; today in the business's timezone if not given. */
  readonly today?: string;
  readonly status?: InvoiceStatus | null;
  readonly buyerId?: number | null;
  readonly limit?: number;
}

/**
 * A shop's invoices, drafts first and then newest first, as they stand on
 * `today`; narrowed to one status or one buyer when asked.
 */
export async function listInvoices(
  shopId: number,
  { today: asOf, status = null, buyerId = null, limit = 200 }: InvoiceFilter = {},
): Promise<InvoiceSummary[]> {
  const today = await todayOr(asOf);
  const { rows } = await getPool().query<SummaryRow>(
    `${SUMMARY}
      WHERE i.shop_id = $1 AND ($2::bigint IS NULL OR i.buyer_id = $2)
      GROUP BY i.id, b.name
      ORDER BY (i.status = 'draft') DESC, i.sequence DESC NULLS LAST, i.id DESC`,
    [shopId, buyerId],
  );
  const all = rows.map((row) => summarised(row, today));
  return (status ? all.filter((invoice) => invoice.status === status) : all).slice(0, limit);
}

/** What a shop is owed on its invoices, by how long it has been past due. */
export function ageing(invoices: readonly InvoiceSummary[]): Record<AgeBucket, number> {
  const totals = Object.fromEntries(AGE_BUCKETS.map((bucket) => [bucket, 0])) as Record<
    AgeBucket,
    number
  >;
  for (const invoice of invoices) {
    if (invoice.outstandingCents > 0 && invoice.daysOverdue !== null) {
      totals[ageBucket(invoice.daysOverdue)] += invoice.outstandingCents;
    }
  }
  return totals;
}

/** One invoice of the shop, with its lines and payments; null if not this shop's. */
export async function getInvoice(
  shopId: number,
  id: number,
  asOf?: string,
): Promise<InvoiceDetail | null> {
  const today = await todayOr(asOf);
  const pool = getPool();
  const { rows } = await pool.query<
    SummaryRow & {
      version: number;
      notes: string | null;
      voidReason: string | null;
      issuedAt: string | null;
      draftLines: InvoiceLineFields[] | null;
      seller: InvoiceSeller | null;
      billTo: InvoiceBillTo | null;
    }
  >(
    `${SUMMARY.replace(
      'i.voided_at IS NOT NULL AS voided',
      `i.voided_at IS NOT NULL AS voided, i.version, i.notes, i.void_reason AS "voidReason",
       i.issued_at::text AS "issuedAt", i.draft_lines AS "draftLines", i.seller,
       i.bill_to AS "billTo"`,
    )}
      WHERE i.shop_id = $1 AND i.id = $2
      GROUP BY i.id, b.name`,
    [shopId, id],
  );
  const head = rows[0];
  if (!head) return null;

  const [lines, payments] = await Promise.all([
    pool.query<InvoiceLine>(
      `SELECT l.id::int, l.charge_label AS "chargeLabel",
              coalesce(br.name, '') AS "brandName", coalesce(v.canonical_name, '') AS "varietyName",
              coalesce(t.name, '') AS "typeName", coalesce(t.unit_kind, 'count') AS "unitKind",
              t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
              coalesce(l.size_label, '') AS "sizeLabel", l.variant_label AS "variantLabel",
              coalesce(l.size_amount, 1)::float8 AS "sizeAmount", l.quantity,
              l.unit_price_cents::float8 AS "unitPriceCents", l.price_unit AS "priceUnit",
              l.price_per_unit_cents::float8 AS "pricePerUnitCents",
              l.discount_cents::float8 AS "discountCents",
              l.discount_percent::float8 AS "discountPercent",
              l.total_cents::float8 AS "lineTotalCents", l.tax_cents::float8 AS "taxCents",
              l.tax_percent::float8 AS "taxPercent", l.paid::float8 AS "paidCents",
              l.written_off_at IS NOT NULL AS "writtenOff"
         FROM (${LINES}) l
         -- A charge (migration 0017) has no product: the left joins keep it.
         LEFT JOIN brands br ON br.id = l.brand_id
         LEFT JOIN varieties v ON v.id = l.variety_id
         LEFT JOIN products p ON p.id = l.product_id
         LEFT JOIN product_types t ON t.id = p.product_type_id
        WHERE l.invoice_id = $1 AND l.voided_at IS NULL
        ORDER BY l.id`,
      [id],
    ),
    // A payment of several lines is several rows written together under one
    // note and date; shown as the one receipt it was.
    pool.query<InvoicePayment>(
      `SELECT min(p.id)::int AS id, p.business_date::text AS "businessDate",
              sum(p.amount_cents)::float8 AS "amountCents", p.notes
         FROM deferred_payments p
         JOIN deferred_sales s ON s.id = p.deferred_sale_id
        WHERE s.invoice_id = $1 AND p.voided_at IS NULL
        GROUP BY p.business_date, p.notes, p.created_at
        ORDER BY min(p.id)`,
      [id],
    ),
  ]);
  return {
    ...summarised(head, today),
    draftLines: head.draftLines ?? [],
    lines: lines.rows,
    payments: payments.rows,
  };
}

/** The lines as typed, kept by a draft: from the input, or from its lines if none were given. */
function draftLinesOf(input: InvoiceInput): InvoiceLineFields[] {
  if (input.draftLines) return [...input.draftLines];
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return input.lines.map((line) => ({
    ...(line.charge ? { charge: line.charge } : {}),
    productId: line.productId === null ? '' : String(line.productId),
    variantId: text(line.variantId),
    sizeId: line.sizeId === null ? BY_WEIGHT : String(line.sizeId),
    quantity: line.sizeId === null ? null : String(line.quantity),
    unitPriceCents: line.unitPriceCents === null ? null : (line.unitPriceCents / 100).toFixed(2),
    weight: line.weight ?? null,
    pricePerUnitCents:
      line.pricePerUnitCents === null || line.pricePerUnitCents === undefined
        ? null
        : (line.pricePerUnitCents / 100).toFixed(2),
    ...(line.taxable === false ? { taxable: 'false' } : {}),
  }));
}

/**
 * Writes one charge (migration 0017) as a line of its invoice: a product sale
 * on a cash invoice, a credit sale on a credit one, with a label in place of
 * a product. It takes no stock and has no cost.
 */
async function insertChargeLine(
  client: PoolClient,
  c: {
    readonly kind: InvoiceKind;
    readonly shopId: number;
    readonly businessDate: string;
    readonly invoiceId: number;
    readonly label: string;
    readonly quantity: number;
    readonly unitPriceCents: number;
    readonly taxPercent: string;
    readonly actorId: string;
    readonly buyerId: number | null;
    readonly buyerSourceText: string | null;
    readonly dueDate: string | null;
  },
): Promise<void> {
  if (c.kind === 'cash') {
    await client.query(
      `INSERT INTO bulk_sales
         (shop_id, business_date, charge_label, quantity, unit_price_cents, invoice_id,
          tax_percent, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $8)`,
      [
        c.shopId,
        c.businessDate,
        c.label,
        c.quantity,
        c.unitPriceCents,
        c.invoiceId,
        c.taxPercent,
        c.actorId,
      ],
    );
    return;
  }
  await client.query(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, buyer_source_text, charge_label, quantity,
        unit_price_cents, due_date, invoice_id, tax_percent, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, $11, $11)`,
    [
      c.shopId,
      c.businessDate,
      c.buyerId,
      c.buyerSourceText,
      c.label,
      c.quantity,
      c.unitPriceCents,
      c.dueDate,
      c.invoiceId,
      c.taxPercent,
      c.actorId,
    ],
  );
}

/** Writes an issued invoice's lines as sales: they take stock and are costed as any sale. */
async function writeLines(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  invoiceId: number,
  input: InvoiceInput,
  buyerSourceText: string | null,
  taxPercent: string | null,
): Promise<void> {
  for (const goods of input.lines) {
    // The invoice's percent on a taxable line; none on the rest (SC047).
    const linePercent = taxPercent !== null && goods.taxable !== false ? taxPercent : '0';
    if (goods.charge) {
      await insertChargeLine(client, {
        kind: input.kind,
        shopId,
        businessDate: input.businessDate,
        invoiceId,
        label: goods.charge,
        quantity: goods.quantity,
        unitPriceCents: goods.unitPriceCents,
        taxPercent: linePercent,
        actorId: principal.id,
        buyerId: input.buyerId,
        buyerSourceText,
        dueDate: input.dueDate,
      });
      continue;
    }
    // Past the charges, every line is goods: a product and how it was sold.
    const sold = goods as SaleGoods & { readonly productId: number };
    const product = await productForSale(client, sold.productId);
    const line = await saleLine(client, product, sold);
    const common = {
      shopId,
      businessDate: input.businessDate,
      product,
      line,
      actorId: principal.id,
      idempotencyKey: null,
      invoiceId,
      taxPercent: linePercent,
    };
    if (input.kind === 'cash') {
      await insertBulkSaleLine(client, common);
    } else {
      await insertDeferredSaleLine(client, {
        ...common,
        buyerId: input.buyerId!,
        buyerSourceText: buyerSourceText!,
        dueDate: input.dueDate,
        notes: null,
      });
    }
  }
}

/**
 * Records an invoice, in one transaction: issued, with its number and its
 * lines written as sales; or as a draft, which keeps its lines as typed and
 * takes no number and no stock. A resubmitted form (the same key) returns the
 * invoice the first one recorded.
 */
export async function addInvoice(
  principal: Principal,
  shopId: number,
  input: InvoiceInput,
  { draft = false }: { draft?: boolean } = {},
): Promise<{ id: number; number: string | null }> {
  return withActor(principal, async (client) => {
    try {
      const buyerSourceText =
        input.buyerId === null ? null : await buyerNameFor(client, shopId, input.buyerId);
      const { rows } = await client.query<{
        id: number;
        number: string | null;
        taxPercent: string | null;
      }>(
        `INSERT INTO invoices
           (shop_id, business_date, kind, buyer_id, buyer_source_text, due_date, notes,
            payment_terms_days, customer_reference, status, draft_lines,
            created_by, updated_by, idempotency_key, tax_rate_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $12, $13, $14)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int, number, tax_percent::text AS "taxPercent"`,
        [
          shopId,
          input.businessDate,
          input.kind,
          input.buyerId,
          buyerSourceText,
          input.dueDate,
          input.notes,
          input.paymentTermsDays ?? null,
          input.customerReference ?? null,
          draft ? 'draft' : 'issued',
          draft ? JSON.stringify(draftLinesOf(input)) : null,
          principal.id,
          input.idempotencyKey,
          input.taxRateId ?? null,
        ],
      );
      const invoice = rows[0];
      if (!invoice) {
        const existing = await client.query<{ id: number; number: string | null }>(
          'SELECT id::int, number FROM invoices WHERE idempotency_key = $1 AND shop_id = $2',
          [input.idempotencyKey, shopId],
        );
        if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('invoice');
        return existing.rows[0];
      }
      if (!draft) {
        await writeLines(
          client,
          principal,
          shopId,
          invoice.id,
          input,
          buyerSourceText,
          invoice.taxPercent,
        );
      }
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      return { id: invoice.id, number: invoice.number };
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Locks a draft of the shop at the version it was opened at, or says why not. */
async function lockDraft(
  client: PoolClient,
  shopId: number,
  id: number,
  version: number,
): Promise<{ voided: boolean }> {
  const { rows } = await client.query<{ status: string; version: number; voided: boolean }>(
    `SELECT status, version, voided_at IS NOT NULL AS voided FROM invoices
      WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
    [id, shopId],
  );
  const row = rows[0];
  if (!row || row.version !== version) throw new ConcurrentEditError();
  if (row.status !== 'draft') throw new LedgerRefusalError('invoice_issued');
  if (row.voided) throw new LedgerRefusalError('voided_sale');
  return { voided: row.voided };
}

/** Changes a draft: everything it holds, as a new form would set it. */
export async function updateDraft(
  principal: Principal,
  shopId: number,
  id: number,
  version: number,
  input: Omit<InvoiceInput, 'idempotencyKey'>,
): Promise<void> {
  return withActor(principal, async (client) => {
    try {
      await lockDraft(client, shopId, id, version);
      const buyerSourceText =
        input.buyerId === null ? null : await buyerNameFor(client, shopId, input.buyerId);
      await client.query(
        `UPDATE invoices
            SET business_date = $3, kind = $4, buyer_id = $5, buyer_source_text = $6,
                due_date = $7, notes = $8, payment_terms_days = $9, customer_reference = $10,
                draft_lines = $11::jsonb, updated_by = $12, tax_rate_id = $13
          WHERE id = $1 AND version = $2`,
        [
          id,
          version,
          input.businessDate,
          input.kind,
          input.buyerId,
          buyerSourceText,
          input.dueDate,
          input.notes,
          input.paymentTermsDays ?? null,
          input.customerReference ?? null,
          JSON.stringify(draftLinesOf({ ...input, idempotencyKey: '' })),
          principal.id,
          input.taxRateId ?? null,
        ],
      );
    } catch (error) {
      if (error instanceof ConcurrentEditError || error instanceof LedgerRefusalError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Why a draft could not be issued: its lines or terms no longer pass, field by field. */
export class DraftNotReadyError extends Error {
  readonly fieldErrors: Record<string, string>;

  constructor(fieldErrors: Record<string, string>) {
    super(
      'This draft needs changes before it can be issued. Edit it and check the highlighted fields.',
    );
    this.name = 'DraftNotReadyError';
    this.fieldErrors = fieldErrors;
  }
}

/**
 * Issues a draft on `businessDate`: its lines as typed are checked exactly as
 * a new invoice's are, it takes the next number, the database copies the
 * parties' details, and its lines are written as sales, taking stock. Terms
 * are counted from the date it is issued. Everything or nothing.
 */
export async function issueInvoice(
  principal: Principal,
  shopId: number,
  id: number,
  version: number,
  businessDate: string,
): Promise<{ id: number; number: string }> {
  return withActor(principal, async (client) => {
    try {
      await lockDraft(client, shopId, id, version);
      const { rows } = await client.query<{
        kind: InvoiceKind;
        buyerId: number | null;
        dueDate: string | null;
        paymentTermsDays: number | null;
        customerReference: string | null;
        notes: string | null;
        draftLines: InvoiceLineFields[] | null;
        taxRateId: number | null;
      }>(
        `SELECT kind, buyer_id::int AS "buyerId", due_date::text AS "dueDate",
                tax_rate_id::int AS "taxRateId",
                payment_terms_days AS "paymentTermsDays",
                customer_reference AS "customerReference", notes, draft_lines AS "draftLines"
           FROM invoices WHERE id = $1`,
        [id],
      );
      const draft = rows[0]!;
      const parsed = invoiceInput.safeParse({
        businessDate,
        kind: draft.kind,
        buyerId: draft.buyerId,
        dueDate: draft.paymentTermsDays === null ? draft.dueDate : null,
        paymentTermsDays: draft.paymentTermsDays,
        customerReference: draft.customerReference,
        notes: draft.notes,
        taxRateId: draft.taxRateId,
        lines: draft.draftLines ?? [],
        idempotencyKey: '00000000-0000-4000-8000-000000000000',
      });
      if (!parsed.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          fieldErrors[issue.path.join('.') || 'form'] ??= issue.message;
        }
        throw new DraftNotReadyError(fieldErrors);
      }
      const input = parsed.data;
      const buyerSourceText =
        input.buyerId === null ? null : await buyerNameFor(client, shopId, input.buyerId);
      const issued = await client.query<{ number: string; taxPercent: string | null }>(
        `UPDATE invoices
            SET status = 'issued', business_date = $2, due_date = $3,
                buyer_source_text = $4, updated_by = $5
          WHERE id = $1
          RETURNING number, tax_percent::text AS "taxPercent"`,
        [id, input.businessDate, input.dueDate, buyerSourceText, principal.id],
      );
      await writeLines(
        client,
        principal,
        shopId,
        id,
        input,
        buyerSourceText,
        issued.rows[0]!.taxPercent,
      );
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      return { id, number: issued.rows[0]!.number };
    } catch (error) {
      if (
        error instanceof ConcurrentEditError ||
        error instanceof LedgerRefusalError ||
        error instanceof DraftNotReadyError
      ) {
        throw error;
      }
      translateDatabaseError(error, businessDate);
    }
  });
}

/**
 * Records the day an issued invoice went to its buyer. It can be set again,
 * to correct the day; not before the invoice's own date (the database
 * checks), and not on a draft, which has not gone anywhere.
 */
export async function markInvoiceSent(
  principal: Principal,
  shopId: number,
  id: number,
  version: number,
  sentOn: string,
): Promise<void> {
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ status: string; version: number }>(
        'SELECT status, version FROM invoices WHERE id = $1 AND shop_id = $2 FOR UPDATE',
        [id, shopId],
      );
      const row = rows[0];
      if (!row || row.version !== version) throw new ConcurrentEditError();
      if (row.status !== 'issued') throw new CorrectionRefusedError(NOT_ISSUED);
      await client.query(
        'UPDATE invoices SET sent_on = $3, updated_by = $4 WHERE id = $1 AND version = $2',
        [id, version, sentOn, principal.id],
      );
    } catch (error) {
      if (error instanceof ConcurrentEditError || error instanceof CorrectionRefusedError) {
        throw error;
      }
      if ((error as { constraint?: string }).constraint === 'invoices_sent_not_before_sale') {
        throw new CorrectionRefusedError(SENT_BEFORE_DATE);
      }
      translateDatabaseError(error, sentOn);
    }
  });
}

const NOT_ISSUED = 'Issue the invoice first: a draft has not gone anywhere yet.';
const SENT_BEFORE_DATE = 'An invoice cannot be sent before its own date. Check the date sent.';

/** The credit lines of an invoice still owed, oldest first, locked for the payment. */
async function openLines(
  client: PoolClient,
  shopId: number,
  invoiceId: number,
): Promise<{ id: number; owed: number }[]> {
  const head = await client.query<{ kind: InvoiceKind; voided: boolean }>(
    `SELECT kind, voided_at IS NOT NULL AS voided FROM invoices
      WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
    [invoiceId, shopId],
  );
  const invoice = head.rows[0];
  if (!invoice) throw new ConcurrentEditError();
  if (invoice.voided) throw new LedgerRefusalError('voided_sale');
  if (invoice.kind !== 'credit') throw new LedgerRefusalError('overpayment');
  const { rows } = await client.query<{ id: number; owed: number }>(
    `SELECT s.id::int,
            (s.total_cents + s.tax_cents
             - (SELECT r.cents + r.tax_cents FROM credit_returned(s.id) r)
             - coalesce((SELECT sum(p.amount_cents) FROM deferred_payments p
                                        WHERE p.deferred_sale_id = s.id
                                          AND p.voided_at IS NULL), 0))::float8 AS owed
       FROM deferred_sales s
      WHERE s.invoice_id = $1 AND s.voided_at IS NULL AND s.written_off_at IS NULL
      ORDER BY s.id
      FOR UPDATE OF s`,
    [invoiceId],
  );
  return rows.filter((row) => row.owed > 0);
}

/**
 * Money received against a credit invoice. It pays the invoice's lines oldest
 * first, each up to what it still owes, as one payment per line written
 * together; more than the invoice still owes is refused, as a payment past a
 * sale's balance is (SC002). A resubmitted form (the same key) records
 * nothing more.
 */
export async function payInvoice(
  principal: Principal,
  shopId: number,
  input: InvoicePaymentInput,
): Promise<void> {
  return withActor(principal, async (client) => {
    try {
      // One submission of a form at a time. Sent twice at the same moment,
      // both used to find nothing recorded yet, and the second then failed on
      // the key's unique index: no double payment, but an error page for a
      // payment that had gone in. Held to the end of the transaction, so the
      // second waits and then finds the first.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `statcat:invoice-payment:${input.idempotencyKey}`,
      ]);
      const seen = await client.query(
        'SELECT 1 FROM deferred_payments WHERE idempotency_key = $1',
        [input.idempotencyKey],
      );
      if (seen.rows.length > 0) return;

      const lines = await openLines(client, shopId, input.invoiceId);
      const owed = lines.reduce((sum, line) => sum + line.owed, 0);
      if (input.amountCents > owed) throw new LedgerRefusalError('overpayment');

      let left = input.amountCents;
      let first = true;
      for (const line of lines) {
        if (left <= 0) break;
        const part = Math.min(left, line.owed);
        await client.query(
          `INSERT INTO deferred_payments
             (shop_id, deferred_sale_id, business_date, amount_cents, notes,
              created_by, updated_by, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
          [
            shopId,
            line.id,
            input.businessDate,
            part,
            input.notes,
            principal.id,
            // The form's key goes on the first part, which is enough to know
            // the payment was recorded: the parts commit together or not at all.
            first ? input.idempotencyKey : null,
          ],
        );
        first = false;
        left -= part;
      }
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Voids an invoice and every live line of it, with one reason, as one
 * correction. A credit line with payments against it cannot be voided
 * (SC004): void those payments first, or write the debt off instead.
 */
export async function voidInvoice(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
): Promise<void> {
  const why = voidReason(principal, reason);
  let businessDate = '';
  return withActor(
    principal,
    async (client) => {
      try {
        const head = await client.query<{ businessDate: string; kind: InvoiceKind }>(
          `SELECT business_date::text AS "businessDate", kind FROM invoices
            WHERE id = $1 AND shop_id = $2`,
          [id, shopId],
        );
        if (!head.rows[0]) throw new ConcurrentEditError();
        businessDate = head.rows[0].businessDate;
        const table = head.rows[0].kind === 'cash' ? 'bulk_sales' : 'deferred_sales';
        const { rowCount } = await client.query(
          `UPDATE invoices
              SET voided_at = now(), voided_by = $3, void_reason = $4, updated_by = $3
            WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $5`,
          [id, expectedVersion, principal.id, why, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
        await client.query(
          `UPDATE ${table}
              SET voided_at = now(), voided_by = $2, void_reason = $3, updated_by = $2
            WHERE invoice_id = $1 AND voided_at IS NULL`,
          [id, principal.id, why],
        );
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      } catch (error) {
        if (error instanceof ConcurrentEditError || error instanceof CorrectionRefusedError) {
          throw error;
        }
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * The parties as an invoice issued now would print them: the business's
 * details, and the buyer's. For a draft's PDF, and for an invoice issued
 * before details were kept. Worked out by the same functions the database
 * copies them with.
 */
export async function currentParties(
  buyerId: number | null,
): Promise<{ seller: InvoiceSeller | null; billTo: InvoiceBillTo | null }> {
  const { rows } = await getPool().query<{
    seller: InvoiceSeller | null;
    billTo: InvoiceBillTo | null;
  }>(
    `SELECT invoice_seller() AS seller,
            CASE WHEN $1::bigint IS NULL THEN NULL ELSE invoice_bill_to($1) END AS "billTo"`,
    [buyerId],
  );
  return rows[0] ?? { seller: null, billTo: null };
}
