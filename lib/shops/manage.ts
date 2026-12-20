/**
 * The owner managing the shops and their counter lines (the Shops page).
 *
 * Nothing here deletes. A shop is retired, which keeps its history and stops
 * new entries (SC027); a line is retired, which keeps it on the days that used
 * it and stops asking for it on new ones. Every change goes through withActor,
 * so the audit trail names the owner, and the database refuses anyone else
 * (SC029), the retirement of the last trading shop (SC028) and of a shop
 * that still holds stock (SC049).
 */
import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';
import { normalizeKey } from '@/lib/normalize';
import { isShopTone } from './tone';

export { LINE_NAME_MAX, SHOP_NAME_MAX } from './limits';

export interface ManagedLine {
  readonly id: number;
  readonly name: string;
  readonly active: boolean;
  readonly version: number;
  /** Days that recorded an amount on it. */
  readonly daysUsed: number;
  /** The sales tax in its takings (migration 0046); null for none. */
  readonly taxRateId: number | null;
  /** Takings held for others, such as tips (migration 0053). */
  readonly heldForOthers: boolean;
}

export interface ManagedShop {
  readonly id: number;
  readonly name: string;
  readonly tone: number;
  readonly retired: boolean;
  readonly retiredAt: Date | null;
  readonly version: number;
  /** The days with a counter figure, voided ones left out. */
  readonly daysRecorded: number;
  readonly lastRecorded: string | null;
  /** Trading lines first, in the order they are counted; retired ones after. */
  readonly lines: readonly ManagedLine[];
}

/** Every shop, trading ones first, each with its lines. */
export async function listManagedShops(): Promise<ManagedShop[]> {
  const pool = getPool();
  const [shops, lines] = await Promise.all([
    pool.query<{
      id: number;
      name: string;
      tone: number;
      retired_at: Date | null;
      version: number;
      days: number;
      last: string | null;
    }>(
      `SELECT s.id::int, s.name, s.tone::int, s.retired_at, s.version,
              count(d.id)::int AS days, max(d.business_date)::text AS last
         FROM shops s
         LEFT JOIN daily_revenue d ON d.shop_id = s.id AND d.voided_at IS NULL
        GROUP BY s.id
        ORDER BY s.retired_at IS NOT NULL, s.id`,
    ),
    pool.query<{
      id: number;
      shop_id: number;
      name: string;
      is_active: boolean;
      version: number;
      days: number;
      tax_rate_id: number | null;
      held_for_others: boolean;
    }>(
      `SELECT l.id::int, l.shop_id::int, l.name, l.is_active, l.version,
              l.tax_rate_id::int, l.held_for_others, count(c.id)::int AS days
         FROM revenue_lines l
         LEFT JOIN counter_revenue_lines c ON c.line_id = l.id
        GROUP BY l.id
        ORDER BY NOT l.is_active, l.sort_order, lower(l.name), l.id`,
    ),
  ]);
  return shops.rows.map((shop) => ({
    id: shop.id,
    name: shop.name,
    tone: shop.tone,
    retired: shop.retired_at !== null,
    retiredAt: shop.retired_at,
    version: shop.version,
    daysRecorded: shop.days,
    lastRecorded: shop.last,
    lines: lines.rows
      .filter((line) => line.shop_id === shop.id)
      .map((line) => ({
        id: line.id,
        name: line.name,
        active: line.is_active,
        version: line.version,
        daysUsed: line.days,
        taxRateId: line.tax_rate_id,
        heldForOthers: line.held_for_others,
      })),
  }));
}

/** Why a change to a shop or line was refused, in terms the page can explain. */
export type ShopRefusal =
  | 'owner_only'
  | 'last_shop'
  | 'holds_stock'
  | 'shop_retired'
  | 'shop_name_taken'
  | 'line_name_taken'
  | 'stale'
  | 'not_found';

export const SHOP_REFUSAL_MESSAGES: Record<ShopRefusal, string> = {
  owner_only: 'Only the owner can add, rename or retire shops and their lines.',
  last_shop:
    'This is the last shop still trading, so it cannot be retired. Add or reactivate another shop first.',
  holds_stock:
    'This shop still holds stock, so it cannot be retired. Move its stock to another shop or count it down to nothing, under Stock first.',
  shop_retired: 'That shop is retired, so it takes no new lines. Reactivate it first.',
  shop_name_taken: 'There is already a shop with that name. Choose another.',
  line_name_taken: 'This shop already has a line with that name. Choose another.',
  stale:
    'Someone else changed this shop while you had it open, so nothing was saved. Reload the page to see their version, then make your change again.',
  not_found: 'That shop or line is not there any more. Reload the page.',
};

export class ShopRefusedError extends Error {
  readonly reason: ShopRefusal;

  constructor(reason: ShopRefusal) {
    super(SHOP_REFUSAL_MESSAGES[reason]);
    this.name = 'ShopRefusedError';
    this.reason = reason;
  }
}

const REFUSAL_BY_CODE: Record<string, ShopRefusal> = {
  SC027: 'shop_retired',
  SC028: 'last_shop',
  SC029: 'owner_only',
  SC049: 'holds_stock',
};

const REFUSAL_BY_CONSTRAINT: Record<string, ShopRefusal> = {
  shops_name_uq: 'shop_name_taken',
  revenue_lines_shop_key_uq: 'line_name_taken',
};

/** A refusal the database raised, as one the page can explain; anything else as it was. */
async function translated<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const pg = error as { code?: unknown; constraint?: unknown } | null;
    const byCode = typeof pg?.code === 'string' ? REFUSAL_BY_CODE[pg.code] : undefined;
    const byConstraint =
      pg?.code === '23505' && typeof pg.constraint === 'string'
        ? REFUSAL_BY_CONSTRAINT[pg.constraint]
        : undefined;
    const reason = byCode ?? byConstraint;
    if (reason) throw new ShopRefusedError(reason);
    throw error;
  }
}

/** A name as typed, with runs of spaces made one. */
export function tidyName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** Runs one change as the owner, refusing a stale form or a missing row. */
function asOwner<T>(principal: Principal, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return translated(() => withActor(principal, work));
}

/** A shop updated at the version the form was opened at, or the reason it was not. */
async function updateShopRow(
  client: PoolClient,
  id: number,
  version: number,
  set: string,
  values: readonly unknown[],
): Promise<void> {
  const result = await client.query(
    `UPDATE shops SET ${set}, updated_at = now() WHERE id = $1 AND version = $2`,
    [id, version, ...values],
  );
  if (result.rowCount === 1) return;
  const exists = await client.query('SELECT 1 FROM shops WHERE id = $1', [id]);
  throw new ShopRefusedError(exists.rowCount ? 'stale' : 'not_found');
}

/** Adds a shop, trading, wearing the first colour no trading shop wears. */
export async function addShop(principal: Principal, name: string): Promise<number> {
  return asOwner(principal, async (client) => {
    const { rows } = await client.query<{ id: number }>(
      'INSERT INTO shops (name) VALUES ($1) RETURNING id::int',
      [tidyName(name)],
    );
    return rows[0]!.id;
  });
}

/** Renames a shop and sets its colour. Its entries keep pointing at it. */
export async function updateShop(
  principal: Principal,
  id: number,
  version: number,
  input: { readonly name: string; readonly tone: number },
): Promise<void> {
  if (!isShopTone(input.tone)) throw new Error(`Not a shop colour: ${input.tone}`);
  return asOwner(principal, (client) =>
    updateShopRow(client, id, version, 'name = $3, tone = $4', [tidyName(input.name), input.tone]),
  );
}

/**
 * Retires a shop: its history stays, nothing new can be recorded there, and
 * the sessions working in it are asked to choose another (the database clears
 * them in the same transaction).
 */
export async function retireShop(principal: Principal, id: number, version: number) {
  return asOwner(principal, (client) =>
    updateShopRow(client, id, version, 'retired_at = now()', []),
  );
}

/** Lets a retired shop trade again. */
export async function reactivateShop(principal: Principal, id: number, version: number) {
  return asOwner(principal, (client) =>
    updateShopRow(client, id, version, 'retired_at = NULL', []),
  );
}

/** Adds a counter line to a shop, after its other lines. */
export async function addLine(principal: Principal, shopId: number, name: string) {
  const tidy = tidyName(name);
  return asOwner(principal, async (client) => {
    const shop = await client.query('SELECT 1 FROM shops WHERE id = $1', [shopId]);
    if (!shop.rowCount) throw new ShopRefusedError('not_found');
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
       SELECT $1, $2, $3, coalesce(max(sort_order), 0) + 10 FROM revenue_lines WHERE shop_id = $1
       RETURNING id::int`,
      [shopId, tidy, normalizeKey(tidy)],
    );
    return rows[0]!.id;
  });
}

/** A line updated at the version the form was opened at, or the reason it was not. */
async function updateLineRow(
  client: PoolClient,
  id: number,
  version: number,
  set: string,
  values: readonly unknown[],
): Promise<void> {
  const result = await client.query(
    `UPDATE revenue_lines SET ${set}, updated_at = now() WHERE id = $1 AND version = $2`,
    [id, version, ...values],
  );
  if (result.rowCount === 1) return;
  const exists = await client.query('SELECT 1 FROM revenue_lines WHERE id = $1', [id]);
  throw new ShopRefusedError(exists.rowCount ? 'stale' : 'not_found');
}

/**
 * Renames a line. The days that used it show the new name: a line is the same
 * part of the counter under whatever name.
 */
export async function renameLine(principal: Principal, id: number, version: number, name: string) {
  const tidy = tidyName(name);
  return asOwner(principal, (client) =>
    updateLineRow(client, id, version, 'name = $3, normalized_key = $4', [
      tidy,
      normalizeKey(tidy),
    ]),
  );
}

/**
 * Says what sales tax is in a line's takings, or that there is none
 * (migration 0046). Takings are typed with the tax in them, and each day's
 * entry keeps the rate it was taken under, so this changes the days recorded
 * from now on and none before. A rate no longer charged cannot be chosen.
 */
export async function setLineTax(
  principal: Principal,
  id: number,
  version: number,
  taxRateId: number | null,
) {
  return asOwner(principal, async (client) => {
    if (taxRateId !== null) {
      const rate = await client.query(
        `SELECT 1 FROM tax_rates t
          WHERE t.id = $1
            AND (t.is_active OR EXISTS (
                  SELECT 1 FROM revenue_lines l WHERE l.id = $2 AND l.tax_rate_id = t.id))`,
        [taxRateId, id],
      );
      if (!rate.rowCount) throw new ShopRefusedError('not_found');
    }
    // A line with tax in its takings is the business's own sales.
    await updateLineRow(client, id, version, 'tax_rate_id = $3, held_for_others = false', [
      taxRateId,
    ]);
  });
}

/**
 * Says a line's takings are held for others, such as tips for staff
 * (migration 0053): counted in the till, not revenue, and carrying no sales
 * tax. Each day's entry keeps what its line was when it was recorded, so
 * this changes the days recorded from now on and none before.
 */
export async function setLineHeld(principal: Principal, id: number, version: number) {
  return asOwner(principal, (client) =>
    updateLineRow(client, id, version, 'tax_rate_id = NULL, held_for_others = true', []),
  );
}

/**
 * Retires a line, or brings one back. A retired line stays on the days that
 * recorded it, and is not asked for on new ones.
 */
export async function setLineActive(
  principal: Principal,
  id: number,
  version: number,
  active: boolean,
) {
  return asOwner(principal, (client) =>
    updateLineRow(client, id, version, 'is_active = $3', [active]),
  );
}

/**
 * Moves a trading line one place earlier or later among its shop's trading
 * lines, renumbering them so the order is exact. The order is the order the
 * day form asks for them in.
 */
export async function moveLine(principal: Principal, id: number, direction: 'up' | 'down') {
  return asOwner(principal, async (client) => {
    const line = await client.query<{ shop_id: number }>(
      'SELECT shop_id::int FROM revenue_lines WHERE id = $1 AND is_active',
      [id],
    );
    if (!line.rows[0]) throw new ShopRefusedError('not_found');
    const { rows } = await client.query<{ id: number }>(
      `SELECT id::int FROM revenue_lines WHERE shop_id = $1 AND is_active
        ORDER BY sort_order, lower(name), id FOR UPDATE`,
      [line.rows[0].shop_id],
    );
    const order = rows.map((row) => row.id);
    const at = order.indexOf(id);
    const to = direction === 'up' ? at - 1 : at + 1;
    if (to < 0 || to >= order.length) return;
    [order[at], order[to]] = [order[to]!, order[at]!];
    for (const [index, lineId] of order.entries()) {
      await client.query(
        `UPDATE revenue_lines SET sort_order = $2, updated_at = now()
          WHERE id = $1 AND sort_order IS DISTINCT FROM $2`,
        [lineId, (index + 1) * 10],
      );
    }
  });
}
