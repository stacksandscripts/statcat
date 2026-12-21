import type { PoolClient } from 'pg';
import { withActor } from '@/lib/db/tx';
import { can, require_, type Capability, type Principal } from '@/lib/auth/authorize';
import {
  ConcurrentEditError,
  EntryInAnotherShopError,
  EntryNotFoundAfterRetryError,
  translateDatabaseError,
  CorrectionRefusedError,
  LedgerRefusalError,
  PAY_IS_THE_OWNERS,
} from './errors';
import type {
  SaleGoods,
  CashLoanInput,
  CorrectCashLoanInput,
  CorrectLoanRepaymentInput,
  LoanRepaymentInput,
  CorrectDeferredPaymentInput,
  CorrectDeferredSaleInput,
  CorrectExpenseInput,
  CorrectBulkSaleInput,
  CorrectPackReceiptInput,
  CorrectStockMovementInput,
  CounterRevenueInput,
  DeferredPaymentInput,
  DeferredSaleInput,
  ExpenseInput,
  PackReceiptInput,
  BulkSaleInput,
  ChargeSaleInput,
  CorrectChargeSaleInput,
} from './schemas';
import { discountCents, type Discount } from '@/lib/discount';
import { normalizeKey } from '@/lib/normalize';
import { buyerNameFor } from './buyers';
import {
  baseAmount,
  productForSale,
  saleLine,
  sizeForSale,
  type ProductForSale,
  type SaleLine,
} from './product-cost';
import type { UnitKind, MeasureUnit } from '@/lib/products';
import type { CounterLineAmount } from './line-amounts';

// Re-exported so existing callers and tests keep one import site.

/**
 * Writes for the daily workflow.
 *
 * Every write runs through withActor, so the audit triggers record who made the
 * change and the closed-period trigger sees the actor's role. Nothing here
 * re-implements a rule the database already enforces; it translates refusals
 * into something a person can act on.
 */

/** The tables whose rows belong to a shop and are changed by id. */
type ShopTable =
  | 'daily_revenue'
  | 'expenses'
  | 'bulk_sales'
  | 'pack_receipts'
  | 'deferred_sales'
  | 'deferred_payments'
  | 'cash_loans'
  | 'loan_repayments'
  | 'stock_movements'
  | 'closed_periods';

/**
 * Changing or voiding a recorded entry: only for someone allowed to, and only
 * with a reason, which the audit trail keeps beside the before and after.
 * Returns the reason, trimmed, for the transaction to record.
 */
function correctionReason(principal: Principal, capability: Capability, reason: string): string {
  if (!can(principal, capability)) {
    throw new CorrectionRefusedError(
      capability === 'revenue:void'
        ? 'Only an administrator or the owner can void an entry.'
        : 'Only an administrator or the owner can correct an entry.',
    );
  }
  const trimmed = reason.trim();
  if (!trimmed) throw new CorrectionRefusedError('Give a reason for the change.');
  return trimmed;
}

/** The reason for a void by someone allowed to void, trimmed; refused otherwise. */
export function voidReason(principal: Principal, reason: string): string {
  return correctionReason(principal, 'revenue:void', reason);
}

/**
 * Refuses a correction or void of pay to anyone but the owner (migration
 * 0032). The person on a salary expense, and so the correction form for one,
 * is the owner's to see; filing another expense as salary means choosing who
 * it paid, which is the same thing. `newCategoryId` is the category a
 * correction moves it to; a void keeps its own. Returns whether the expense
 * will be pay, so a correction can insist on a person.
 */
async function assertMayHandlePay(
  client: PoolClient,
  principal: Principal,
  expenseId: number,
  newCategoryId: number | null,
): Promise<boolean> {
  const { rows } = await client.query<{ was: boolean; now: boolean }>(
    `SELECT oc.pays_staff AS was, coalesce(nc.pays_staff, oc.pays_staff) AS now
       FROM expenses e
       JOIN expense_categories oc ON oc.id = e.category_id
       LEFT JOIN expense_categories nc ON nc.id = $2
      WHERE e.id = $1`,
    [expenseId, newCategoryId],
  );
  const row = rows[0];
  if (!row) return false;
  if ((row.was || row.now) && !can(principal, 'pay:read')) {
    throw new CorrectionRefusedError(PAY_IS_THE_OWNERS);
  }
  return row.now;
}

/** Whether an expense is an advance, or pay an advance was taken off. */
async function touchesAdvance(client: PoolClient, expenseId: number): Promise<boolean> {
  const { rows } = await client.query<{ advance: boolean }>(
    `SELECT (pay_kind = 'advance' OR advance_settled_cents IS NOT NULL) IS TRUE AS advance
       FROM expenses WHERE id = $1`,
    [expenseId],
  );
  return rows[0]?.advance ?? false;
}

/**
 * A loan's bad debt paid nobody, so it has no payee; the database refuses
 * correcting it on its own anyway (SC013), and says why.
 */
async function isBadDebt(client: PoolClient, expenseId: number): Promise<boolean> {
  const { rows } = await client.query<{ loan: boolean }>(
    'SELECT cash_loan_id IS NOT NULL AS loan FROM expenses WHERE id = $1',
    [expenseId],
  );
  return rows[0]?.loan ?? false;
}

/**
 * Refuses a change by id to a row of another shop.
 *
 * Every change below names its row by id, and an id says nothing about the
 * shop. Each also carries the shop in its UPDATE, so the write itself cannot
 * reach another shop's row; this check is what turns that into a refusal that
 * says why, rather than an edit conflict. A row that does not exist is left to
 * the UPDATE, which reports it as it always has.
 */
async function assertInShop(
  client: PoolClient,
  table: ShopTable,
  id: number,
  shopId: number,
): Promise<void> {
  const { rows } = await client.query<{ shop_id: string }>(
    `SELECT shop_id FROM ${table} WHERE id = $1`,
    [id],
  );
  if (rows[0] && Number(rows[0].shop_id) !== shopId) throw new EntryInAnotherShopError();
}

/**
 * Re-reads a reference row after an INSERT ... DO NOTHING found a conflict.
 *
 * DO NOTHING returns no row, so losing the race to another transaction is
 * indistinguishable from failure until we look again. Throwing beats a
 * non-null assertion: if the row genuinely is not there, say so.
 */
async function reselect(
  client: PoolClient,
  table: 'varieties' | 'brands',
  key: string,
): Promise<{ id: number }> {
  const { rows } = await client.query<{ id: number }>(
    `SELECT coalesce(merged_into, id) AS id FROM ${table} WHERE normalized_key = $1`,
    [key],
  );
  const row = rows[0];
  if (!row) throw new Error(`Could not resolve ${table} row for "${key}".`);
  return row;
}

/** The product name a brand's item is sold under: a row of `varieties`. */
export async function resolveVarietyId(
  client: PoolClient,
  name: string,
): Promise<{ id: number; sourceText: string }> {
  const key = normalizeKey(name);
  const existing = await client.query<{ id: number }>(
    // A merged name resolves to the row that absorbed it (second review, M3).
    'SELECT coalesce(merged_into, id) AS id FROM varieties WHERE normalized_key = $1',
    [key],
  );
  if (existing.rows[0]) return { id: existing.rows[0].id, sourceText: name.trim() };

  // Names accumulate naturally as new product is sold, unlike expense
  // categories, which are a fixed list an administrator curates.
  const inserted = await client.query<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, $2)
     ON CONFLICT (normalized_key) DO NOTHING
     RETURNING id`,
    [name.trim(), key],
  );
  const row = inserted.rows[0] ?? (await reselect(client, 'varieties', key));
  return { id: row.id, sourceText: name.trim() };
}

/**
 * Writes a day's line amounts, inside the transaction that wrote the day.
 *
 * Upserted on (day, line): a new day inserts every line, a correction updates
 * the ones that changed and leaves the rest, so the audit trail records only
 * real changes. The day's shop and date are copied from the day itself, and
 * the database checks at commit that the amounts add up to its figure.
 */
export async function writeCounterLines(
  client: PoolClient,
  principal: Principal,
  dayId: number,
  lines: readonly CounterLineAmount[],
): Promise<void> {
  for (const line of lines) {
    await client.query(
      `INSERT INTO counter_revenue_lines
         (daily_revenue_id, line_id, shop_id, business_date, amount_cents, created_by, updated_by)
       SELECT r.id, $2, r.shop_id, r.business_date, $3, $4, $4 FROM daily_revenue r WHERE r.id = $1
       ON CONFLICT (daily_revenue_id, line_id) DO UPDATE
         SET amount_cents = EXCLUDED.amount_cents, updated_by = EXCLUDED.updated_by
         WHERE counter_revenue_lines.amount_cents IS DISTINCT FROM EXCLUDED.amount_cents`,
      [dayId, line.lineId, line.amountCents, principal.id],
    );
  }
}

/** A day counted in lines is the sum of them; anything else is a caller's mistake. */
function assertLinesAddUp(amountCents: number, lines: readonly CounterLineAmount[]): void {
  if (lines.length === 0) return;
  const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
  if (total !== amountCents) {
    throw new Error(`Counter lines add up to ${total}, not the ${amountCents} recorded.`);
  }
}

/** A day's revenue figure as its row holds it. */
export interface RevenueRow {
  readonly businessDate: string;
  readonly amountCents: number;
  readonly notes: string | null;
  readonly idempotencyKey: string;
}

/**
 * The one INSERT of a day's revenue figure, for a form and for an imported
 * file alike (lib/import/save.ts kept a copy of its own). Returns the new
 * row's id, or null when the idempotency key has already been used; the
 * caller decides what that means and translates what the database refuses.
 */
export async function writeRevenueRow(
  client: PoolClient,
  actorId: string,
  shopId: number,
  row: RevenueRow,
): Promise<number | null> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO daily_revenue
       (shop_id, business_date, amount_cents, notes, created_by, updated_by, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $5, $6)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [shopId, row.businessDate, row.amountCents, row.notes, actorId, row.idempotencyKey],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

/** An expense as its row holds it; the pay fields only from the Pay page. */
export type ExpenseRow = Pick<
  ExpenseInput,
  'businessDate' | 'amountCents' | 'categoryId' | 'notes' | 'idempotencyKey'
> & {
  readonly staffId?: number | null | undefined;
  readonly payeeId?: number | null | undefined;
} & Partial<PayDetail>;

/**
 * The one INSERT of an expense, for a form, a confirmed draft and an imported
 * file alike. Returns the new row's id, or null when the idempotency key has
 * already been used.
 */
export async function writeExpenseRow(
  client: PoolClient,
  actorId: string,
  shopId: number,
  row: ExpenseRow,
): Promise<number | null> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO expenses
       (shop_id, business_date, amount_cents, category_id, notes, created_by, updated_by,
        idempotency_key, staff_id, payee_id, pay_kind, pay_period_start, pay_period_end,
        advance_settled_cents, pay_units, pay_unit, pay_rate_cents)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      shopId,
      row.businessDate,
      row.amountCents,
      row.categoryId,
      row.notes,
      actorId,
      row.idempotencyKey,
      // Required for salary and refused otherwise, by the database
      // (migration 0032), which knows which categories pay staff.
      row.staffId ?? null,
      // Required on any other expense, and only one tagged for its
      // category (migration 0033).
      row.payeeId ?? null,
      // Only from the Pay page, and only with a staff member (0024).
      row.payKind ?? null,
      row.payPeriodStart ?? null,
      row.payPeriodEnd ?? null,
      row.advanceSettledCents ?? null,
      row.payUnits ?? null,
      row.payUnit ?? null,
      row.payRateCents ?? null,
    ],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

/**
 * Records the counter revenue for a day.
 *
 * For a shop that counts in lines, `lines` holds each line's amount and the
 * figure is their sum.
 *
 * ON CONFLICT DO NOTHING on the idempotency key makes a retried submission
 * resolve to the row the first attempt created, rather than failing or
 * duplicating. A genuine second figure for the same day hits the partial unique
 * index instead and is reported as a duplicate.
 */
export async function recordCounterRevenue(
  principal: Principal,
  shopId: number,
  input: CounterRevenueInput,
  lines: readonly CounterLineAmount[] = [],
): Promise<number> {
  assertLinesAddUp(input.amountCents, lines);
  return withActor(principal, async (client) => {
    try {
      const id = await writeRevenueRow(client, principal.id, shopId, input);
      if (id !== null) {
        await writeCounterLines(client, principal, id, lines);
        return id;
      }

      // The key was already used: return the row it produced, lines and all.
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM daily_revenue WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('revenue figure');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Corrects an existing figure, refusing if it changed since it was read. */
export async function correctCounterRevenue(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  amountCents: number,
  notes: string | null,
  businessDate: string,
  lines: readonly CounterLineAmount[],
  reason: string,
): Promise<void> {
  assertLinesAddUp(amountCents, lines);
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'daily_revenue', id, shopId);
        const { rowCount } = await client.query(
          `UPDATE daily_revenue
         SET amount_cents = $3, notes = $4, updated_by = $5
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $6`,
          [id, expectedVersion, amountCents, notes, principal.id, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
        await writeCounterLines(client, principal, id, lines);
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * Who an expense paid may be left out by a caller: the database decides which
 * is required (staff for salary, migration 0032; a payee otherwise, 0033).
 */
type StaffOptional<T extends { staffId: number | null; payeeId: number | null }> = Omit<
  T,
  'staffId' | 'payeeId'
> & {
  staffId?: number | null;
  payeeId?: number | null;
};

/** What a payment recorded from the Pay page says beyond an expense (migration 0024). */
export interface PayDetail {
  readonly payKind: 'regular' | 'bonus' | 'advance';
  readonly payPeriodStart: string | null;
  readonly payPeriodEnd: string | null;
  /** How much of the person's advances this pay settles (migration 0025). */
  readonly advanceSettledCents: number | null;
  /** Days or hours the pay was for, which, and the rate then (migration 0026). */
  readonly payUnits: number | null;
  readonly payUnit: 'day' | 'hour' | null;
  readonly payRateCents: number | null;
}

export async function addExpense(
  principal: Principal,
  shopId: number,
  input: StaffOptional<ExpenseInput> & Partial<PayDetail>,
): Promise<number> {
  return withActor(principal, (client) => insertExpense(client, principal, shopId, input));
}

/**
 * Writes one expense inside the caller's transaction (withActor), for a save
 * that must stand or fall with something else: a drafted expense and the
 * draft it closes (lib/claude/drafts.ts).
 */
export async function insertExpense(
  client: PoolClient,
  principal: Principal,
  shopId: number,
  input: StaffOptional<ExpenseInput> & Partial<PayDetail>,
): Promise<number> {
  try {
    const id = await writeExpenseRow(client, principal.id, shopId, input);
    if (id !== null) return id;
    const existing = await client.query<{ id: number }>(
      'SELECT id FROM expenses WHERE idempotency_key = $1 AND shop_id = $2',
      [input.idempotencyKey, shopId],
    );
    if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('expense');
    return existing.rows[0].id;
  } catch (error) {
    translateDatabaseError(error, input.businessDate);
  }
}

/** What a product sale or credit sale line is written with. */
interface SaleLineWrite {
  readonly shopId: number;
  readonly businessDate: string;
  readonly product: ProductForSale;
  readonly line: SaleLine;
  readonly actorId: string;
  /** Null for a line of an invoice, whose own key stands for it. */
  readonly idempotencyKey: string | null;
  readonly invoiceId: number | null;
  /** An invoice line's sales tax percent, or "0" (the default) for none (migration 0016). */
  readonly taxPercent?: string;
  /** The sales from a count that wrote it (migration 0049), if any. */
  readonly stocktakeId?: number | null;
}

/**
 * Writes one product sale line. Its brand and name are the product's, copied
 * so a later merge or rename leaves the sale readable; its size's label and
 * amount, or its weight, and one item's cost come from `saleLine`. Returns
 * nothing when an idempotency key has already been used.
 */
export async function insertBulkSaleLine(
  client: PoolClient,
  w: SaleLineWrite,
): Promise<{ id: number }[]> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO bulk_sales
       (shop_id, business_date, product_id, unit_cost_cents, brand_id, brand_source_text,
        variety_id, variety_source_text, size_id, size_label, size_amount, quantity,
        unit_price_cents, created_by, updated_by, idempotency_key, price_unit,
        price_per_unit_cents, invoice_id, variant_id, tax_percent, discount_percent, discount_cents,
        stocktake_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, $15, $16, $17, $18, $19,
             $20::numeric, $21::numeric, $22, $23)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      w.shopId,
      w.businessDate,
      w.product.id,
      w.line.unitCostCents,
      w.product.brandId,
      w.product.brandName,
      w.product.varietyId,
      w.product.varietyName,
      w.line.sizeId,
      w.line.sizeLabel,
      w.line.sizeAmount,
      w.line.quantity,
      w.line.unitPriceCents,
      w.actorId,
      w.idempotencyKey,
      w.line.priceUnit,
      w.line.pricePerUnitCents,
      w.invoiceId,
      w.line.variantId,
      w.taxPercent ?? '0',
      w.line.discountPercent,
      w.line.discountCents,
      w.stocktakeId ?? null,
    ],
  );
  return rows;
}

/** Writes one credit sale line, as `insertBulkSaleLine` does, to a buyer. */
export async function insertDeferredSaleLine(
  client: PoolClient,
  w: SaleLineWrite & {
    readonly buyerId: number;
    readonly buyerSourceText: string;
    readonly dueDate: string | null;
    readonly notes: string | null;
  },
): Promise<{ id: number }[]> {
  assertOwesSomething(w.line);
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, buyer_source_text, product_id, unit_cost_cents,
        brand_id, brand_source_text, variety_id, variety_source_text, size_id, size_label,
        size_amount, quantity, unit_price_cents, due_date, notes, created_by, updated_by,
        idempotency_key, price_unit, price_per_unit_cents, invoice_id, variant_id, tax_percent,
        discount_percent, discount_cents)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,$19,$20,$21,$22,$23,
             $24::numeric, $25::numeric, $26)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      w.shopId,
      w.businessDate,
      w.buyerId,
      w.buyerSourceText,
      w.product.id,
      w.line.unitCostCents,
      w.product.brandId,
      w.product.brandName,
      w.product.varietyId,
      w.product.varietyName,
      w.line.sizeId,
      w.line.sizeLabel,
      w.line.sizeAmount,
      w.line.quantity,
      w.line.unitPriceCents,
      w.dueDate,
      w.notes,
      w.actorId,
      w.idempotencyKey,
      w.line.priceUnit,
      w.line.pricePerUnitCents,
      w.invoiceId,
      w.line.variantId,
      w.taxPercent ?? '0',
      w.line.discountPercent,
      w.line.discountCents,
    ],
  );
  return rows;
}

export async function addBulkSale(
  principal: Principal,
  shopId: number,
  input: BulkSaleInput,
): Promise<number> {
  return withActor(principal, async (client) => {
    try {
      // The product and size say what was sold: its brand and name, how much
      // of its stock one item is, and what one item cost, copied now so a
      // later change of cost leaves this sale's profit as it was. The
      // database refuses the sale if it would take the product's stock below
      // zero, or if the size is not one of the product's type.
      // Goods sold by their actual weight have no size: the weight is the
      // amount, and the database prices it (migration 0006).
      const product = await productForSale(client, input.productId);
      const line = await saleLine(client, product, input);
      const rows = await insertBulkSaleLine(client, {
        shopId,
        businessDate: input.businessDate,
        product,
        line,
        actorId: principal.id,
        idempotencyKey: input.idempotencyKey,
        invoiceId: null,
      });
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM bulk_sales WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('product sale');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** A charge's discount as it is written: a percent is also worked out here. */
function chargeDiscount(
  quantity: number,
  unitPriceCents: number,
  discount: Discount | null,
): { percent: string | null; cents: number } {
  return {
    percent: discount !== null && 'percent' in discount ? discount.percent : null,
    cents: discountCents(quantity * unitPriceCents, discount),
  };
}

/**
 * Records a charge sold on the day's page, off an invoice (migration 0051):
 * a service, or an item the shop does not keep in stock. It takes no stock
 * and needs no product, so it is taken with Products & stock switched off.
 * Its tax is the rate chosen, stamped by the database, which refuses one no
 * longer charged (SC093).
 */
export async function addChargeSale(
  principal: Principal,
  shopId: number,
  input: ChargeSaleInput,
): Promise<number> {
  return withActor(principal, async (client) => {
    try {
      const discount = chargeDiscount(input.quantity, input.unitPriceCents, input.discount);
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO bulk_sales
           (shop_id, business_date, charge_label, quantity, unit_price_cents, discount_percent,
            discount_cents, tax_rate_id, created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $9, $10)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [
          shopId,
          input.businessDate,
          input.label,
          input.quantity,
          input.unitPriceCents,
          discount.percent,
          discount.cents,
          input.taxRateId,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM bulk_sales WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('sale');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Resolves a brand the same way names are: it accrues as product arrives. */
export async function resolveBrandId(client: PoolClient, name: string): Promise<number> {
  const key = normalizeKey(name);
  const existing = await client.query<{ id: number }>(
    'SELECT coalesce(merged_into, id) AS id FROM brands WHERE normalized_key = $1',
    [key],
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const inserted = await client.query<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ($1, $2)
     ON CONFLICT (normalized_key) DO NOTHING
     RETURNING id`,
    [name.trim(), key],
  );
  return (inserted.rows[0] ?? (await reselect(client, 'brands', key))).id;
}

/**
 * Records packs received, and how many actually turned up. The product and
 * size say what a pack is; the database copies its brand, name, and the
 * size's label and amount. A receipt does not change stock.
 */
export async function addPackReceipt(
  principal: Principal,
  shopId: number,
  input: PackReceiptInput,
): Promise<number> {
  return withActor(principal, async (client) => {
    try {
      const product = await productForSale(client, input.productId);
      const size = await sizeForSale(client, product, input.sizeId);
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO pack_receipts
           (shop_id, business_date, product_id, brand_id, variety_id, variety_source_text,
            size_id, size_label, size_amount, expected_quantity, actual_quantity, notes,
            created_by, updated_by, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          shopId,
          input.businessDate,
          product.id,
          product.brandId,
          product.varietyId,
          product.varietyName,
          size.id,
          size.label,
          size.amount,
          input.expectedQuantity,
          input.actualQuantity,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM pack_receipts WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('delivery check');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Retires a row while leaving it, and its history, readable. */
/**
 * Records goods handed over to be paid for later.
 *
 * This writes no revenue. The shop's books follow money received, so the debt
 * exists from today and the revenue arrives with the payment.
 */
export async function addDeferredSale(
  principal: Principal,
  shopId: number,
  input: DeferredSaleInput,
): Promise<number> {
  return withActor(principal, async (client) => {
    try {
      const buyerId = input.buyerId;
      const buyerSourceText = await buyerNameFor(client, shopId, buyerId);
      // The goods leave stock too, so a credit sale names its product and
      // size and copies one item's cost, exactly as a product sale does.
      const product = await productForSale(client, input.productId);
      const line = await saleLine(client, product, input);

      const rows = await insertDeferredSaleLine(client, {
        shopId,
        businessDate: input.businessDate,
        buyerId,
        buyerSourceText,
        product,
        line,
        dueDate: input.dueDate,
        notes: input.notes,
        actorId: principal.id,
        idempotencyKey: input.idempotencyKey,
        invoiceId: null,
      });
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM deferred_sales WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('credit sale');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Records money received against a deferred sale.
 *
 * This is the revenue, dated by when the money arrived rather than by the sale
 * it settles. A payment taking the total past what is owed is refused by the
 * database, which also serialises concurrent payments against the same sale.
 */
export async function addDeferredPayment(
  principal: Principal,
  shopId: number,
  input: DeferredPaymentInput,
): Promise<number> {
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO deferred_payments
           (shop_id, deferred_sale_id, business_date, amount_cents, notes,
            created_by, updated_by, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          shopId,
          input.saleId,
          input.businessDate,
          input.amountCents,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM deferred_payments WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('credit payment');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Writes off a credit sale as uncollectable.
 *
 * Not the same as voiding, and deliberately a separate verb. Voiding says the
 * sale never happened, so the goods never left and any payment against it was
 * fictional. A write-off says the opposite: the sale was real, the goods did
 * leave, whatever was collected is genuine revenue and stays counted, and only
 * the remaining balance stops being chased.
 *
 * The sale and its payments stay readable. Nothing is removed.
 */
export async function writeOffDeferredSale(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
  businessDate: string,
): Promise<void> {
  require_(principal, 'credit:write_off');
  return withActor(principal, async (client) => {
    // A refusal names the sale's own date, not the one the form sent.
    let refusedOn = businessDate;
    try {
      await assertInShop(client, 'deferred_sales', id, shopId);
      const dated = await client.query<{ business_date: string }>(
        'SELECT business_date::text AS business_date FROM deferred_sales WHERE id = $1',
        [id],
      );
      if (dated.rows[0]) refusedOn = dated.rows[0].business_date;
      const { rowCount } = await client.query(
        `UPDATE deferred_sales
         SET written_off_at = now(), write_off_reason = $4, updated_by = $3
         WHERE id = $1 AND version = $2 AND shop_id = $5
           AND voided_at IS NULL AND written_off_at IS NULL`,
        [id, expectedVersion, principal.id, reason, shopId],
      );
      if (rowCount === 0) throw new ConcurrentEditError();
    } catch (error) {
      if (error instanceof ConcurrentEditError) throw error;
      translateDatabaseError(error, refusedOn);
    }
  });
}

/**
 * Corrections.
 *
 * Voiding and re-entering loses the original creator and timestamp, and for a
 * credit sale with payments against it the re-entered row cannot be reattached
 * to money already received — the payment's sale is fixed. Correcting keeps the
 * row, bumps its version, and leaves the before-and-after in the audit trail.
 *
 * `business_date` is never touched; see the note in schemas.ts.
 */
export async function correctExpense(
  principal: Principal,
  shopId: number,
  input: StaffOptional<CorrectExpenseInput>,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'expenses', input.id, shopId);
        const isPay = await assertMayHandlePay(client, principal, input.id, input.categoryId);
        // An older salary expense has no person until it is corrected, and a
        // correction is where it gets one: the database lets an existing row
        // stay without, so the rule for a new one is kept here.
        //
        // Re-filed as anything else, it names nobody: the person is cleared
        // rather than the correction refused over a field that no longer
        // applies, as the payee is in the other direction below.
        const staffId = isPay ? (input.staffId ?? null) : null;
        if (isPay && staffId === null) throw new LedgerRefusalError('staff_required');
        // The same for who any other expense paid (migration 0033). Salary
        // names staff, so a payee left selected when it is re-filed as salary
        // goes, rather than refusing the correction over a field it hides.
        const payeeId = isPay ? null : (input.payeeId ?? null);
        if (!isPay && payeeId === null && !(await isBadDebt(client, input.id))) {
          throw new LedgerRefusalError('payee_required');
        }
        // What the Pay page recorded with a payment belongs to pay. Left on an
        // expense re-filed as anything else, the database refuses the row
        // (a pay kind needs a person), so it goes with the person. An advance,
        // or pay an advance was taken off, is part of what someone owes:
        // re-filing it would quietly change that, so it is refused instead.
        if (!isPay && (await touchesAdvance(client, input.id))) {
          throw new LedgerRefusalError('advance_stays_pay');
        }
        // Days or hours at a rate describe the amount they multiplied out to.
        // A corrected amount is no longer that, so they go rather than stay
        // on the pay summary beside a figure they do not explain.
        const { rowCount } = await client.query(
          `UPDATE expenses
         SET amount_cents = $3, category_id = $4, notes = $5, updated_by = $6, staff_id = $8,
             payee_id = $9,
             pay_kind = CASE WHEN $10::boolean THEN pay_kind END,
             pay_period_start = CASE WHEN $10::boolean THEN pay_period_start END,
             pay_period_end = CASE WHEN $10::boolean THEN pay_period_end END,
             pay_units = CASE WHEN $10::boolean AND amount_cents = $3 THEN pay_units END,
             pay_unit = CASE WHEN $10::boolean AND amount_cents = $3 THEN pay_unit END,
             pay_rate_cents = CASE WHEN $10::boolean AND amount_cents = $3 THEN pay_rate_cents END
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $7`,
          [
            input.id,
            input.version,
            input.amountCents,
            input.categoryId,
            input.notes,
            principal.id,
            shopId,
            staffId,
            payeeId,
            isPay,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * A credit sale is a debt, and a debt of nothing never closes. A typed price
 * is checked by the form; a weight at a price per unit can still round away
 * to nothing, which the row refuses (its price must be above zero) with
 * nothing a person could act on. Said here instead.
 */
function assertOwesSomething(line: SaleLine): void {
  if (line.unitPriceCents <= 0) throw new LedgerRefusalError('price_rounds_to_zero');
}

/**
 * What a corrected sale was of, and one item's cost.
 *
 * A sale keeps the cost it was sold at unless what was sold changes: its
 * product, its size, or for goods sold by weight, the weight. It then takes
 * the cost of what it now says was sold. A product or size since retired may
 * be kept; moving a sale onto a retired one is refused.
 */
async function goodsForCorrection(
  client: PoolClient,
  table: 'bulk_sales' | 'deferred_sales',
  id: number,
  input: SaleGoods & { productId: number },
): Promise<{ product: ProductForSale; line: SaleLine }> {
  const current = await client.query<{
    productId: number;
    sizeId: number | null;
    sizeAmount: string;
    unitCostCents: number | null;
  }>(
    `SELECT product_id::int AS "productId", size_id::int AS "sizeId",
            size_amount::text AS "sizeAmount", unit_cost_cents AS "unitCostCents"
       FROM ${table} WHERE id = $1`,
    [id],
  );
  const row = current.rows[0];
  if (!row) throw new ConcurrentEditError();

  const sameProduct = input.productId === row.productId;
  const product = await productForSale(client, input.productId, { allowRetired: sameProduct });
  const line = await saleLine(client, product, input, {
    allowRetiredSize: sameProduct && input.sizeId === row.sizeId,
  });
  const unchanged =
    sameProduct &&
    line.sizeId === row.sizeId &&
    (line.sizeId !== null || Number(line.sizeAmount) === Number(row.sizeAmount));
  return { product, line: unchanged ? { ...line, unitCostCents: row.unitCostCents } : line };
}

export async function correctBulkSale(
  principal: Principal,
  shopId: number,
  input: CorrectBulkSaleInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'bulk_sales', input.id, shopId);
        const goods = await goodsForCorrection(client, 'bulk_sales', input.id, input);
        // Brand, name, and the size's label and amount follow the product and
        // size, copied by the database when either changes. Goods sold by
        // weight carry their own weight, label and price per unit.
        const { rowCount } = await client.query(
          `UPDATE bulk_sales
         SET product_id = $3, size_id = $4, brand_source_text = $5, variety_source_text = $6,
             quantity = $7, unit_price_cents = $8, unit_cost_cents = $9, updated_by = $10,
             -- A size's label and amount are copied by the database, and kept
             -- as sold while the size stays: only goods sold by weight set them.
             size_label = CASE WHEN $4::bigint IS NULL THEN $12 ELSE size_label END,
             size_amount = CASE WHEN $4::bigint IS NULL THEN $13::numeric ELSE size_amount END,
             price_unit = $14, price_per_unit_cents = $15, variant_id = $16,
             discount_percent = $17::numeric, discount_cents = $18
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $11`,
          [
            input.id,
            input.version,
            goods.product.id,
            goods.line.sizeId,
            goods.product.brandName,
            goods.product.varietyName,
            goods.line.quantity,
            goods.line.unitPriceCents,
            goods.line.unitCostCents,
            principal.id,
            shopId,
            goods.line.sizeLabel,
            goods.line.sizeAmount,
            goods.line.priceUnit,
            goods.line.pricePerUnitCents,
            goods.line.variantId,
            goods.line.discountPercent,
            goods.line.discountCents,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
        // A line of an invoice agrees with it (SC042), checked now rather than
        // at commit so the refusal is explained.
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
 * Corrects a charge sold off an invoice (migration 0051): its quantity,
 * price and discount. Its label is fixed (SC036) and its tax stays the one
 * it was rung up with, kept by the database. A charge on an invoice is
 * changed with its invoice.
 */
export async function correctChargeSale(
  principal: Principal,
  shopId: number,
  input: CorrectChargeSaleInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'bulk_sales', input.id, shopId);
        const discount = chargeDiscount(input.quantity, input.unitPriceCents, input.discount);
        const { rowCount } = await client.query(
          `UPDATE bulk_sales
              SET quantity = $3, unit_price_cents = $4,
                  discount_percent = $5::numeric, discount_cents = $6, updated_by = $7
            WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $8
              AND charge_label IS NOT NULL AND invoice_id IS NULL`,
          [
            input.id,
            input.version,
            input.quantity,
            input.unitPriceCents,
            discount.percent,
            discount.cents,
            principal.id,
            shopId,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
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

export async function correctPackReceipt(
  principal: Principal,
  shopId: number,
  input: CorrectPackReceiptInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'pack_receipts', input.id, shopId);
        const current = await client.query<{ productId: number; sizeId: number }>(
          `SELECT product_id::int AS "productId", size_id::int AS "sizeId"
             FROM pack_receipts WHERE id = $1`,
          [input.id],
        );
        const row = current.rows[0];
        if (!row) throw new ConcurrentEditError();
        // A retired product or size may stay on the receipt it was recorded
        // with, so saving a correction unchanged is never refused.
        const sameProduct = input.productId === row.productId;
        const product = await productForSale(client, input.productId, {
          allowRetired: sameProduct,
        });
        const size = await sizeForSale(client, product, input.sizeId, {
          allowRetired: sameProduct && input.sizeId === row.sizeId,
        });
        // Brand, name, and the size's label and amount follow the product and
        // size, copied by the database when either changes.
        const { rowCount } = await client.query(
          `UPDATE pack_receipts
         SET product_id = $3, size_id = $4, variety_source_text = $5, expected_quantity = $6,
             actual_quantity = $7, notes = $8, updated_by = $9
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $10`,
          [
            input.id,
            input.version,
            product.id,
            size.id,
            product.varietyName,
            input.expectedQuantity,
            input.actualQuantity,
            input.notes,
            principal.id,
            shopId,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * The database refuses a correction that would take the sale below what has
 * already been paid against it, so a repricing cannot contradict money
 * received.
 */
export async function correctDeferredSale(
  principal: Principal,
  shopId: number,
  input: CorrectDeferredSaleInput,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'deferred_sales', input.id, shopId);
        const buyerId = input.buyerId;
        const buyerSourceText = await buyerNameFor(client, shopId, buyerId);
        const goods = await goodsForCorrection(client, 'deferred_sales', input.id, input);
        assertOwesSomething(goods.line);
        const { rowCount } = await client.query(
          `UPDATE deferred_sales
         SET buyer_id = $3, buyer_source_text = $4, product_id = $5, size_id = $6,
             brand_source_text = $7, variety_source_text = $8, quantity = $9,
             unit_price_cents = $10, due_date = $11, notes = $12, updated_by = $13,
             unit_cost_cents = $15,
             size_label = CASE WHEN $6::bigint IS NULL THEN $16 ELSE size_label END,
             size_amount = CASE WHEN $6::bigint IS NULL THEN $17::numeric ELSE size_amount END,
             price_unit = $18, price_per_unit_cents = $19, variant_id = $20,
             discount_percent = $21::numeric, discount_cents = $22
         WHERE id = $1 AND version = $2 AND shop_id = $14
           AND voided_at IS NULL AND written_off_at IS NULL`,
          [
            input.id,
            input.version,
            buyerId,
            buyerSourceText,
            goods.product.id,
            goods.line.sizeId,
            goods.product.brandName,
            goods.product.varietyName,
            goods.line.quantity,
            goods.line.unitPriceCents,
            input.dueDate,
            input.notes,
            principal.id,
            shopId,
            goods.line.unitCostCents,
            goods.line.sizeLabel,
            goods.line.sizeAmount,
            goods.line.priceUnit,
            goods.line.pricePerUnitCents,
            goods.line.variantId,
            goods.line.discountPercent,
            goods.line.discountCents,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
        // A line of an invoice agrees with it (SC042), checked now rather than
        // at commit so the refusal is explained.
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      } catch (error) {
        if (error instanceof ConcurrentEditError || error instanceof CorrectionRefusedError) {
          throw error;
        }
        translateDatabaseError(error, input.businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * A stock receipt or adjustment, corrected. Only its amount and notes change; the product and kind stay as recorded, and a receipt
 * stays a receipt. The database refuses a correction that would leave the
 * product with less than nothing.
 */
export async function correctStockMovement(
  principal: Principal,
  shopId: number,
  input: CorrectStockMovementInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'stock_movements', input.id, shopId);
        // Typed in the product type's unit, as the form shows it; stored in grams.
        const measure = await client.query<{
          unitKind: UnitKind;
          measureUnit: MeasureUnit | null;
          costUnit: MeasureUnit | null;
        }>(
          `SELECT t.unit_kind AS "unitKind", t.measure_unit AS "measureUnit",
                  t.cost_unit AS "costUnit"
             FROM stock_movements m
             JOIN products p ON p.id = m.product_id
             JOIN product_types t ON t.id = p.product_type_id
            WHERE m.id = $1`,
          [input.id],
        );
        const amount = await baseAmount(client, input.amount, measure.rows[0]!);
        const { rowCount } = await client.query(
          `UPDATE stock_movements
         SET amount = $3, notes = $4, updated_by = $5
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $6`,
          [input.id, input.version, amount, input.notes, principal.id, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * Correcting a payment changes what that day counted as revenue, so the
 * closed-period trigger applies exactly as it does to recording one.
 */
export async function correctDeferredPayment(
  principal: Principal,
  shopId: number,
  input: CorrectDeferredPaymentInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'deferred_payments', input.id, shopId);
        const { rowCount } = await client.query(
          `UPDATE deferred_payments
         SET amount_cents = $3, notes = $4, updated_by = $5
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $6`,
          [input.id, input.version, input.amountCents, input.notes, principal.id, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

export async function voidRow(
  principal: Principal,
  shopId: number,
  table:
    | 'daily_revenue'
    | 'expenses'
    | 'bulk_sales'
    | 'pack_receipts'
    | 'deferred_sales'
    | 'deferred_payments'
    | 'cash_loans'
    | 'loan_repayments'
    | 'stock_movements',
  id: number,
  expectedVersion: number,
  reason: string,
  businessDate: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:void', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, table, id, shopId);
        if (table === 'expenses') await assertMayHandlePay(client, principal, id, null);
        const { rowCount } = await client.query(
          `UPDATE ${table}
         SET voided_at = now(), voided_by = $3, void_reason = $4, updated_by = $3
         WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $5`,
          [id, expectedVersion, principal.id, why, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
        // The rules checked when the transaction ends (an issued invoice
        // keeps a line, SC062) are checked here, where a refusal can still
        // be put into words.
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/**
 * Cash loans.
 *
 * Lent from the business's own funds, not the till, and only by an
 * administrator or the owner: each write checks for itself as well as the
 * action that called it. Neither the loan nor a repayment is revenue; see
 * cash_loans in lib/db/schema.ts for what reaches the books.
 */
export async function addCashLoan(
  principal: Principal,
  shopId: number,
  input: CashLoanInput,
): Promise<number> {
  require_(principal, 'loans:manage');
  return withActor(principal, async (client) => {
    try {
      const buyerSourceText = await buyerNameFor(client, shopId, input.buyerId);
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO cash_loans
           (shop_id, business_date, buyer_id, buyer_source_text, principal_cents, interest_cents,
            due_date, notes, created_by, updated_by, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          shopId,
          input.businessDate,
          input.buyerId,
          buyerSourceText,
          input.principalCents,
          input.interestCents,
          input.dueDate,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM cash_loans WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('cash loan');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Money paid back. The database refuses one past what is owed, and serialises
 * two made at once against the same loan.
 */
export async function addLoanRepayment(
  principal: Principal,
  shopId: number,
  input: LoanRepaymentInput,
): Promise<number> {
  require_(principal, 'loans:manage');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO loan_repayments
           (shop_id, cash_loan_id, business_date, amount_cents, notes,
            created_by, updated_by, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          shopId,
          input.loanId,
          input.businessDate,
          input.amountCents,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM loan_repayments WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('loan repayment');
      return existing.rows[0].id;
    } catch (error) {
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Gives up on a loan. What was never recovered of the principal is a loss,
 * and is recorded in the same transaction as a "Bad debt" expense on the day
 * of the write-off, tied to the loan. Unpaid interest is not a loss: it was
 * never counted as revenue. A loan whose principal came back in full is
 * closed with no expense at all.
 *
 * Returns the bad debt written, in cents.
 */
export async function writeOffCashLoan(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
  writeOffDate: string,
): Promise<number> {
  require_(principal, 'loans:manage');
  return withActor(principal, async (client) => {
    try {
      await assertInShop(client, 'cash_loans', id, shopId);
      const { rows } = await client.query<{ principal_cents: string; buyer: string }>(
        `UPDATE cash_loans l
         SET written_off_at = now(), write_off_reason = $4, updated_by = $3
         FROM buyers b
         WHERE l.id = $1 AND l.version = $2 AND l.shop_id = $5 AND b.id = l.buyer_id
           AND l.voided_at IS NULL AND l.written_off_at IS NULL
         RETURNING l.principal_cents, b.name AS buyer`,
        [id, expectedVersion, principal.id, reason, shopId],
      );
      const loan = rows[0];
      if (!loan) throw new ConcurrentEditError();

      const repaid = await client.query<{ cents: string }>(
        `SELECT coalesce(sum(amount_cents), 0) AS cents FROM loan_repayments
         WHERE cash_loan_id = $1 AND voided_at IS NULL`,
        [id],
      );
      const lost =
        Number(loan.principal_cents) -
        Math.min(Number(repaid.rows[0]!.cents), Number(loan.principal_cents));
      if (lost === 0) return 0;

      const category = await client.query<{ id: number }>(
        // By its flag, not its name, so the owner may rename it.
        `SELECT coalesce(merged_into, id) AS id FROM expense_categories
         WHERE system_key = 'bad_debt'`,
      );
      if (!category.rows[0]) throw new Error('The Bad debt expense category is missing.');
      await client.query(
        `INSERT INTO expenses
           (shop_id, business_date, amount_cents, category_id, notes, cash_loan_id,
            created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [
          shopId,
          writeOffDate,
          lost,
          category.rows[0].id,
          `Loan to ${loan.buyer} written off: ${reason}`,
          id,
          principal.id,
        ],
      );
      return lost;
    } catch (error) {
      if (error instanceof ConcurrentEditError) throw error;
      translateDatabaseError(error, writeOffDate);
    }
  });
}

/** The database refuses a correction that takes the loan below what was repaid. */
export async function correctCashLoan(
  principal: Principal,
  shopId: number,
  input: CorrectCashLoanInput,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'cash_loans', input.id, shopId);
        const buyerSourceText = await buyerNameFor(client, shopId, input.buyerId);
        const { rowCount } = await client.query(
          `UPDATE cash_loans
           SET buyer_id = $3, buyer_source_text = $4, principal_cents = $5, interest_cents = $6,
               due_date = $7, notes = $8, updated_by = $9
           WHERE id = $1 AND version = $2 AND shop_id = $10
             AND voided_at IS NULL AND written_off_at IS NULL`,
          [
            input.id,
            input.version,
            input.buyerId,
            buyerSourceText,
            input.principalCents,
            input.interestCents,
            input.dueDate,
            input.notes,
            principal.id,
            shopId,
          ],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, input.businessDate);
      }
    },
    { reason: why },
  );
}

export async function correctLoanRepayment(
  principal: Principal,
  shopId: number,
  input: CorrectLoanRepaymentInput,
  businessDate: string,
  reason: string,
): Promise<void> {
  const why = correctionReason(principal, 'revenue:correct', reason);
  return withActor(
    principal,
    async (client) => {
      try {
        await assertInShop(client, 'loan_repayments', input.id, shopId);
        const { rowCount } = await client.query(
          `UPDATE loan_repayments
           SET amount_cents = $3, notes = $4, updated_by = $5
           WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $6`,
          [input.id, input.version, input.amountCents, input.notes, principal.id, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError) throw error;
        translateDatabaseError(error, businessDate);
      }
    },
    { reason: why },
  );
}

/** Closes an accounting period. Administrators only; enforced above this layer. */
export async function closePeriod(
  principal: Principal,
  shopId: number,
  periodStart: string,
  periodEnd: string,
  note: string | null,
): Promise<number> {
  return withActor(principal, async (client) => {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, closed_by, note)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [shopId, periodStart, periodEnd, principal.id, note],
    );
    return rows[0]!.id;
  });
}

export async function reopenPeriod(
  principal: Principal,
  shopId: number,
  id: number,
): Promise<void> {
  return withActor(principal, async (client) => {
    await assertInShop(client, 'closed_periods', id, shopId);
    const { rowCount } = await client.query(
      `UPDATE closed_periods SET reopened_at = now(), reopened_by = $2
       WHERE id = $1 AND reopened_at IS NULL AND shop_id = $3`,
      [id, principal.id, shopId],
    );
    // Every other mutation in this file checks the row count; this one did
    // not. Reopening a period that does not exist, or one already reopened,
    // returned as though it had worked — so an administrator was told the
    // books were open when they were still closed.
    if (rowCount === 0) throw new ConcurrentEditError();
  });
}

export interface ClosedPeriod {
  id: number;
  periodStart: string;
  periodEnd: string;
  closedAt: Date;
  closedByName: string | null;
  note: string | null;
}

export async function listOpenClosedPeriods(
  principal: Principal,
  shopId: number,
): Promise<ClosedPeriod[]> {
  return withActor(principal, async (client) => {
    const { rows } = await client.query<ClosedPeriod>(
      `SELECT p.id, p.period_start::text AS "periodStart", p.period_end::text AS "periodEnd",
              p.closed_at AS "closedAt", coalesce(u.display_name, u.email) AS "closedByName",
              p.note
       FROM closed_periods p
       LEFT JOIN app_users u ON u.id = p.closed_by
       WHERE p.shop_id = $1 AND p.reopened_at IS NULL
       ORDER BY p.period_start DESC`,
      [shopId],
    );
    return rows;
  });
}
