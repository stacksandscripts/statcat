import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { endPool } from '@/lib/db/end-pool';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readdirSync } from 'node:fs';
import process from 'node:process';

/**
 * A fresh install starts empty.
 *
 * Statcat is installed for many customers, so migrating a new database must
 * create the schema and nothing that belongs to any one business: no shops,
 * no counter lines, no accounts, no reference lists. The only row shipped is
 * the inactive, system "Bad debt" expense category, which a loan write-off
 * files its loss under.
 *
 * This builds its own scratch database rather than reading the shared test
 * database, which other suites fill with invented rows.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const SCRATCH = 'statcat_fresh_install_test';

let admin: Pool;
let db: Pool;

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const url = new URL(OWNER_URL);
  url.pathname = `/${SCRATCH}`;
  db = new Pool({ connectionString: url.toString(), max: 1 });
  await migrate(drizzle(db), { migrationsFolder: 'drizzle' });
}, 120_000);

afterAll(async () => {
  if (db) await endPool(db);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin?.end();
});

const count = async (table: string): Promise<number> => {
  const { rows } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
  return Number(rows[0]!.n);
};

describe('a fresh install', () => {
  it('starts from the baseline migration and applies each one after it', async () => {
    const files = readdirSync('drizzle')
      .filter((file) => file.endsWith('.sql'))
      .sort();
    expect(files[0]).toMatch(/^0000_/);
    expect(await count('drizzle.__drizzle_migrations')).toBe(files.length);
  });

  it('has no shops, lines or accounts', async () => {
    expect(await count('shops')).toBe(0);
    expect(await count('revenue_lines')).toBe(0);
    expect(await count('app_users')).toBe(0);
    expect(await count('sessions')).toBe(0);
  });

  it('has no reference lists', async () => {
    // Product types too: each business says what it sells.
    for (const table of [
      'brands',
      'varieties',
      'buyers',
      'staff',
      'payees',
      'product_types',
      'product_sizes',
      'products',
    ]) {
      expect(await count(table), table).toBe(0);
    }
  });

  it('has no business entries', async () => {
    for (const table of [
      'daily_revenue',
      'counter_revenue_lines',
      'expenses',
      'bulk_sales',
      'deferred_sales',
      'cash_loans',
      'stock_movements',
      'pack_receipts',
    ]) {
      expect(await count(table), table).toBe(0);
    }
  });

  it('ships only the inactive system bad debt category', async () => {
    const { rows } = await db.query<{ normalized_key: string; is_active: boolean }>(
      'SELECT normalized_key, is_active FROM expense_categories ORDER BY id',
    );
    expect(rows).toEqual([{ normalized_key: 'bad debt', is_active: false }]);
  });
});
