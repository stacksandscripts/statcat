/**
 * Adding shops, counter lines and expense categories from the command line.
 *
 * A fresh install has none of them. First-run setup at /welcome adds them,
 * and the Shops page after it; these are for the install machine, and for
 * installs set up from the command line: `npm run shop` and
 * `npm run category`. Both run as the schema owner, like
 * `npm run user`; the audit triggers record each row with no acting account,
 * as they do any change made outside the dashboard.
 *
 * Erasable TypeScript with relative imports, so Node can run it by stripping
 * types. Every function takes the pool it writes through.
 */
import type { Pool } from 'pg';
import { normalizeKey } from '../normalize.ts';

/** The longest name a shop or line may have. */
export const MAX_NAME_LENGTH = 60;

/** The longest name a category may have: the Lists page's limit (lib/text-limits.ts). */
export const MAX_CATEGORY_NAME_LENGTH = 200;

export class BusinessAdminError extends Error {}

/** A name as typed, trimmed and checked, or an error saying what is wrong. */
export function cleanName(
  kind: string,
  raw: string | undefined,
  max: number = MAX_NAME_LENGTH,
): string {
  const name = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (name === '') throw new BusinessAdminError(`Give the ${kind} a name.`);
  if (name.length > max) {
    throw new BusinessAdminError(`A ${kind} name can be at most ${max} characters.`);
  }
  return name;
}

export interface ShopRow {
  id: number;
  name: string;
  retired: boolean;
  lines: string[];
}

export async function listShops(pool: Pool): Promise<ShopRow[]> {
  const { rows } = await pool.query<{
    id: string;
    name: string;
    retired: boolean;
    lines: string[] | null;
  }>(
    `SELECT s.id, s.name, s.retired_at IS NOT NULL AS retired,
            array_agg(l.name ORDER BY l.sort_order, l.id)
              FILTER (WHERE l.id IS NOT NULL AND l.is_active) AS lines
       FROM shops s LEFT JOIN revenue_lines l ON l.shop_id = s.id
      GROUP BY s.id ORDER BY s.id`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    retired: row.retired,
    lines: row.lines ?? [],
  }));
}

/** Adds a shop. Refuses a name another shop already has, in any case. */
export async function addShop(pool: Pool, rawName: string | undefined): Promise<number> {
  const name = cleanName('shop', rawName);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialises concurrent adds, so two cannot both see the name as free.
    await client.query('LOCK TABLE shops IN SHARE ROW EXCLUSIVE MODE');
    const taken = await client.query('SELECT 1 FROM shops WHERE lower(name) = lower($1)', [name]);
    if (taken.rowCount) throw new BusinessAdminError(`There is already a shop called ${name}.`);
    const { rows } = await client.query<{ id: string }>(
      'INSERT INTO shops (name) VALUES ($1) RETURNING id',
      [name],
    );
    await client.query('COMMIT');
    return Number(rows[0]!.id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Retires a shop, or lets a retired one trade again. A retired shop keeps its
 * history and takes no new entries; the last trading shop cannot be retired.
 */
export async function setShopRetired(
  pool: Pool,
  rawName: string | undefined,
  retired: boolean,
): Promise<void> {
  const name = cleanName('shop', rawName);
  try {
    const result = await pool.query(
      `UPDATE shops SET retired_at = ${retired ? 'now()' : 'NULL'}, updated_at = now()
        WHERE lower(name) = lower($1) AND (retired_at IS NULL) = $2`,
      [name, retired],
    );
    if (result.rowCount === 1) return;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'SC028') {
      throw new BusinessAdminError(`${name} is the last shop trading, so it cannot be retired.`);
    }
    if ((error as { code?: unknown }).code === 'SC049') {
      throw new BusinessAdminError(
        `${name} still holds stock, so it cannot be retired. Move or count down its stock first.`,
      );
    }
    throw error;
  }
  const exists = await pool.query('SELECT 1 FROM shops WHERE lower(name) = lower($1)', [name]);
  if (!exists.rowCount) throw new BusinessAdminError(`There is no shop called ${name}.`);
  throw new BusinessAdminError(`${name} is already ${retired ? 'retired' : 'trading'}.`);
}

/**
 * Adds a counter line to a shop, after its existing lines. Once a shop has
 * lines, its day's counter figure is their sum.
 */
export async function addLine(
  pool: Pool,
  rawShop: string | undefined,
  rawLine: string | undefined,
): Promise<number> {
  const shopName = cleanName('shop', rawShop);
  const name = cleanName('line', rawLine);
  const shops = await pool.query<{ id: string }>(
    'SELECT id FROM shops WHERE lower(name) = lower($1)',
    [shopName],
  );
  if (shops.rowCount !== 1) throw new BusinessAdminError(`There is no shop called ${shopName}.`);
  const shopId = Number(shops.rows[0]!.id);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
     SELECT $1, $2, $3, coalesce(max(sort_order), 0) + 10 FROM revenue_lines WHERE shop_id = $1
     ON CONFLICT (shop_id, normalized_key) DO NOTHING
     RETURNING id`,
    [shopId, name, normalizeKey(name)],
  );
  if (rows.length === 0) {
    throw new BusinessAdminError(`${shopName} already has a line called ${name}.`);
  }
  return Number(rows[0]!.id);
}

export interface CategoryRow {
  name: string;
  paysStaff: boolean;
  isActive: boolean;
}

export async function listCategories(pool: Pool): Promise<CategoryRow[]> {
  const { rows } = await pool.query<{ name: string; pays_staff: boolean; is_active: boolean }>(
    'SELECT name, pays_staff, is_active FROM expense_categories ORDER BY sort_order, id',
  );
  return rows.map((row) => ({
    name: row.name,
    paysStaff: row.pays_staff,
    isActive: row.is_active,
  }));
}

/**
 * Adds an expense category, after the existing ones. A category that pays
 * staff asks for the person paid on every expense filed under it.
 */
export async function addCategory(
  pool: Pool,
  rawName: string | undefined,
  options: { paysStaff?: boolean } = {},
): Promise<number> {
  const name = cleanName('category', rawName, MAX_CATEGORY_NAME_LENGTH);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO expense_categories (name, normalized_key, sort_order, pays_staff)
     SELECT $1, $2, coalesce(max(sort_order) FILTER (WHERE is_active), 0) + 10, $3
       FROM expense_categories
     ON CONFLICT (normalized_key) DO NOTHING
     RETURNING id`,
    [name, normalizeKey(name), options.paysStaff ?? false],
  );
  if (rows.length === 0)
    throw new BusinessAdminError(`There is already a category called ${name}.`);
  return Number(rows[0]!.id);
}
