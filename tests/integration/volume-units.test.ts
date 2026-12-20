import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addBulkSale } from '@/lib/revenue/mutations';
import {
  addProduct,
  addProductSize,
  addProductType,
  listProducts,
  listProductTypes,
  receiveStock,
  setProductPrices,
} from '@/lib/revenue/products';
import { bulkSaleInput, productTypeInput } from '@/lib/revenue/schemas';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';

/**
 * Products measured by volume (migration 0052): stock kept in millilitres,
 * shown and costed in millilitres, litres or US fluid ounces, sold in sizes
 * or by the amount poured, as a weight type's are by grams. Every name and
 * figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2174-01-01';
const TO = '2174-12-31';
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
const userIds: string[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2174, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `volume-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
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

async function typeNamed(id: number) {
  return (await listProductTypes({ active: false })).find((type) => type.id === id)!;
}

let counter = 0;
/** A product of `typeId`, with `amount` (in the type's unit) received. */
async function product(typeId: number, amount: string, costCents: number | null = null) {
  counter += 1;
  // Cost is the owner's to see and set.
  const { id } = await addProduct(costCents === null ? admin : businessOwner, {
    brandName: `Volume Brand ${RUN}`,
    varietyName: `Volume Name ${RUN}-${counter}`,
    typeId,
    costCents,
  });
  await receiveStock(admin, shopId, {
    businessDate: FROM,
    productId: id,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

async function onHand(productId: number): Promise<number> {
  const products = await listProducts({ active: false, shopId });
  return products.find((each) => each.id === productId)!.onHand;
}

function pour(productId: number, amount: string, pricePerUnit: string) {
  return addBulkSale(
    member,
    shopId,
    bulkSaleInput.parse({
      businessDate: nextDate(),
      productId,
      sizeId: 'weight',
      weight: amount,
      pricePerUnitCents: pricePerUnit,
      discount: '',
      idempotencyKey: randomUUID(),
    }),
  );
}

async function line(id: number) {
  const { rows } = await owner.query<{
    label: string;
    amount: string;
    unit: string | null;
    price: number;
    cost: number | null;
  }>(
    `SELECT size_label AS label, size_amount::text AS amount, price_unit AS unit,
            unit_price_cents::int AS price, unit_cost_cents::int AS cost
       FROM bulk_sales WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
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
});

afterAll(async () => {
  await clear();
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

describe('a product type measured by volume', () => {
  it('is millilitres costed per litre when no units are given', async () => {
    const { id } = await addProductType(
      admin,
      productTypeInput.parse({ name: `Olive oil ${RUN}`, unitKind: 'volume' }),
    );
    const type = await typeNamed(id);
    expect(type).toMatchObject({ unitKind: 'volume', measureUnit: 'ml', costUnit: 'l' });
  });

  it('keeps stock in millilitres, sells a bottle, and costs it per litre', async () => {
    const { id: typeId } = await addProductType(
      admin,
      productTypeInput.parse({
        name: `Spirits ${RUN}`,
        unitKind: 'volume',
        measureUnit: 'l',
        costUnit: 'l',
      }),
    );
    const bottle = await addProductSize(admin, { typeId, label: 'Bottle', amount: '0.75' });
    // $20.00 a litre, 4.5 litres received.
    const productId = await product(typeId, '4.5', 20_00);
    expect(await onHand(productId)).toBe(4500);

    const saleId = await addBulkSale(
      member,
      shopId,
      bulkSaleInput.parse({
        businessDate: nextDate(),
        productId,
        sizeId: String(bottle.id),
        quantity: '2',
        unitPriceCents: '30.00',
        discount: '',
        idempotencyKey: randomUUID(),
      }),
    );
    expect(await line(saleId)).toMatchObject({ label: 'Bottle', amount: '750.000', cost: 15_00 });
    expect(await onHand(productId)).toBe(3000);
  });

  it('sells by the amount poured, in fluid ounces, priced per fluid ounce', async () => {
    const { id: typeId } = await addProductType(
      admin,
      productTypeInput.parse({
        name: `Pours ${RUN}`,
        unitKind: 'volume',
        measureUnit: 'floz',
        costUnit: 'l',
      }),
    );
    // 50.8 fl oz at 29.57 ml each is 1,502.156 ml.
    const productId = await product(typeId, '50.8');
    expect(await onHand(productId)).toBeCloseTo(1502.156, 3);

    // 1.5 fl oz at $4.00 a fluid ounce is $6.00, and 44.355 ml leaves stock.
    const saleId = await pour(productId, '1.5', '4.00');
    expect(await line(saleId)).toMatchObject({
      label: 'By volume',
      amount: '44.355',
      unit: 'floz',
      price: 6_00,
    });
    expect(await onHand(productId)).toBeCloseTo(1457.801, 3);
  });

  it('refuses an amount with more decimals than its unit takes', async () => {
    const { id: typeId } = await addProductType(
      admin,
      productTypeInput.parse({
        name: `Tinctures ${RUN}`,
        unitKind: 'volume',
        measureUnit: 'floz',
        costUnit: 'floz',
      }),
    );
    const productId = await product(typeId, '10');
    expect(await refusal(pour(productId, '1.55', '2.00'))).toBe('unit_precision');
  });

  it('takes a saved price per unit of its measure', async () => {
    const { id: typeId } = await addProductType(
      admin,
      productTypeInput.parse({ name: `Syrups ${RUN}`, unitKind: 'volume' }),
    );
    const productId = await product(typeId, '1000');
    await setProductPrices(admin, {
      productId,
      prices: [{ sizeId: null, priceCents: 5, version: null }],
    });
    const listed = (await listProducts({ active: false, shopId })).find((p) => p.id === productId)!;
    expect(listed.prices).toEqual([expect.objectContaining({ sizeId: null, priceCents: 5 })]);
  });
});

describe('the database keeps weight and volume apart', () => {
  it('refuses a volume type in units of weight, and a weight type in units of volume', async () => {
    expect(
      productTypeInput.safeParse({ name: 'Oil', unitKind: 'volume', measureUnit: 'kg' }).success,
    ).toBe(false);
    expect(
      await refusal(
        owner.query(
          `INSERT INTO product_types (name, normalized_key, unit_kind, measure_unit, cost_unit)
           VALUES ($1, $2, 'volume', 'kg', 'l')`,
          [`Wrong ${RUN}`, `wrong ${RUN}`],
        ),
      ),
    ).toBe('23514');
    expect(
      await refusal(
        owner.query(
          `INSERT INTO product_types (name, normalized_key, unit_kind, measure_unit, cost_unit)
           VALUES ($1, $2, 'weight', 'g', 'floz')`,
          [`Wrong too ${RUN}`, `wrong too ${RUN}`],
        ),
      ),
    ).toBe('23514');
  });

  it('refuses a sale of a volume type priced per a unit of weight (SC094)', async () => {
    const { id: typeId } = await addProductType(
      admin,
      productTypeInput.parse({ name: `Vinegar ${RUN}`, unitKind: 'volume' }),
    );
    const productId = await product(typeId, '500');
    const saleId = await pour(productId, '10', '0.10');
    expect(await line(saleId)).toMatchObject({ unit: 'ml', price: 1_00 });
    expect(
      await refusal(owner.query(`UPDATE bulk_sales SET price_unit = 'kg' WHERE id = $1`, [saleId])),
    ).toBe('SC094');
  });
});
