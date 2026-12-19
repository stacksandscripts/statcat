import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { endPool } from '@/lib/db/end-pool';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { resetServerEnvCache } from '@/lib/env';
import { addBuyer } from '@/lib/revenue/buyers';
import { addInvoice, getInvoice } from '@/lib/revenue/invoices';
import { addCashLoan, addDeferredSale } from '@/lib/revenue/mutations';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { testType, type TestType } from './products';

/**
 * Every feature is free (migration 0034): a freshly migrated install, given
 * nothing but its migrations, records a credit sale, a cash loan and an
 * invoice billed to a buyer. Nothing in the database asks about a licence,
 * and nothing of the licensing that once did is left in the schema.
 *
 * This is a fact about a database nothing else has touched, so it builds its
 * own scratch database. Invented values only.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_free_features_test';
const DATE = '2090-05-06';

let admin: Pool;
let db: Pool;
let owner: Principal;
let shopId: number;
let coffee: TestType;
let productId: number;

function scratch(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${SCRATCH}`;
  return parsed.toString();
}

const key = () => randomUUID();

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  db = new Pool({ connectionString: scratch(OWNER_URL), max: 2 });
  await migrate(drizzle(db), { migrationsFolder: 'drizzle' });

  process.env.DATABASE_URL = scratch(APP_URL);
  process.env.APP_TIMEZONE = 'America/Chicago';
  resetServerEnvCache();

  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ('free-owner@authtest.local', 'owner', 'active')
     RETURNING id`,
  );
  owner = {
    id: rows[0]!.id,
    email: 'free-owner@authtest.local',
    displayName: null,
    role: 'owner',
    status: 'active',
    mustChangePassword: false,
  };
  const shop = await db.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ('Free Fixture') RETURNING id::int AS id`,
  );
  shopId = shop.rows[0]!.id;
  coffee = await testType(owner);
  productId = (
    await addProduct(owner, {
      typeId: coffee.id,
      brandName: 'Invented Brand',
      varietyName: 'Invented Blend',
      costCents: null,
    })
  ).id;
  await receiveStock(owner, shopId, {
    businessDate: DATE,
    productId,
    amount: '100000',
    costCents: null,
    notes: null,
    idempotencyKey: key(),
  });
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  process.env.DATABASE_URL = APP_URL;
  resetServerEnvCache();
  if (db) await endPool(db);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin?.end();
});

describe('a fresh install, with nothing but its migrations', () => {
  it('records a credit sale', async () => {
    await expect(
      addDeferredSale(owner, shopId, {
        businessDate: DATE,
        buyerId: (await addBuyer(owner, shopId, 'Invented Buyer')).id,
        productId,
        sizeId: coffee.sizes.qp!,
        quantity: 1,
        unitPriceCents: 5_000,
        dueDate: null,
        notes: null,
        idempotencyKey: key(),
      }),
    ).resolves.toBeGreaterThan(0);
  });

  it('records a cash loan', async () => {
    await expect(
      addCashLoan(owner, shopId, {
        businessDate: DATE,
        buyerId: (await addBuyer(owner, shopId, 'Invented Borrower')).id,
        principalCents: 20_000,
        interestCents: 0,
        dueDate: null,
        notes: null,
        idempotencyKey: key(),
      }),
    ).resolves.toBeGreaterThan(0);
  });

  it('records an invoice billed to a buyer', async () => {
    const added = await addInvoice(owner, shopId, {
      businessDate: DATE,
      kind: 'credit',
      buyerId: (await addBuyer(owner, shopId, 'Invented Firm')).id,
      dueDate: null,
      notes: null,
      lines: [{ productId, sizeId: coffee.sizes.qp!, quantity: 1, unitPriceCents: 4_000 }],
      idempotencyKey: key(),
    });
    expect((await getInvoice(shopId, added.id))?.kind).toBe('credit');
  });
});

describe('the schema', () => {
  it('holds no licensing tables, functions or triggers', async () => {
    const { rows } = await db.query<{ kind: string; name: string }>(
      `SELECT 'table' AS kind, tablename::text AS name FROM pg_tables
        WHERE schemaname = 'public' AND tablename IN ('licences', 'install_identity')
       UNION ALL
       SELECT 'function', proname::text FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname IN ('licence_payload', 'feature_licensed', 'enforce_feature_licensed',
                          'refuse_row_change')
       UNION ALL
       SELECT 'trigger', tgname::text FROM pg_trigger
        WHERE NOT tgisinternal AND tgname LIKE '%licensed'`,
    );
    expect(rows).toEqual([]);
  });
});
