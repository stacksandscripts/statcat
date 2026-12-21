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
import {
  readBusinessSettings,
  readSettingsLocks,
  saveBusinessSettings,
  saveFeatures,
  SettingsRefusedError,
} from '@/lib/settings/business';
import { ALL_FEATURES, type Features } from '@/lib/settings/options';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addBulkSale,
  addCashLoan,
  addDeferredPayment,
  addDeferredSale,
  addLoanRepayment,
  addPackReceipt,
  voidRow,
  writeOffCashLoan,
  writeOffDeferredSale,
} from '@/lib/revenue/mutations';
import { receiveStock } from '@/lib/revenue/products';
import { packProduct, stockedProduct, testType, type TestType } from './products';

/**
 * Feature switches. A switched-off feature takes no new
 * entries (SC033) while its old ones can still be corrected; Credit needs
 * Products & stock (SC034); and Credit or Loans cannot be switched off while
 * money is owed on them (SC035).
 *
 * Whether a balance is open is a fact about the whole database, and the
 * shared test database is full of other suites' rows, so this builds its own
 * scratch database, as business-settings.test.ts does. Invented values only.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_features_test';
const DATE = '2090-03-04';

let admin: Pool;
let db: Pool;
let owner: Principal;
let shopId: number;
let weight: TestType;

function scratch(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${SCRATCH}`;
  return parsed.toString();
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `features-${role}@authtest.local`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function choose(features: Partial<Features>): Promise<Features> {
  const { version } = await readBusinessSettings();
  return (await saveFeatures(owner, { ...ALL_FEATURES, ...features }, version)).features;
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SettingsRefusedError);
  return (error as SettingsRefusedError).reason;
}

async function versionOf(table: string, id: number): Promise<number> {
  const { rows } = await db.query<{ version: number }>(
    `SELECT version FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!.version;
}

const key = () => randomUUID();

const pack = async () => {
  const { productId, sizes } = await packProduct(owner, 'Invented Brand', 'Invented Name');
  return addPackReceipt(owner, shopId, {
    businessDate: DATE,
    productId,
    sizeId: sizes.lb!,
    expectedQuantity: 2,
    actualQuantity: 2,
    notes: null,
    idempotencyKey: key(),
  });
};

const bulkSale = (productId: number) =>
  addBulkSale(owner, shopId, {
    businessDate: DATE,
    productId,
    sizeId: weight.sizes.qp!,
    quantity: 1,
    unitPriceCents: 10_000,
    idempotencyKey: key(),
  });

const creditSale = async (productId: number, unitPriceCents = 5_000) =>
  addDeferredSale(owner, shopId, {
    businessDate: DATE,
    buyerId: (await addBuyer(owner, shopId, 'Invented Buyer')).id,
    productId,
    sizeId: weight.sizes.qp!,
    quantity: 1,
    unitPriceCents,
    dueDate: null,
    notes: null,
    idempotencyKey: key(),
  });

const loan = async (principalCents = 20_000) =>
  addCashLoan(owner, shopId, {
    businessDate: DATE,
    buyerId: (await addBuyer(owner, shopId, 'Invented Borrower')).id,
    principalCents,
    interestCents: 0,
    dueDate: null,
    notes: null,
    idempotencyKey: key(),
  });

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  db = new Pool({ connectionString: scratch(OWNER_URL), max: 2 });
  await migrate(drizzle(db), { migrationsFolder: 'drizzle' });

  // The code under test reads DATABASE_URL; point it at the scratch database.
  process.env.DATABASE_URL = scratch(APP_URL);
  process.env.APP_TIMEZONE = 'America/Chicago';
  resetServerEnvCache();

  owner = await makeUser('owner');
  const shop = await db.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ('Features Fixture') RETURNING id::int AS id`,
  );
  shopId = shop.rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  process.env.DATABASE_URL = APP_URL;
  resetServerEnvCache();
  if (db) await endPool(db);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin?.end();
});

describe('before the owner chooses', () => {
  it('reads every feature as on, in the app and in the database', async () => {
    expect((await readBusinessSettings()).features).toEqual(ALL_FEATURES);
    const { rows } = await db.query<Record<string, boolean>>(
      `SELECT feature_enabled('packs') AS packs, feature_enabled('stock') AS stock,
              feature_enabled('credit') AS credit, feature_enabled('loans') AS loans`,
    );
    expect(rows[0]).toEqual(ALL_FEATURES);
  });

  it('asks for the settings to be saved first', async () => {
    expect(await refusal(saveFeatures(owner, ALL_FEATURES, 0))).toBe('not_saved');
  });
});

describe('switching features', () => {
  beforeAll(async () => {
    await saveBusinessSettings(
      owner,
      {
        name: 'Invented Goods Co',
        shortName: null,
        currency: 'USD',
        locale: 'en-US',
        timezone: 'America/Chicago',
        dayEndsHour: 0,
        gramsPerOunce: 28,
        accent: 'sage',
      },
      0,
    );
    weight = await testType(owner);
  });

  it('saves the owner’s choice and reads it back', async () => {
    expect(await choose({ packs: false, loans: false })).toEqual({
      packs: false,
      stock: true,
      credit: true,
      loans: false,
    });
    expect((await readBusinessSettings()).features.packs).toBe(false);
    expect(await choose({})).toEqual(ALL_FEATURES);
  });

  it('refuses Credit without Products & stock (SC034)', async () => {
    const { version } = await readBusinessSettings();
    expect(
      await refusal(saveFeatures(owner, { ...ALL_FEATURES, stock: false, packs: false }, version)),
    ).toBe('needs_stock');
    expect(await choose({ stock: false, credit: false, packs: false })).toMatchObject({
      stock: false,
      credit: false,
    });
    await choose({});
  });

  it('refuses Packs without Products & stock too (SC034): pack receipts name products', async () => {
    const { version } = await readBusinessSettings();
    expect(
      await refusal(saveFeatures(owner, { ...ALL_FEATURES, stock: false, credit: false }, version)),
    ).toBe('needs_stock');
    expect(await choose({ stock: false, credit: false, packs: false })).toMatchObject({
      packs: false,
      stock: false,
    });
    await choose({});
  });

  it('refuses each new entry once its feature is off (SC033), and still lets old ones be voided', async () => {
    const productId = await stockedProduct(owner, shopId, DATE, 'Invented Brand', 'Stocked');
    const packId = await pack();
    const saleId = await bulkSale(productId);
    const creditId = await creditSale(productId);
    await addDeferredPayment(owner, shopId, {
      saleId: creditId,
      businessDate: DATE,
      amountCents: 5_000,
      notes: null,
      idempotencyKey: key(),
    });
    const loanId = await loan();
    await addLoanRepayment(owner, shopId, {
      loanId,
      businessDate: DATE,
      amountCents: 20_000,
      notes: null,
      idempotencyKey: key(),
    });

    // Nothing is owed, so every feature can go.
    await choose({ packs: false, stock: false, credit: false, loans: false });

    const off = { reason: 'feature_off' };
    await expect(pack()).rejects.toMatchObject(off);
    await expect(bulkSale(productId)).rejects.toMatchObject(off);
    await expect(creditSale(productId)).rejects.toMatchObject(off);
    await expect(
      addDeferredPayment(owner, shopId, {
        saleId: creditId,
        businessDate: DATE,
        amountCents: 1,
        notes: null,
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(off);
    await expect(loan()).rejects.toMatchObject(off);
    await expect(
      addLoanRepayment(owner, shopId, {
        loanId,
        businessDate: DATE,
        amountCents: 1,
        notes: null,
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(off);
    await expect(
      receiveStock(owner, shopId, {
        businessDate: DATE,
        productId,
        amount: '10',
        costCents: null,
        notes: null,
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(off);

    // The database itself refuses, whatever the app asks.
    await expect(
      db.query(
        `INSERT INTO pack_receipts (shop_id, business_date, brand_id, variety_id, product_id,
                  size_id, size_label, size_amount, expected_quantity, actual_quantity)
                SELECT shop_id, business_date, brand_id, variety_id, product_id,
                       size_id, size_label, size_amount, 1, 1
                  FROM pack_receipts WHERE id = $1`,
        [packId],
      ),
    ).rejects.toMatchObject({ code: 'SC033' });

    // What was recorded stays, and can still be voided through a correction.
    await voidRow(
      owner,
      shopId,
      'pack_receipts',
      packId,
      await versionOf('pack_receipts', packId),
      'entered twice',
      DATE,
    );
    await voidRow(
      owner,
      shopId,
      'bulk_sales',
      saleId,
      await versionOf('bulk_sales', saleId),
      'entered twice',
      DATE,
    );
    const { rows } = await db.query<{ voided: number }>(
      `SELECT count(*)::int AS voided FROM pack_receipts WHERE id = $1 AND voided_at IS NOT NULL`,
      [packId],
    );
    expect(rows[0]!.voided).toBe(1);

    // On again, entries go through again.
    await choose({});
    await expect(pack()).resolves.toBeGreaterThan(0);
  });

  it('keeps Credit on while a credit sale is owed (SC035)', async () => {
    const productId = await stockedProduct(owner, shopId, DATE, 'Invented Brand', 'Owed');
    const saleId = await creditSale(productId, 7_500);
    expect((await readSettingsLocks()).creditOpen).toBe(true);
    const { version } = await readBusinessSettings();
    expect(await refusal(saveFeatures(owner, { ...ALL_FEATURES, credit: false }, version))).toBe(
      'balance_open',
    );

    await writeOffDeferredSale(
      owner,
      shopId,
      saleId,
      await versionOf('deferred_sales', saleId),
      'moved away',
      DATE,
    );
    expect((await readSettingsLocks()).creditOpen).toBe(false);
    expect(await choose({ credit: false })).toMatchObject({ credit: false });
    await choose({});
  });

  it('keeps Loans on while a loan is owed (SC035)', async () => {
    const loanId = await loan(30_000);
    expect((await readSettingsLocks()).loansOpen).toBe(true);
    const { version } = await readBusinessSettings();
    expect(await refusal(saveFeatures(owner, { ...ALL_FEATURES, loans: false }, version))).toBe(
      'balance_open',
    );

    await writeOffCashLoan(
      owner,
      shopId,
      loanId,
      await versionOf('cash_loans', loanId),
      'never coming back',
      DATE,
    );
    expect((await readSettingsLocks()).loansOpen).toBe(false);
    expect(await choose({ loans: false })).toMatchObject({ loans: false });
  });

  it('audits each change, with who made it', async () => {
    const { rows } = await db.query<{ actor: string; loans: string }>(
      `SELECT actor_id::text AS actor, row_after->>'feature_loans' AS loans
         FROM revenue_audit WHERE table_name = 'business_settings' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]).toEqual({ actor: owner.id, loans: 'false' });
  });
});
