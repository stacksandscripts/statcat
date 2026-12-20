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
import type { MoneyInInput, MoneyInKind } from './schemas';

/**
 * Money in that is not a sale (migration 0044): what the owner put into the
 * business, money it borrowed, a refund from a supplier, anything else, or
 * other income such as rent received, fees or commissions (migration 0054).
 *
 * Only other income is revenue: the day, Reports and profit and loss count
 * it with loan interest as "Other income" (the other_income view). The rest
 * is not revenue, so they leave it out. A supplier's refund comes off the expense category it
 * was first spent under in profit and loss; the rest is listed under the
 * result. An entry is fixed once recorded: a wrong one is voided with a
 * reason and recorded again (SC090). Recording is an administrator's or the
 * owner's (money-in:write).
 */
export const MONEY_IN_LABELS: Record<MoneyInKind, string> = {
  capital: 'Put in by the owner',
  borrowed: 'Borrowed',
  refund: 'Refund from a supplier',
  other: 'Other money in',
  income: 'Other income',
};

export interface MoneyIn {
  id: number;
  businessDate: string;
  kind: MoneyInKind;
  amountCents: number;
  /** A refund's supplier and category; null for the other kinds. */
  supplier: string | null;
  category: string | null;
  notes: string | null;
  version: number;
  voided: boolean;
  voidReason: string | null;
  recordedBy: string | null;
}

export async function addMoneyIn(
  principal: Principal,
  shopId: number,
  input: MoneyInInput,
): Promise<number> {
  require_(principal, 'money-in:write');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO money_in
           (shop_id, business_date, kind, amount_cents, category_id, payee_id, notes,
            created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [
          shopId,
          input.businessDate,
          input.kind,
          input.amountCents,
          input.categoryId,
          input.payeeId,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id::int FROM money_in WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('entry');
      return existing.rows[0].id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Voids an entry recorded by mistake, with a reason. It stays voided. */
export async function voidMoneyIn(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
): Promise<void> {
  require_(principal, 'money-in:write');
  const why = voidReason(principal, reason);
  let refusedOn = '';
  return withActor(
    principal,
    async (client) => {
      try {
        const { rows } = await client.query<{ shop_id: string; business_date: string }>(
          'SELECT shop_id, business_date::text AS business_date FROM money_in WHERE id = $1',
          [id],
        );
        if (rows[0] && Number(rows[0].shop_id) !== shopId) throw new EntryInAnotherShopError();
        // A refusal names the entry's own date.
        if (rows[0]) refusedOn = rows[0].business_date;
        const { rowCount } = await client.query(
          `UPDATE money_in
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

/** A shop's entries over a range, newest first, voided ones included. */
export async function listMoneyIn(shopId: number, from: string, to: string): Promise<MoneyIn[]> {
  const { rows } = await getPool().query<MoneyIn>(
    `SELECT m.id::int AS id, m.business_date::text AS "businessDate", m.kind,
            m.amount_cents::float8 AS "amountCents", p.name AS supplier, c.name AS category,
            m.notes, m.version, m.voided_at IS NOT NULL AS voided,
            m.void_reason AS "voidReason", coalesce(u.display_name, u.email) AS "recordedBy"
       FROM money_in m
       LEFT JOIN payees p ON p.id = m.payee_id
       LEFT JOIN expense_categories c ON c.id = m.category_id
       LEFT JOIN app_users u ON u.id = m.created_by
      WHERE m.shop_id = $1 AND m.business_date BETWEEN $2 AND $3
      ORDER BY m.business_date DESC, m.id DESC`,
    [shopId, from, to],
  );
  return rows;
}

export interface MoneyInTotals {
  readonly capitalCents: number;
  readonly borrowedCents: number;
  readonly refundCents: number;
  readonly otherCents: number;
  /** Counted as revenue (migration 0054). */
  readonly incomeCents: number;
}

/** What came in over a range, by kind, voided entries left out. */
export async function getMoneyInTotals(
  shopId: number,
  from: string,
  to: string,
): Promise<MoneyInTotals> {
  const { rows } = await getPool().query<{ kind: MoneyInKind; cents: number }>(
    `SELECT kind, sum(amount_cents)::float8 AS cents FROM money_in
      WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
      GROUP BY kind`,
    [shopId, from, to],
  );
  const of = (kind: MoneyInKind) => rows.find((row) => row.kind === kind)?.cents ?? 0;
  return {
    capitalCents: of('capital'),
    borrowedCents: of('borrowed'),
    refundCents: of('refund'),
    otherCents: of('other'),
    incomeCents: of('income'),
  };
}
