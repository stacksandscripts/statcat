import type { Pool } from 'pg';

/**
 * The invented business every test suite works in.
 *
 * A fresh install has no shops, no lines and no categories beyond the system
 * "Bad debt" one: an owner creates them. The suites need some to record
 * against, so they create this one, by name and idempotently, before they
 * start. Every name here is made up for the tests.
 *
 * Two shops, so every spec runs with the shop switcher showing: the first
 * counts one counter figure, the second counts two lines whose sum is its
 * counter figure. Salary is the one category that pays staff.
 */

export const FIRST_SHOP = 'North';
export const SECOND_SHOP = 'South';

/** The second shop's counter lines, in sort order. */
export const SECOND_SHOP_LINES = ['Window', 'Floor'] as const;

export const FIXTURE_CATEGORIES: readonly { name: string; paysStaff?: boolean }[] = [
  { name: 'Supplies' },
  { name: 'Salary', paysStaff: true },
  { name: 'Premises' },
  { name: 'Power' },
  { name: 'Sundries' },
  { name: 'Delivery' },
  { name: 'Software' },
  { name: 'Packaging' },
  { name: 'Fuel' },
];

/**
 * Creates the fixture business if it is not there. Safe to run on every start.
 * Takes a pool on the schema owner's role, against a test database only: the
 * callers check that before connecting.
 */
export async function ensureFixtureBusiness(pool: Pool): Promise<void> {
  for (const name of [FIRST_SHOP, SECOND_SHOP]) {
    await pool.query(
      `INSERT INTO shops (name)
       SELECT $1
        WHERE NOT EXISTS (SELECT 1 FROM shops WHERE name = $1)`,
      [name],
    );
  }

  for (const [index, name] of SECOND_SHOP_LINES.entries()) {
    await pool.query(
      `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
       SELECT min(id), $1, lower($1), $2 FROM shops WHERE name = $3
       ON CONFLICT (shop_id, normalized_key) DO NOTHING`,
      [name, (index + 1) * 10, SECOND_SHOP],
    );
  }

  for (const [index, { name, paysStaff = false }] of FIXTURE_CATEGORIES.entries()) {
    await pool.query(
      `INSERT INTO expense_categories (name, normalized_key, sort_order, pays_staff)
       VALUES ($1, lower($1), $2, $3)
       ON CONFLICT (normalized_key) DO NOTHING`,
      [name, (index + 1) * 10, paysStaff],
    );
  }
}
