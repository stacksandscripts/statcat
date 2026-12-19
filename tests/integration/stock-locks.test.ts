import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { addBulkSale } from '@/lib/revenue/mutations';
import { addProduct, addVariant, receiveStock, transferStock } from '@/lib/revenue/products';
import { listShops, tradingShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Sales of one product saved at the same moment (migration 0011), against a
 * real database. Each takes the product's lock in turn: none is refused as a
 * deadlock, and together they still cannot sell more than the shop has.
 * Every name and figure here is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2186-01-01';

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
  return new Date(Date.UTC(2186, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

const RUN = randomUUID().slice(0, 8);
let productCounter = 0;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `stock-locks-${randomUUID()}@authtest.local`;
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
    brandName: `Stock Locks Brand ${RUN}`,
    varietyName: `Stock Locks Bar ${RUN}-${productCounter}`,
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
  soap = await testType(admin, 'count', 'Test Lock Soap');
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

/** How many of these settled each way: "ok", or the refusal's reason or code. */
function tally(results: PromiseSettledResult<unknown>[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const result of results) {
    const key =
      result.status === 'fulfilled'
        ? 'ok'
        : String(
            (result.reason as { reason?: string }).reason ??
              (result.reason as { code?: string }).code ??
              result.reason,
          );
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

const TOGETHER = 8;

describe('sales of one product at the same moment', () => {
  it('are all recorded, none refused as a deadlock', async () => {
    const id = await newSoap();
    await receive(north, id, '1000');
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.allSettled(
        Array.from({ length: TOGETHER }, () => sell(north, id, 1)),
      );
      expect(tally(results)).toEqual({ ok: TOGETHER });
    }
    expect(await onHand(north, id)).toBe(1000 - 5 * TOGETHER);
  });

  it('are all recorded for one variant too', async () => {
    const id = await newSoap();
    const mint = (await addVariant(admin, { productId: id, label: 'Mint' })).id;
    await receive(north, id, '1000', mint);
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.allSettled(
        Array.from({ length: TOGETHER }, () => sell(north, id, 1, mint)),
      );
      expect(tally(results)).toEqual({ ok: TOGETHER });
    }
    expect(await onHand(north, id, mint)).toBe(1000 - 5 * TOGETHER);
  });

  it('never sell more than the shop has between them (SC019)', async () => {
    const id = await newSoap();
    await receive(north, id, '5');
    const results = await Promise.allSettled(
      Array.from({ length: TOGETHER }, () => sell(north, id, 1)),
    );
    expect(tally(results)).toEqual({ ok: 5, insufficient_stock: TOGETHER - 5 });
    expect(await onHand(north, id)).toBe(0);
  });

  it('and a transfer out at the same moment leave the shop at nothing, not below', async () => {
    const id = await newSoap();
    await receive(north, id, '4');
    const results = await Promise.allSettled([
      move(north, south, id, '3'),
      sell(north, id, 1),
      sell(north, id, 1),
      sell(north, id, 1),
    ]);
    expect(results.filter((each) => each.status === 'rejected').length).toBeGreaterThan(0);
    expect(await onHand(north, id)).toBeGreaterThanOrEqual(0);
    expect(await total(id)).toBe(
      4 - results.slice(1).filter((each) => each.status === 'fulfilled').length,
    );
  });
});
