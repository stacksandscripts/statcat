import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { AuthorizationError, type Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getTaxCollected } from '@/lib/reporting/queries';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addBulkSale, correctBulkSale } from '@/lib/revenue/mutations';
import {
  addProduct,
  listProductTypes,
  receiveStock,
  setProductTypeTax,
} from '@/lib/revenue/products';
import { getDay } from '@/lib/revenue/queries';
import { addSaleReturn } from '@/lib/revenue/returns';
import { bulkSaleInput, correctBulkSaleInput, saleReturnInput } from '@/lib/revenue/schemas';
import { addTaxRate, updateTaxRate, type TaxRate } from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Sales tax on product sales off an invoice (migration 0050).
 *
 * The owner says which tax a product type charges. Each sale off an invoice
 * takes that tax when it is written and keeps it: added on top of the price,
 * or, where the business's prices include tax, taken out of it. The line
 * total stays the revenue, before tax, and the tax is reported as collected.
 * Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2173-01-01';
const TO = '2173-12-31';
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let taxedType: TestType;
let plainType: TestType;
let eight: TaxRate;
const userIds: string[] = [];
const rateIds: number[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2173, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `sale-tax-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
async function product(type: TestType): Promise<number> {
  counter += 1;
  const { id } = await addProduct(admin, {
    brandName: `Tax Brand ${RUN}`,
    varietyName: `Tax Name ${RUN}-${counter}`,
    typeId: type.id,
    costCents: null,
  });
  await receiveStock(admin, shopId, {
    businessDate: FROM,
    productId: id,
    amount: '1000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

async function typeVersion(id: number): Promise<number> {
  const types = await listProductTypes({ active: false });
  return types.find((type) => type.id === id)!.version;
}

async function setTax(type: TestType, taxRateId: number | null, as = businessOwner) {
  await setProductTypeTax(as, type.id, await typeVersion(type.id), taxRateId);
}

function sell(type: TestType, productId: number, date: string, quantity: string, price: string) {
  return addBulkSale(
    member,
    shopId,
    bulkSaleInput.parse({
      businessDate: date,
      productId,
      sizeId: type.sizes.each!,
      quantity,
      unitPriceCents: price,
      discount: '',
      idempotencyKey: randomUUID(),
    }),
  );
}

async function sale(id: number) {
  const { rows } = await owner.query<{
    total: number;
    tax: number;
    name: string | null;
    percent: number;
    included: boolean;
  }>(
    `SELECT line_total_cents::int AS total, tax_cents::int AS tax, tax_name AS name,
            tax_percent::float8 AS percent, tax_included AS included
       FROM bulk_sales WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof LedgerRefusalError) return error.reason;
    return (error as { code?: string }).code ?? String(error);
  }
  return 'no refusal';
}

async function clear(): Promise<void> {
  await owner.query('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_delete');
  await owner.query('ALTER TABLE sale_returns DISABLE TRIGGER sale_returns_no_delete');
  try {
    await owner.query(
      `DELETE FROM stock_movements WHERE sale_return_id IN
         (SELECT id FROM sale_returns WHERE business_date BETWEEN $1 AND $2)`,
      [FROM, TO],
    );
    await owner.query('DELETE FROM sale_returns WHERE business_date BETWEEN $1 AND $2', [FROM, TO]);
  } finally {
    await owner.query('ALTER TABLE sale_returns ENABLE TRIGGER sale_returns_no_delete');
    await owner.query('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_delete');
  }
  for (const table of ['bulk_sales', 'stock_movements']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date BETWEEN $1 AND $2`, [FROM, TO]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date')
            BETWEEN $1 AND $2`,
    [FROM, TO],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  await clear();
  shopId = (await listShops())[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
  businessOwner = await makeUser('owner');
  taxedType = await testType(admin, 'count', `Taxed Goods ${RUN}`);
  plainType = await testType(admin, 'count', `Untaxed Goods ${RUN}`);
  eight = await addTaxRate(businessOwner, { name: `Sale tax ${RUN}`, percent: '8.25' });
  rateIds.push(eight.id);
  await setTax(taxedType, eight.id);
});

afterAll(async () => {
  await clear();
  // The test types stay, like every test type; their tax goes before the rate.
  await owner.query('UPDATE product_types SET tax_rate_id = NULL WHERE tax_rate_id = ANY($1)', [
    rateIds,
  ]);
  await owner.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
  try {
    await owner.query('DELETE FROM tax_rates WHERE id = ANY($1::bigint[])', [rateIds]);
  } finally {
    await owner.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
  }
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('a product sale off an invoice', () => {
  it('adds its type’s tax on top, and keeps the line total as the revenue', async () => {
    const id = await product(taxedType);
    const saleId = await sell(taxedType, id, nextDate(), '3', '10.00');
    // 8.25% of $30.00 is 247.5 cents, rounded half up.
    expect(await sale(saleId)).toEqual({
      total: 30_00,
      tax: 2_48,
      name: `Sale tax ${RUN}`,
      percent: 8.25,
      included: false,
    });
  });

  it('carries no tax when its type charges none', async () => {
    const id = await product(plainType);
    const saleId = await sell(plainType, id, nextDate(), '2', '5.00');
    expect(await sale(saleId)).toMatchObject({ total: 10_00, tax: 0, name: null, percent: 0 });
  });

  it('keeps the rate it was made under when the type’s tax or the rate changes', async () => {
    const id = await product(taxedType);
    const date = nextDate();
    const saleId = await sell(taxedType, id, date, '1', '20.00');
    const later = await addTaxRate(businessOwner, { name: `Later tax ${RUN}`, percent: '5' });
    rateIds.push(later.id);
    await setTax(taxedType, later.id);
    try {
      await correctBulkSale(
        admin,
        shopId,
        correctBulkSaleInput.parse({
          id: saleId,
          version: 1,
          productId: id,
          sizeId: taxedType.sizes.each!,
          quantity: '2',
          unitPriceCents: '20.00',
        }),
        date,
        'Invented recount',
      );
      // The corrected amounts, at the rate the sale was first written under.
      expect(await sale(saleId)).toMatchObject({
        total: 40_00,
        tax: 3_30,
        name: `Sale tax ${RUN}`,
        percent: 8.25,
      });
      // A new sale takes the type's new tax.
      const next = await sell(taxedType, id, date, '1', '20.00');
      expect(await sale(next)).toMatchObject({ tax: 1_00, name: `Later tax ${RUN}` });
    } finally {
      await setTax(taxedType, eight.id);
    }
  });

  it('takes the tax out of the price where the business’s prices include it', async () => {
    const id = await product(taxedType);
    const date = nextDate();
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [businessOwner.id]);
      await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
      await client.query(
        `INSERT INTO business_settings (id, name, timezone, prices_include_tax)
         VALUES (1, 'Invented Goods Co', 'UTC', true)
         ON CONFLICT (id) DO UPDATE SET prices_include_tax = true`,
      );
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id,
                                 size_id, size_label, size_amount, quantity, unit_price_cents,
                                 created_by, updated_by)
         SELECT $1, $2, p.id, p.brand_id, p.variety_id, $4, 'Each', 1, 2, 10825, $3, $3
           FROM products p WHERE p.id = $5
         RETURNING id`,
        [shopId, date, businessOwner.id, taxedType.sizes.each!, id],
      );
      const { rows: line } = await client.query<{
        total: number;
        tax: number;
        included: boolean;
      }>(
        `SELECT line_total_cents::int AS total, tax_cents::int AS tax, tax_included AS included
           FROM bulk_sales WHERE id = $1`,
        [rows[0]!.id],
      );
      // 2 × $108.25 is $216.50 with tax in it: $200.00 and $16.50 of tax.
      expect(line[0]).toEqual({ total: 200_00, tax: 16_50, included: true });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('cannot be given a tax by the app, nor have its tax taken off', async () => {
    const id = await product(plainType);
    const saleId = await sell(plainType, id, nextDate(), '1', '9.00');
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [businessOwner.id]);
      await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
      await client.query(
        `UPDATE bulk_sales SET tax_name = 'Made up', tax_percent = 50, tax_included = true
          WHERE id = $1`,
        [saleId],
      );
      const { rows } = await client.query<{ tax: number; name: string | null }>(
        'SELECT tax_cents::int AS tax, tax_name AS name FROM bulk_sales WHERE id = $1',
        [saleId],
      );
      expect(rows[0]).toEqual({ tax: 0, name: null });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('the tax collected', () => {
  it('counts the tax on product sales off an invoice, less what cash refunds paid back', async () => {
    const id = await product(taxedType);
    const date = nextDate();
    const saleId = await sell(taxedType, id, date, '4', '25.00');
    // 8.25% of $100.00.
    expect(await getTaxCollected(shopId, date, date)).toEqual([
      { name: `Sale tax ${RUN}`, percent: 8.25, cents: 8_25 },
    ]);
    // One of four back for cash: a quarter of the tax goes back with it.
    await addSaleReturn(
      member,
      shopId,
      saleReturnInput.parse({
        saleKind: 'bulk',
        saleId,
        businessDate: date,
        quantity: '1',
        refundMethod: 'cash',
        restock: true,
        reason: 'Invented: wrong colour',
        idempotencyKey: randomUUID(),
      }),
    );
    expect(await getTaxCollected(shopId, date, date)).toEqual([
      { name: `Sale tax ${RUN}`, percent: 8.25, cents: 6_19 },
    ]);
  });

  it('shows the day’s product sales before tax, with each line’s tax', async () => {
    const id = await product(taxedType);
    const date = nextDate();
    await sell(taxedType, id, date, '2', '50.00');
    const day = await getDay(shopId, date);
    expect(day.bulkRevenueCents).toBe(100_00);
    expect(day.bulkSales[0]).toMatchObject({
      lineTotalCents: 100_00,
      taxCents: 8_25,
      taxName: `Sale tax ${RUN}`,
      taxIncluded: false,
    });
  });
});

describe('who chooses a type’s tax', () => {
  it('is the owner alone, from the rates charged now', async () => {
    await expect(setTax(taxedType, eight.id, admin)).rejects.toBeInstanceOf(AuthorizationError);
    const off = await addTaxRate(businessOwner, { name: `Retired tax ${RUN}`, percent: '3' });
    rateIds.push(off.id);
    await updateTaxRate(businessOwner, off.id, off.version, {
      name: off.name,
      percent: '3',
      isActive: false,
    });
    expect(await refusal(setTax(plainType, off.id))).toBe('tax_rate_unknown');
  });
});
