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
import type { LineReturned } from './refund';
import type { SaleReturnInput } from './schemas';

export type { LineReturned } from './refund';

/**
 * Returns and refunds (migration 0029).
 *
 * A return names one sale line and how many of its items came back. The
 * database works out the refund (the line's share after its discount, with
 * its share of the tax), checks it against what the line sold and, on a
 * credit sale, against what is owed or was paid, and puts restocked goods
 * back on the shelf. Nothing here re-implements those rules; it records the
 * return and explains a refusal.
 */

export type RefundMethod = 'cash' | 'account';

export interface SaleReturn {
  id: number;
  shopId: number;
  businessDate: string;
  saleKind: 'bulk' | 'deferred';
  saleId: number;
  saleDate: string;
  invoiceId: number | null;
  goods: string;
  quantity: number;
  refundCents: number;
  refundTaxCents: number;
  refundMethod: RefundMethod;
  /**
   * Of a return off the account, what went back in cash because it had
   * already been paid (migration 0041), before tax and its tax. Nothing on a
   * cash return, which is all cash.
   */
  cashBackCents: number;
  cashBackTaxCents: number;
  restock: boolean;
  reason: string;
  version: number;
  buyerName: string | null;
}

/** What is left to come back on a line, for the return form. */
export interface Returnable {
  saleKind: 'bulk' | 'deferred';
  saleId: number;
  quantity: number;
  returned: number;
  /** A charge line, which is not stock and so cannot be restocked. */
  charge: boolean;
}

/** Records goods brought back. Anyone who records sales may record one. */
export async function addSaleReturn(
  principal: Principal,
  shopId: number,
  input: SaleReturnInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO sale_returns
           (shop_id, business_date, bulk_sale_id, deferred_sale_id, quantity, refund_cents,
            refund_tax_cents, refund_method, restock, reason, created_by, updated_by,
            idempotency_key)
         VALUES ($1, $2, $3, $4, $5, 0, 0, $6, $7, $8, $9, $9, $10)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          shopId,
          input.businessDate,
          input.saleKind === 'bulk' ? input.saleId : null,
          input.saleKind === 'deferred' ? input.saleId : null,
          input.quantity,
          input.refundMethod,
          input.restock,
          input.reason,
          principal.id,
          input.idempotencyKey,
        ],
      );
      if (rows[0]) return rows[0].id;
      const existing = await client.query<{ id: number }>(
        'SELECT id FROM sale_returns WHERE idempotency_key = $1 AND shop_id = $2',
        [input.idempotencyKey, shopId],
      );
      if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('return');
      return existing.rows[0].id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/**
 * Voids a return: the refund no longer counts and restocked goods come off
 * the shelf again (refused if they have since been sold). Administrator or
 * owner, with a reason, like any void.
 */
export async function voidSaleReturn(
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
          'SELECT shop_id, business_date::text AS business_date FROM sale_returns WHERE id = $1',
          [id],
        );
        if (rows[0] && Number(rows[0].shop_id) !== shopId) throw new EntryInAnotherShopError();
        // A refusal names the entry's own date, not the one the form sent.
        if (rows[0]) refusedOn = rows[0].business_date;
        const { rowCount } = await client.query(
          `UPDATE sale_returns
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

const RETURN_SELECT = `
  SELECT r.id::int AS id, r.shop_id::int AS "shopId", r.business_date::text AS "businessDate",
         CASE WHEN r.bulk_sale_id IS NOT NULL THEN 'bulk' ELSE 'deferred' END AS "saleKind",
         coalesce(r.bulk_sale_id, r.deferred_sale_id)::int AS "saleId",
         coalesce(b.business_date, d.business_date)::text AS "saleDate",
         coalesce(b.invoice_id, d.invoice_id)::int AS "invoiceId",
         coalesce(b.charge_label, d.charge_label,
                  concat_ws(' ', coalesce(b.brand_source_text, d.brand_source_text),
                            coalesce(b.variety_source_text, d.variety_source_text),
                            coalesce(b.variant_label, d.variant_label),
                            '(' || coalesce(b.size_label, d.size_label) || ')')) AS goods,
         r.quantity, r.refund_cents::bigint AS "refundCents",
         r.refund_tax_cents::bigint AS "refundTaxCents", r.refund_method AS "refundMethod",
         r.cash_back_cents::bigint AS "cashBackCents",
         r.cash_back_tax_cents::bigint AS "cashBackTaxCents",
         r.restock, r.reason, r.version,
         d.buyer_source_text AS "buyerName"
    FROM sale_returns r
    LEFT JOIN bulk_sales b ON b.id = r.bulk_sale_id
    LEFT JOIN deferred_sales d ON d.id = r.deferred_sale_id
   WHERE r.voided_at IS NULL`;

function toReturn(row: Record<string, unknown>): SaleReturn {
  return {
    ...(row as unknown as SaleReturn),
    refundCents: Number(row.refundCents),
    refundTaxCents: Number(row.refundTaxCents),
    cashBackCents: Number(row.cashBackCents),
    cashBackTaxCents: Number(row.cashBackTaxCents),
  };
}

/** What a return paid back in cash, before tax: all of a cash return, the cash part of one off the account. */
export function paidBackCents(
  back: Pick<SaleReturn, 'refundMethod' | 'refundCents' | 'cashBackCents'>,
): number {
  return back.refundMethod === 'cash' ? back.refundCents : back.cashBackCents;
}

/** How a return was refunded, in a few words for a table. */
export function refundedHow(
  back: Pick<SaleReturn, 'refundMethod' | 'cashBackCents' | 'cashBackTaxCents'>,
  money: (cents: number) => string,
): string {
  if (back.refundMethod === 'cash') return 'paid back';
  const cash = back.cashBackCents + back.cashBackTaxCents;
  return cash > 0 ? `off the account, ${money(cash)} paid back` : 'off the account';
}

/** The returns recorded on a day in a shop. */
export async function listReturnsForDay(shopId: number, date: string): Promise<SaleReturn[]> {
  const { rows } = await getPool().query(
    `${RETURN_SELECT} AND r.shop_id = $1 AND r.business_date = $2 ORDER BY r.id`,
    [shopId, date],
  );
  return rows.map(toReturn);
}

/** The returns of an invoice's lines, whenever they came back. */
export async function listReturnsForInvoice(invoiceId: number): Promise<SaleReturn[]> {
  const { rows } = await getPool().query(
    `${RETURN_SELECT} AND coalesce(b.invoice_id, d.invoice_id) = $1
      ORDER BY r.business_date, r.id`,
    [invoiceId],
  );
  return rows.map(toReturn);
}

/** The returns of one credit sale. */
export async function listReturnsForCreditSale(saleId: number): Promise<SaleReturn[]> {
  const { rows } = await getPool().query(
    `${RETURN_SELECT} AND r.deferred_sale_id = $1 ORDER BY r.business_date, r.id`,
    [saleId],
  );
  return rows.map(toReturn);
}

/** What has come back of each given line, keyed "bulk:12" or "deferred:7". */
export async function returnedByLine(
  lines: readonly { saleKind: 'bulk' | 'deferred'; saleId: number }[],
): Promise<Map<string, LineReturned>> {
  const bulk = lines.filter((each) => each.saleKind === 'bulk').map((each) => each.saleId);
  const deferred = lines.filter((each) => each.saleKind === 'deferred').map((each) => each.saleId);
  const out = new Map<string, LineReturned>();
  if (!bulk.length && !deferred.length) return out;
  const { rows } = await getPool().query<{ key: string } & LineReturned>(
    `SELECT CASE WHEN bulk_sale_id IS NOT NULL THEN 'bulk:' || bulk_sale_id
                 ELSE 'deferred:' || deferred_sale_id END AS key,
            sum(quantity)::int AS quantity,
            sum(refund_cents)::bigint::float8 AS "refundCents",
            sum(refund_tax_cents)::bigint::float8 AS "refundTaxCents"
       FROM sale_returns
      WHERE voided_at IS NULL
        AND (bulk_sale_id = ANY($1::bigint[]) OR deferred_sale_id = ANY($2::bigint[]))
      GROUP BY 1`,
    [bulk, deferred],
  );
  for (const { key, ...returned } of rows) out.set(key, returned);
  return out;
}
