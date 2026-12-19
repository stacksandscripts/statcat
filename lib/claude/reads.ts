import { getPool } from '@/lib/db/client';

/**
 * The pay and bank figures the AI access tools read, each kept to one shop
 * (pay) or to the key's shops (bank). The Pay and Bank pages add up every
 * shop at once; a key may read fewer, so these ask afresh rather than filter
 * the pages' answers.
 */

export interface ShopPayLine {
  /** Null for the one line of older salary that names nobody. */
  readonly staffId: number | null;
  readonly name: string | null;
  readonly isActive: boolean;
  readonly payments: number;
  readonly paidCents: number;
  /** Of that, by what the Pay page recorded it as (migration 0024). */
  readonly regularCents: number;
  readonly bonusCents: number;
  readonly advanceCents: number;
  readonly lastPaidOn: string | null;
}

/** What each person was paid in one shop over a range, by name; nobody's salary last. */
export async function getShopPay(shopId: number, from: string, to: string): Promise<ShopPayLine[]> {
  const { rows } = await getPool().query<ShopPayLine>(
    `SELECT s.id::int AS "staffId", s.name, coalesce(s.is_active, false) AS "isActive",
            count(*)::int AS payments,
            sum(e.amount_cents)::float8 AS "paidCents",
            coalesce(sum(e.amount_cents) FILTER (WHERE coalesce(e.pay_kind, 'regular') = 'regular'), 0)::float8
              AS "regularCents",
            coalesce(sum(e.amount_cents) FILTER (WHERE e.pay_kind = 'advance'), 0)::float8 AS "advanceCents",
            coalesce(sum(e.amount_cents) FILTER (WHERE e.pay_kind = 'bonus'), 0)::float8 AS "bonusCents",
            max(e.business_date)::text AS "lastPaidOn"
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN staff s ON s.id = e.staff_id
      WHERE c.pays_staff AND e.voided_at IS NULL AND e.shop_id = $1
        AND e.business_date BETWEEN $2 AND $3
      GROUP BY s.id, s.name, s.is_active
      ORDER BY s.id IS NULL, lower(s.name), s.id`,
    [shopId, from, to],
  );
  return rows;
}

export interface KeyBankAccount {
  readonly name: string;
  readonly institution: string | null;
  readonly currency: string;
  readonly balanceCents: number | null;
  readonly availableCents: number | null;
  readonly balanceAt: Date | null;
  readonly readError: string | null;
  /** Null for an account every shop shares. */
  readonly shopId: number | null;
}

export interface KeyBankView {
  readonly connected: boolean;
  readonly checkedAt: Date | null;
  readonly accounts: readonly KeyBankAccount[];
  /** Shared accounts left out because the key does not read every shop. */
  readonly sharedLeftOut: number;
}

/**
 * The stored balances a key may read: shown accounts in its shops, and the
 * accounts every shop shares only when the key reads every shop. Never asks
 * the bank; the figures are what the last check stored.
 */
export async function getKeyBankView(
  shopIds: readonly number[],
  allShops: boolean,
): Promise<KeyBankView> {
  const link = await getPool().query<{ id: string; checked_at: Date | null }>(
    `SELECT id, checked_at FROM bank_links WHERE ended_at IS NULL`,
  );
  if (link.rowCount === 0) {
    return { connected: false, checkedAt: null, accounts: [], sharedLeftOut: 0 };
  }
  const { rows } = await getPool().query<KeyBankAccount>(
    `SELECT name, institution, currency, balance_cents::float8 AS "balanceCents",
            available_cents::float8 AS "availableCents", balance_at AS "balanceAt",
            read_error AS "readError", shop_id::int AS "shopId"
       FROM bank_accounts
      WHERE link_id = $1 AND NOT hidden
      ORDER BY institution NULLS LAST, lower(name), id`,
    [link.rows[0]!.id],
  );
  const accounts = rows.filter((each) =>
    each.shopId === null ? allShops : shopIds.includes(each.shopId),
  );
  const sharedLeftOut = allShops ? 0 : rows.filter((each) => each.shopId === null).length;
  return { connected: true, checkedAt: link.rows[0]!.checked_at, accounts, sharedLeftOut };
}
