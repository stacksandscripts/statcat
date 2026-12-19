import { withActor } from '@/lib/db/tx';
import { getPool } from '@/lib/db/client';
import { require_, type Principal } from '@/lib/auth/authorize';
import {
  ConcurrentEditError,
  EntryInAnotherShopError,
  EntryNotFoundAfterRetryError,
  translateDatabaseError,
} from './errors';
import { voidReason } from './mutations';
import type { BillPaymentInput, SupplierBillInput, SupplierPaymentInput } from './schemas';

/**
 * Supplier bills (migration 0032): what the shop owes, to whom and by when.
 *
 * A bill is not spending. Paying it, in part or in full, records an expense
 * on the day the money went out, filed under the bill's category and
 * supplier, and that is what reports and profit and loss count. The database
 * keeps payments within the bill and a paid bill from being voided; this
 * module records and explains.
 */

export type BillStatus = 'open' | 'paid' | 'void';

export interface SupplierBill {
  id: number;
  shopId: number;
  businessDate: string;
  dueDate: string;
  payeeId: number;
  supplier: string;
  categoryId: number;
  category: string;
  reference: string | null;
  amountCents: number;
  paidCents: number;
  /** What is left to pay. */
  openCents: number;
  notes: string | null;
  version: number;
  status: BillStatus;
  voidReason: string | null;
}

export interface BillPayment {
  id: number;
  businessDate: string;
  amountCents: number;
  notes: string | null;
}

/** Records a bill. Anyone who records expenses may. */
export async function addSupplierBill(
  principal: Principal,
  shopId: number,
  input: SupplierBillInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO supplier_bills
           (shop_id, business_date, due_date, payee_id, category_id, reference, amount_cents,
            notes, created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [
          shopId,
          input.businessDate,
          input.dueDate,
          input.payeeId,
          input.categoryId,
          input.reference,
          input.amountCents,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM supplier_bills WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('bill');
      return existing.rows[0].id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Pays some or all of a bill: an expense on the day the money went out,
 * under the bill's category and supplier. Anyone who records expenses may.
 */
export async function payBill(
  principal: Principal,
  shopId: number,
  input: BillPaymentInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const bill = await client.query<{ shopId: number; categoryId: number; payeeId: number }>(
        `SELECT shop_id::int AS "shopId", category_id::int AS "categoryId",
                payee_id::int AS "payeeId"
           FROM supplier_bills WHERE id = $1`,
        [input.billId],
      );
      const found = bill.rows[0];
      if (!found || found.shopId !== shopId) throw new EntryInAnotherShopError();
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO expenses
           (shop_id, business_date, amount_cents, category_id, payee_id, bill_id, notes,
            created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [
          shopId,
          input.businessDate,
          input.amountCents,
          found.categoryId,
          found.payeeId,
          input.billId,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM expenses WHERE idempotency_key = $1 AND bill_id = $2',
        [input.idempotencyKey, input.billId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('payment');
      return existing.rows[0].id;
    } catch (error) {
      if (
        error instanceof EntryNotFoundAfterRetryError ||
        error instanceof EntryInAnotherShopError
      ) {
        throw error;
      }
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** A payment to a supplier that their bills cannot take. */
export class SupplierPaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupplierPaymentError';
  }
}

/**
 * Pays toward what a supplier is owed in a shop, across their bills: the
 * oldest due first, each part an expense in its own bill's category on the
 * day the money went out. Only bills dated on or before that day take any of
 * it, and the whole payment must fit them. Returns how many bills it reached.
 */
export async function paySupplier(
  principal: Principal,
  shopId: number,
  input: SupplierPaymentInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      // A retry of a payment already saved: its first part carries the key.
      const done = await client.query(
        'SELECT 1 FROM expenses WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (done.rowCount) return 0;
      const { rows: open } = await client.query<{
        id: number;
        categoryId: number;
        openCents: string;
      }>(
        `SELECT b.id::int, b.category_id::int AS "categoryId",
                (b.amount_cents - bill_paid(b.id))::text AS "openCents"
           FROM supplier_bills b
          WHERE b.shop_id = $1 AND b.payee_id = $2 AND b.voided_at IS NULL
            AND b.business_date <= $3 AND bill_paid(b.id) < b.amount_cents
          ORDER BY b.due_date, b.business_date, b.id
          FOR NO KEY UPDATE`,
        [shopId, input.payeeId, input.businessDate],
      );
      const owed = open.reduce((sum, bill) => sum + Number(bill.openCents), 0);
      if (input.amountCents > owed) {
        throw new SupplierPaymentError(
          open.length === 0
            ? 'Nothing is owed to this supplier on bills dated on or before that day.'
            : 'That is more than is owed to this supplier on bills dated on or before that day.',
        );
      }
      let left = input.amountCents;
      let reached = 0;
      for (const bill of open) {
        if (left === 0) break;
        const part = Math.min(left, Number(bill.openCents));
        await client.query(
          `INSERT INTO expenses
             (shop_id, business_date, amount_cents, category_id, payee_id, bill_id, notes,
              created_by, updated_by, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)`,
          [
            shopId,
            input.businessDate,
            part,
            bill.categoryId,
            input.payeeId,
            bill.id,
            input.notes,
            principal.id,
            reached === 0 ? input.idempotencyKey : null,
          ],
        );
        left -= part;
        reached += 1;
      }
      return reached;
    } catch (error) {
      if (error instanceof SupplierPaymentError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Who is owed what on open bills in a shop, for "Pay supplier". */
export async function listSuppliersOwed(
  shopId: number,
): Promise<{ id: number; name: string; owedCents: number }[]> {
  const { rows } = await getPool().query<{ id: number; name: string; owedCents: string }>(
    `SELECT p.id::int, p.name, sum(b.amount_cents - bill_paid(b.id))::text AS "owedCents"
       FROM supplier_bills b JOIN payees p ON p.id = b.payee_id
      WHERE b.shop_id = $1 AND b.voided_at IS NULL AND bill_paid(b.id) < b.amount_cents
      GROUP BY p.id, p.name ORDER BY p.name`,
    [shopId],
  );
  return rows.map((row) => ({ ...row, owedCents: Number(row.owedCents) }));
}

/**
 * Voids a bill entered by mistake. Administrator or owner, with a reason;
 * refused while it has payments (SC070).
 */
export async function voidSupplierBill(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
  businessDate: string,
): Promise<void> {
  const why = voidReason(principal, reason);
  let refusedOn = businessDate;
  return withActor(
    principal,
    async (client) => {
      try {
        const { rows } = await client.query<{ shop_id: string; business_date: string }>(
          'SELECT shop_id, business_date::text AS business_date FROM supplier_bills WHERE id = $1',
          [id],
        );
        if (rows[0] && Number(rows[0].shop_id) !== shopId) throw new EntryInAnotherShopError();
        // A refusal names the entry's own date, not the one the form sent.
        if (rows[0]) refusedOn = rows[0].business_date;
        const { rowCount } = await client.query(
          `UPDATE supplier_bills
              SET voided_at = now(), voided_by = $3, void_reason = $4, updated_by = $3
            WHERE id = $1 AND version = $2 AND voided_at IS NULL AND shop_id = $5`,
          [id, expectedVersion, principal.id, why, shopId],
        );
        if (rowCount === 0) throw new ConcurrentEditError();
      } catch (error) {
        if (error instanceof ConcurrentEditError || error instanceof EntryInAnotherShopError) {
          throw error;
        }
        translateDatabaseError(error, refusedOn);
      }
    },
    { reason: why },
  );
}

const BILL_SELECT = `
  SELECT b.id::int AS id, b.shop_id::int AS "shopId", b.business_date::text AS "businessDate",
         b.due_date::text AS "dueDate", b.payee_id::int AS "payeeId", p.name AS supplier,
         b.category_id::int AS "categoryId", c.name AS category, b.reference,
         b.amount_cents::bigint AS "amountCents", bill_paid(b.id) AS "paidCents", b.notes,
         b.version, b.voided_at IS NOT NULL AS voided, b.void_reason AS "voidReason"
    FROM supplier_bills b
    JOIN payees p ON p.id = b.payee_id
    JOIN expense_categories c ON c.id = b.category_id`;

function toBill(row: Record<string, unknown>): SupplierBill {
  const amountCents = Number(row.amountCents);
  const paidCents = Number(row.paidCents);
  const { voided, ...rest } = row as Record<string, unknown> & { voided: boolean };
  return {
    ...(rest as unknown as SupplierBill),
    amountCents,
    paidCents,
    openCents: voided ? 0 : amountCents - paidCents,
    status: voided ? 'void' : paidCents >= amountCents ? 'paid' : 'open',
  };
}

/**
 * A shop's bills: those still to pay, soonest due first; those paid, latest
 * first; or every live bill.
 */
export async function listSupplierBills(
  shopId: number,
  show: 'open' | 'paid' | 'all',
  limit = 200,
): Promise<SupplierBill[]> {
  const where =
    show === 'open'
      ? 'AND bill_paid(b.id) < b.amount_cents'
      : show === 'paid'
        ? 'AND bill_paid(b.id) >= b.amount_cents'
        : '';
  const order = show === 'open' ? 'b.due_date, b.id' : 'b.business_date DESC, b.id DESC';
  const { rows } = await getPool().query(
    `${BILL_SELECT}
      WHERE b.shop_id = $1 AND b.voided_at IS NULL ${where}
      ORDER BY ${order} LIMIT $2`,
    [shopId, limit],
  );
  return rows.map(toBill);
}

/** One bill of a shop, voided or not, with its live payments. */
export async function getSupplierBill(
  shopId: number,
  id: number,
): Promise<{ bill: SupplierBill; payments: BillPayment[] } | null> {
  const { rows } = await getPool().query(`${BILL_SELECT} WHERE b.id = $1 AND b.shop_id = $2`, [
    id,
    shopId,
  ]);
  if (!rows[0]) return null;
  const payments = await getPool().query<BillPayment>(
    `SELECT id::int, business_date::text AS "businessDate",
            amount_cents::bigint AS "amountCents", notes
       FROM expenses WHERE bill_id = $1 AND voided_at IS NULL
      ORDER BY business_date, id`,
    [id],
  );
  return {
    bill: toBill(rows[0]),
    payments: payments.rows.map((row) => ({ ...row, amountCents: Number(row.amountCents) })),
  };
}

/** How long past due what is owed is, in the buckets an accountant reads. */
export const AGE_BUCKETS = [
  { key: 'notDue', label: 'Not yet due' },
  { key: 'd1to30', label: '1–30 days late' },
  { key: 'd31to60', label: '31–60 days late' },
  { key: 'd61to90', label: '61–90 days late' },
  { key: 'over90', label: 'Over 90 days late' },
] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number]['key'];

export function ageBucket(dueDate: string, today: string): AgeBucket {
  const late = Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000);
  if (late <= 0) return 'notDue';
  if (late <= 30) return 'd1to30';
  if (late <= 60) return 'd31to60';
  if (late <= 90) return 'd61to90';
  return 'over90';
}

export interface BillsOwed {
  owedCents: number;
  overdueCents: number;
  /** Due today or in the next seven days, not yet late. */
  dueSoonCents: number;
  bills: number;
  byAge: Record<AgeBucket, number>;
}

/** What a shop owes on its bills, as of a day. */
export async function getBillsOwed(shopId: number, today: string): Promise<BillsOwed> {
  const { rows } = await getPool().query<{ dueDate: string; openCents: string }>(
    `SELECT b.due_date::text AS "dueDate", (b.amount_cents - bill_paid(b.id))::text AS "openCents"
       FROM supplier_bills b
      WHERE b.shop_id = $1 AND b.voided_at IS NULL AND bill_paid(b.id) < b.amount_cents`,
    [shopId],
  );
  const byAge: Record<AgeBucket, number> = {
    notDue: 0,
    d1to30: 0,
    d31to60: 0,
    d61to90: 0,
    over90: 0,
  };
  let owedCents = 0;
  let dueSoonCents = 0;
  const weekOut = new Date(Date.parse(today) + 7 * 86_400_000).toISOString().slice(0, 10);
  for (const row of rows) {
    const cents = Number(row.openCents);
    owedCents += cents;
    const bucket = ageBucket(row.dueDate, today);
    byAge[bucket] += cents;
    if (bucket === 'notDue' && row.dueDate <= weekOut) dueSoonCents += cents;
  }
  return {
    owedCents,
    overdueCents: owedCents - byAge.notDue,
    dueSoonCents,
    bills: rows.length,
    byAge,
  };
}

/** The categories a bill may be filed under: not pay, and not the app's own. */
export async function listBillCategories(): Promise<
  { id: number; name: string; paysStaff: false }[]
> {
  const { rows } = await getPool().query<{ id: number; name: string }>(
    `SELECT id::int, name FROM expense_categories
      WHERE is_active AND NOT pays_staff AND system_key IS NULL
      ORDER BY sort_order, name`,
  );
  return rows.map((row) => ({ ...row, paysStaff: false as const }));
}
