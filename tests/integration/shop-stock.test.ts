import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { ClosedPeriodError } from '@/lib/revenue/errors';
import { addBulkSale, correctStockMovement, voidRow } from '@/lib/revenue/mutations';
import {
  addProduct,
  addVariant,
  listProducts,
  listStockMovements,
  receiveStock,
  transferStock,
} from '@/lib/revenue/products';
import { listShops, tradingShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Stock kept per shop, and moved between shops (migration 0010), against a
 * real database. A shop sells only what it has; a transfer takes stock from
 * one shop and gives it to another, leaving the product's total as it was.
 * Every name and figure here is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2185-01-01';

let owner: Pool;
let north: number;
let south: number;
let member: Principal;
let admin: Principal;
let soap: TestType;
const userIds: string[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2185, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

const RUN = randomUUID().slice(0, 8);
let productCounter = 0;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `shop-stock-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

async function newSoap(): Promise<number> {
  productCounter += 1;
  const { id } = await addProduct(member, {
    typeId: soap.id,
    brandName: `Shop Stock Brand ${RUN}`,
    varietyName: `Shop Stock Bar ${RUN}-${productCounter}`,
    costCents: null,
  });
  return id;
}

function receive(
  shopId: number,
  productId: number,
  amount: string,
  variantId: number | null = null,
) {
  return receiveStock(member, shopId, {
    businessDate: nextDate(),
    productId,
    variantId,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

function move(
  from: number,
  to: number,
  productId: number,
  amount: string,
  {
    variantId = null,
    by = member,
    date = nextDate(),
  }: {
    variantId?: number | null;
    by?: Principal;
    date?: string;
  } = {},
) {
  return transferStock(by, from, {
    businessDate: date,
    productId,
    variantId,
    toShopId: to,
    amount,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

function sell(
  shopId: number,
  productId: number,
  quantity: number,
  variantId: number | null = null,
) {
  return addBulkSale(member, shopId, {
    businessDate: nextDate(),
    productId,
    variantId,
    sizeId: soap.sizes.each!,
    quantity,
    unitPriceCents: 500,
    idempotencyKey: randomUUID(),
  });
}

async function onHand(shopId: number, productId: number, variantId: number | null = null) {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT shop_on_hand($1, $2, $3)::text AS amount',
    [shopId, productId, variantId],
  );
  return Number(rows[0]!.amount);
}

async function total(productId: number) {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT product_on_hand($1)::text AS amount',
    [productId],
  );
  return Number(rows[0]!.amount);
}

async function movement(id: number) {
  const { rows } = await owner.query<{ version: number; business_date: string }>(
    'SELECT version, business_date::text FROM stock_movements WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
  for (const table of ['bulk_sales', 'stock_movements']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date >= $1`, [FROM]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE closed_periods DISABLE TRIGGER USER');
  await owner.query('DELETE FROM closed_periods WHERE period_start >= $1', [FROM]);
  await owner.query('ALTER TABLE closed_periods ENABLE TRIGGER USER');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date') >= $1
         OR coalesce(row_after ->> 'period_start', row_before ->> 'period_start') >= $1`,
    [FROM],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  await clear();
  const shops = tradingShops(await listShops());
  if (shops.length < 2) throw new Error('These tests need two trading shops.');
  north = shops[0]!.id;
  south = shops[1]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
  soap = await testType(admin, 'count', 'Test Bar Soap');
});

afterAll(async () => {
  await clear();
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('stock per shop', () => {
  it('belongs to the shop that received it, and another shop cannot sell it', async () => {
    const id = await newSoap();
    await receive(north, id, '10');
    expect(await onHand(north, id)).toBe(10);
    expect(await onHand(south, id)).toBe(0);
    await expect(sell(south, id, 1)).rejects.toMatchObject({ reason: 'insufficient_stock' });
    await sell(north, id, 4);
    expect(await onHand(north, id)).toBe(6);
  });

  it("is listed as the shop's own, with the install's total beside it", async () => {
    const id = await newSoap();
    await receive(north, id, '7');
    await receive(south, id, '2');
    const here = (await listProducts({ shopId: south })).find((p) => p.id === id)!;
    expect(here).toMatchObject({ onHand: 2, onHandAllShops: 9 });
    const everywhere = (await listProducts()).find((p) => p.id === id)!;
    expect(everywhere.onHand).toBe(9);
  });
});

describe('a transfer', () => {
  it('moves stock from one shop to another and leaves the total alone', async () => {
    const id = await newSoap();
    await receive(north, id, '10');
    const transfer = await move(north, south, id, '4');
    expect(await onHand(north, id)).toBe(6);
    expect(await onHand(south, id)).toBe(4);
    expect(await total(id)).toBe(10);
    await sell(south, id, 4);
    expect(await onHand(south, id)).toBe(0);
    const listed = (await listStockMovements({ limit: 500 })).find((row) => row.id === transfer);
    expect(listed).toMatchObject({ kind: 'transfer', shopId: north, toShopId: south });
  });

  it('cannot move more than the shop has, and writes nothing (SC019)', async () => {
    const id = await newSoap();
    await receive(north, id, '3');
    await receive(south, id, '50');
    await expect(move(north, south, id, '4')).rejects.toMatchObject({
      reason: 'insufficient_stock',
    });
    expect(await onHand(north, id)).toBe(3);
    expect(await onHand(south, id)).toBe(50);
  });

  it('is refused to the shop it leaves, by the app and by the database', async () => {
    const id = await newSoap();
    await receive(north, id, '3');
    await expect(move(north, north, id, '1')).rejects.toMatchObject({
      reason: 'transfer_same_shop',
    });
    await expect(
      owner.query(
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, to_shop_id)
         VALUES ($1, $2, $3, 'transfer', 1, $1)`,
        [north, nextDate(), id],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'stock_movements_transfer_shop' });
    await expect(
      owner.query(
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
         VALUES ($1, $2, $3, 'transfer', 1)`,
        [north, nextDate(), id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('moves one variant, and each shop keeps its stock by variant', async () => {
    const id = await newSoap();
    const lavender = (await addVariant(admin, { productId: id, label: 'Lavender' })).id;
    const mint = (await addVariant(admin, { productId: id, label: 'Mint' })).id;
    await receive(north, id, '5', lavender);
    await receive(north, id, '5', mint);
    await move(north, south, id, '2', { variantId: mint });
    expect(await onHand(south, id, mint)).toBe(2);
    expect(await onHand(south, id, lavender)).toBe(0);
    await expect(move(north, south, id, '6', { variantId: lavender })).rejects.toMatchObject({
      reason: 'insufficient_stock',
    });
    await expect(sell(south, id, 1, lavender)).rejects.toMatchObject({
      reason: 'insufficient_stock',
    });
    const listed = (await listProducts({ shopId: south })).find((p) => p.id === id)!;
    expect(listed.variants?.map((v) => [v.label, v.onHand, v.onHandAllShops])).toEqual([
      ['Lavender', 0, 5],
      ['Mint', 2, 5],
    ]);
  });

  it('is corrected and voided from the shop it left, both shops following', async () => {
    const id = await newSoap();
    await receive(north, id, '10');
    const transfer = await move(north, south, id, '4');
    let row = await movement(transfer);
    await correctStockMovement(
      admin,
      north,
      { id: transfer, version: row.version, amount: '6', notes: null },
      row.business_date,
      'Six went',
    );
    expect(await onHand(north, id)).toBe(4);
    expect(await onHand(south, id)).toBe(6);

    // The receiving shop sold some: voiding would leave it below zero.
    await sell(south, id, 3);
    row = await movement(transfer);
    await expect(
      voidRow(admin, north, 'stock_movements', transfer, row.version, 'Never went', FROM),
    ).rejects.toMatchObject({ reason: 'insufficient_stock' });
    // Brought back to what was sold, the rest returns.
    await correctStockMovement(
      admin,
      north,
      { id: transfer, version: row.version, amount: '3', notes: null },
      row.business_date,
      'Three went',
    );
    expect(await onHand(north, id)).toBe(7);
    expect(await onHand(south, id)).toBe(0);
  });

  it('keeps where it went, and an entry keeps its kind (SC036)', async () => {
    const id = await newSoap();
    await receive(north, id, '5');
    const transfer = await move(north, south, id, '1');
    const shops = tradingShops(await listShops());
    const third = shops.find((s) => s.id !== north && s.id !== south);
    if (third) {
      await expect(
        owner.query('UPDATE stock_movements SET to_shop_id = $2 WHERE id = $1', [
          transfer,
          third.id,
        ]),
      ).rejects.toMatchObject({ code: 'SC036' });
    }
    await expect(
      owner.query("UPDATE stock_movements SET kind = 'receipt', to_shop_id = NULL WHERE id = $1", [
        transfer,
      ]),
    ).rejects.toMatchObject({ code: 'SC036' });
  });

  it("is held to the receiving shop's closed periods for staff (SC001)", async () => {
    const id = await newSoap();
    await receive(north, id, '5');
    const date = nextDate();
    await owner.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, note)
       VALUES ($1, $2, $2, 'Shop stock test')`,
      [south, date],
    );
    await expect(move(north, south, id, '1', { date })).rejects.toBeInstanceOf(ClosedPeriodError);
    // For everyone: a closed period is final until it is reopened.
    await expect(move(north, south, id, '1', { date, by: admin })).rejects.toBeInstanceOf(
      ClosedPeriodError,
    );
    expect(await onHand(south, id)).toBe(0);
    // A transfer already there cannot be changed or voided either.
    const open = nextDate();
    const transfer = await move(north, south, id, '1', { date: open });
    await owner.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, note)
       VALUES ($1, $2, $2, 'Shop stock test')`,
      [south, open],
    );
    const row = await movement(transfer);
    await expect(
      voidRow(admin, north, 'stock_movements', transfer, row.version, 'Never went', open),
    ).rejects.toBeInstanceOf(ClosedPeriodError);
    expect(await onHand(south, id)).toBe(1);
  });

  it('leaves no first variant while any shop has stock of the product (SC044)', async () => {
    // One shop above zero and another as far below: nothing in total.
    const id = await newSoap();
    await receive(north, id, '2');
    await owner.query('ALTER TABLE bulk_sales DISABLE TRIGGER bulk_sales_stock');
    try {
      await sell(south, id, 2);
    } finally {
      await owner.query('ALTER TABLE bulk_sales ENABLE TRIGGER bulk_sales_stock');
    }
    expect(await total(id)).toBe(0);
    await expect(addVariant(admin, { productId: id, label: 'Lavender' })).rejects.toMatchObject({
      reason: 'variant_rules',
    });
  });

  it('can fill a shop already below zero, which takes no sale until it is back', async () => {
    // Stock sold in one shop that another received, before stock was kept per
    // shop: written past the check, as the old rows were.
    const id = await newSoap();
    await receive(north, id, '5');
    await owner.query('ALTER TABLE bulk_sales DISABLE TRIGGER bulk_sales_stock');
    try {
      await sell(south, id, 2);
    } finally {
      await owner.query('ALTER TABLE bulk_sales ENABLE TRIGGER bulk_sales_stock');
    }
    expect(await onHand(south, id)).toBe(-2);
    await expect(sell(south, id, 1)).rejects.toMatchObject({ reason: 'insufficient_stock' });
    await move(north, south, id, '3');
    expect(await onHand(south, id)).toBe(1);
    await sell(south, id, 1);
    expect(await total(id)).toBe(2);
  });
});
