import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addBulkSale,
  addDeferredSale,
  correctBulkSale,
  correctStockMovement,
  voidRow,
} from '@/lib/revenue/mutations';
import {
  addProduct,
  addVariant,
  listProducts,
  adjustStock,
  receiveStock,
  transferStock,
} from '@/lib/revenue/products';
import { listShops, tradingShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * The running total of each shop's stock (migration 0015), against a real
 * database. Every write that changes what a shop has moves its total by the
 * same amount, so the total always equals the history it stands for; pages
 * read the total. Every name and figure here is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2188-01-01';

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
  return new Date(Date.UTC(2188, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

const RUN = randomUUID().slice(0, 8);
let productCounter = 0;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `stock-balances-${randomUUID()}@authtest.local`;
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
    brandName: `Stock Total Brand ${RUN}`,
    varietyName: `Stock Total Bar ${RUN}-${productCounter}`,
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

async function movement(id: number) {
  const { rows } = await owner.query<{ version: number; business_date: string }>(
    'SELECT version, business_date::text FROM stock_movements WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
  for (const table of ['bulk_sales', 'deferred_sales', 'stock_movements']) {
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
  soap = await testType(admin, 'count', 'Test Total Soap');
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

/** The stored total for one shop, product and variant; null if there is no row. */
async function stored(shopId: number, productId: number, variantId: number | null = null) {
  const { rows } = await owner.query<{ on_hand: string }>(
    `SELECT on_hand::text FROM stock_balances
      WHERE shop_id = $1 AND product_id = $2 AND variant_id IS NOT DISTINCT FROM $3`,
    [shopId, productId, variantId],
  );
  return rows[0] ? Number(rows[0].on_hand) : null;
}

/** Totals that disagree with their history, for these products or for every one. */
async function drift(productIds?: number[]) {
  const { rows } = await owner.query(
    `SELECT * FROM stock_balance_drift WHERE $1::bigint[] IS NULL OR product_id = ANY($1)`,
    [productIds ?? null],
  );
  return rows;
}

async function sale(id: number) {
  const { rows } = await owner.query<{ version: number; business_date: string }>(
    'SELECT version, business_date::text FROM bulk_sales WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

describe("a shop's running total", () => {
  it('follows receipts, sales, recounts and credit sales', async () => {
    const id = await newSoap();
    expect(await stored(north, id)).toBeNull();
    await receive(north, id, '10');
    expect(await stored(north, id)).toBe(10);
    await sell(north, id, 3);
    expect(await stored(north, id)).toBe(7);
    await adjustStock(member, north, {
      businessDate: nextDate(),
      productId: id,
      variantId: null,
      amount: '-2',
      reason: 'count',
      notes: 'Two were damaged',
      idempotencyKey: randomUUID(),
    });
    expect(await stored(north, id)).toBe(5);
    const buyerId = (await addBuyer(member, north, `Stock Total Buyer ${RUN}`)).id;
    await addDeferredSale(member, north, {
      businessDate: nextDate(),
      buyerId,
      productId: id,
      variantId: null,
      sizeId: soap.sizes.each!,
      quantity: 4,
      unitPriceCents: 500,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await stored(north, id)).toBe(1);
    expect(await stored(south, id)).toBeNull();
    expect(await drift([id])).toEqual([]);
    const listed = (await listProducts({ shopId: north })).find((p) => p.id === id)!;
    expect(listed).toMatchObject({ onHand: 1, onHandAllShops: 1 });
  });

  it('follows a correction of the amount, the product and the variant, and a void', async () => {
    const plain = await newSoap();
    const other = await newSoap();
    await receive(north, plain, '10');
    await receive(north, other, '10');
    const saleId = await sell(north, plain, 2);
    let row = await sale(saleId);
    const correct = (productId: number, quantity: number, why: string) =>
      correctBulkSale(
        admin,
        north,
        {
          id: saleId,
          version: row.version,
          productId,
          variantId: null,
          sizeId: soap.sizes.each!,
          quantity,
          unitPriceCents: 500,
        },
        row.business_date,
        why,
      );
    await correct(plain, 5, 'Five went');
    expect(await stored(north, plain)).toBe(5);
    row = await sale(saleId);
    await correct(other, 5, 'It was the other bar');
    expect(await stored(north, plain)).toBe(10);
    expect(await stored(north, other)).toBe(5);
    row = await sale(saleId);
    await voidRow(admin, north, 'bulk_sales', saleId, row.version, 'Never sold', row.business_date);
    expect(await stored(north, other)).toBe(10);

    // By variant: the total moves from one to the other.
    const tee = await newSoap();
    const lavender = (await addVariant(admin, { productId: tee, label: 'Lavender' })).id;
    const mint = (await addVariant(admin, { productId: tee, label: 'Mint' })).id;
    await receive(north, tee, '4', lavender);
    await receive(north, tee, '4', mint);
    const variantSale = await sell(north, tee, 1, lavender);
    const before = await sale(variantSale);
    await correctBulkSale(
      admin,
      north,
      {
        id: variantSale,
        version: before.version,
        productId: tee,
        variantId: mint,
        sizeId: soap.sizes.each!,
        quantity: 1,
        unitPriceCents: 500,
      },
      before.business_date,
      'It was the mint',
    );
    expect(await stored(north, tee, lavender)).toBe(4);
    expect(await stored(north, tee, mint)).toBe(3);
    expect(await stored(north, tee)).toBeNull();
    expect(await drift([plain, other, tee])).toEqual([]);
  });

  it('moves with a transfer at both shops, and with its correction and void', async () => {
    const id = await newSoap();
    await receive(north, id, '10');
    const transfer = await move(north, south, id, '4');
    expect([await stored(north, id), await stored(south, id)]).toEqual([6, 4]);
    let row = await movement(transfer);
    await correctStockMovement(
      admin,
      north,
      { id: transfer, version: row.version, amount: '1', notes: null },
      row.business_date,
      'One went',
    );
    expect([await stored(north, id), await stored(south, id)]).toEqual([9, 1]);
    row = await movement(transfer);
    await voidRow(admin, north, 'stock_movements', transfer, row.version, 'Never went', FROM);
    expect([await stored(north, id), await stored(south, id)]).toEqual([10, 0]);
    expect(await drift([id])).toEqual([]);
  });

  it('is left alone by a write that fails, and by one that changes no amount', async () => {
    const id = await newSoap();
    await receive(north, id, '2');
    await expect(sell(north, id, 3)).rejects.toMatchObject({ reason: 'insufficient_stock' });
    expect(await stored(north, id)).toBe(2);
    const saleId = await sell(north, id, 1);
    const row = await sale(saleId);
    await correctBulkSale(
      admin,
      north,
      {
        id: saleId,
        version: row.version,
        productId: id,
        variantId: null,
        sizeId: soap.sizes.each!,
        quantity: 1,
        unitPriceCents: 900,
      },
      row.business_date,
      'Priced wrong',
    );
    expect(await stored(north, id)).toBe(1);
    expect(await drift([id])).toEqual([]);
  });

  it('holds through sales and transfers saved at the same moment', async () => {
    const id = await newSoap();
    await receive(north, id, '100');
    await receive(south, id, '100');
    const results = await Promise.allSettled([
      ...Array.from({ length: 6 }, () => sell(north, id, 1)),
      ...Array.from({ length: 6 }, () => sell(south, id, 1)),
      move(north, south, id, '10'),
      move(south, north, id, '20'),
    ]);
    expect(results.filter((each) => each.status === 'rejected')).toEqual([]);
    expect([await stored(north, id), await stored(south, id)]).toEqual([104, 84]);
    expect(await drift([id])).toEqual([]);
  });

  it("is the database's to write: the app's role can only read it", async () => {
    const app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
    try {
      await app.query('SELECT 1 FROM stock_balances LIMIT 1');
      await expect(
        app.query('UPDATE stock_balances SET on_hand = on_hand + 1'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        app.query('INSERT INTO stock_balances (shop_id, product_id, on_hand) VALUES ($1, $2, 5)', [
          north,
          await newSoap(),
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(app.query('DELETE FROM stock_balances')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await app.end();
    }
  });

  it('agrees with the history for every product in the database', async () => {
    expect(await drift()).toEqual([]);
  });
});
