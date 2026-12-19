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
import type { TillCheckInput } from './schemas';

/**
 * The daily till check (migration 0047): the cash the till started with, the
 * cash taken, the cash paid out of it and the cash counted at the end.
 *
 * The database works out what should be there (start + taken - paid out) and
 * how far the count is over or short. It measures the till and is in no
 * figure of revenue or profit. Anyone who records a day's trade records its
 * check; a shop has one standing check a day, fixed once written, and an
 * administrator or the owner voids a wrong one with a reason so the till can
 * be counted again (SC091).
 */
export interface TillCheck {
  id: number;
  businessDate: string;
  floatCents: number;
  cashInCents: number;
  cashOutCents: number;
  countedCents: number;
  /** What the till should hold: start + taken - paid out. */
  expectedCents: number;
  /** Over when positive, short when negative, zero when it balances. */
  differenceCents: number;
  notes: string | null;
  version: number;
  recordedBy: string | null;
}

export async function recordTillCheck(
  principal: Principal,
  shopId: number,
  input: TillCheckInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      // The same form sent twice is the check it already saved.
      const sent = await client.query<{ id: number }>(
        'SELECT id::int FROM till_checks WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (sent.rows[0]) return sent.rows[0].id;
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO till_checks
           (shop_id, business_date, float_cents, cash_in_cents, cash_out_cents, counted_cents,
            notes, created_by, updated_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)
         RETURNING id::int`,
        [
          shopId,
          input.businessDate,
          input.floatCents,
          input.cashInCents,
          input.cashOutCents,
          input.countedCents,
          input.notes,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (!rows[0]) throw new EntryNotFoundAfterRetryError('entry');
      return rows[0].id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** Voids a check recorded wrongly, with a reason, so the till can be counted again. */
export async function voidTillCheck(
  principal: Principal,
  shopId: number,
  id: number,
  expectedVersion: number,
  reason: string,
): Promise<void> {
  require_(principal, 'revenue:void');
  const why = voidReason(principal, reason);
  let refusedOn = '';
  return withActor(
    principal,
    async (client) => {
      try {
        const { rows } = await client.query<{ shop_id: string; business_date: string }>(
          'SELECT shop_id, business_date::text AS business_date FROM till_checks WHERE id = $1',
          [id],
        );
        if (rows[0] && Number(rows[0].shop_id) !== shopId) throw new EntryInAnotherShopError();
        if (rows[0]) refusedOn = rows[0].business_date;
        const { rowCount } = await client.query(
          `UPDATE till_checks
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

const COLUMNS = `t.id::int AS id, t.business_date::text AS "businessDate",
            t.float_cents::float8 AS "floatCents", t.cash_in_cents::float8 AS "cashInCents",
            t.cash_out_cents::float8 AS "cashOutCents", t.counted_cents::float8 AS "countedCents",
            t.expected_cents::float8 AS "expectedCents",
            t.difference_cents::float8 AS "differenceCents", t.notes, t.version,
            coalesce(u.display_name, u.email) AS "recordedBy"`;

/** A shop's standing till check for a day, if its till was checked. */
export async function getTillCheck(
  shopId: number,
  businessDate: string,
): Promise<TillCheck | null> {
  const { rows } = await getPool().query<TillCheck>(
    `SELECT ${COLUMNS}
       FROM till_checks t
       LEFT JOIN app_users u ON u.id = t.created_by
      WHERE t.shop_id = $1 AND t.business_date = $2 AND t.voided_at IS NULL`,
    [shopId, businessDate],
  );
  return rows[0] ?? null;
}

/** A shop's standing till checks over a range, oldest first. */
export async function listTillChecks(
  shopId: number,
  from: string,
  to: string,
): Promise<TillCheck[]> {
  const { rows } = await getPool().query<TillCheck>(
    `SELECT ${COLUMNS}
       FROM till_checks t
       LEFT JOIN app_users u ON u.id = t.created_by
      WHERE t.shop_id = $1 AND t.voided_at IS NULL AND t.business_date BETWEEN $2 AND $3
      ORDER BY t.business_date, t.id`,
    [shopId, from, to],
  );
  return rows;
}

/**
 * The cash the till ended the day before the given one with, if that day was
 * checked: what the form offers as today's start.
 */
export async function lastCountedBefore(
  shopId: number,
  businessDate: string,
): Promise<number | null> {
  const { rows } = await getPool().query<{ cents: number }>(
    `SELECT counted_cents::float8 AS cents FROM till_checks
      WHERE shop_id = $1 AND voided_at IS NULL AND business_date < $2
      ORDER BY business_date DESC LIMIT 1`,
    [shopId, businessDate],
  );
  return rows[0]?.cents ?? null;
}
