import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getStockAdjustments } from '@/lib/reporting/stock-adjustments';
import { voidRow } from '@/lib/revenue/mutations';
import {
  addProduct,
  addVariant,
  adjustStock,
  receiveStock,
  setProductCost,
} from '@/lib/revenue/products';
import { stocktakeInput } from '@/lib/revenue/schemas';
import { getStocktake, recordStocktake } from '@/lib/revenue/stocktakes';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Stocktakes and adjustment reasons (migration 0030). A count keeps what the
 * books expected as each line is saved and what was counted, and settles a
 * difference with an adjustment whose reason is 'count'; it is fixed once
 * saved. Every adjustment says why, and the reports add them up by reason,
 * at cost for the owner. Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2163-01-01';
const TO = '2163-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let coffee: TestType;
const userIds: string[] = [];
const RUN = randomUUID().slice(0, 8);

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 2;
  return new Date(Date.UTC(2163, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `counts-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
async function product(type: TestType = coffee): Promise<number> {
  counter += 1;
  const { id } = await addProduct(admin, {
    brandName: `Count Brand ${RUN}`,
    varietyName: `Count Name ${RUN}-${counter}`,
    typeId: type.id,
    costCents: null,
  });
  await receiveStock(admin, shopId, {
    businessDate: FROM,
    productId: id,
    amount: '100000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

async function clear(): Promise<void> {
  const guarded = ['stocktake_lines', 'stock_movements', 'stocktakes'];
  for (const table of guarded) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
  }
  try {
    const counts = 'SELECT id FROM stocktakes WHERE business_date BETWEEN $1 AND $2';
    await owner.query(`DELETE FROM stocktake_lines WHERE stocktake_id IN (${counts})`, [FROM, TO]);
    await owner.query('DELETE FROM stock_movements WHERE business_date BETWEEN $1 AND $2', [
      FROM,
      TO,
    ]);
    await owner.query(`DELETE FROM stocktakes WHERE id IN (${counts})`, [FROM, TO]);
  } finally {
    for (const table of guarded) {
      await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
    }
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date')
            BETWEEN $1 AND $2
         OR table_name = 'stocktake_lines'`,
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
  coffee = await testType(admin, 'weight');
});

afterAll(async () => {
  await clear();
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
    try {
      await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
    } finally {
      await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    }
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function onHand(productId: number, variantId: number | null = null): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT shop_on_hand($1, $2, $3)::text AS amount',
    [shopId, productId, variantId],
  );
  return Number(rows[0]!.amount);
}

function count(date: string, lines: { productId: number; variantId?: number; counted: string }[]) {
  return stocktakeInput.parse({
    businessDate: date,
    notes: 'Invented Sunday count',
    lines,
    idempotencyKey: randomUUID(),
  });
}

describe('a stocktake', () => {
  it('keeps what the books said, and brings them to the count', async () => {
    const short = await product();
    const exact = await product();
    const over = await product();
    const date = nextDate();
    const id = await recordStocktake(
      member,
      shopId,
      count(date, [
        { productId: short, counted: '99800' },
        { productId: exact, counted: '100000' },
        { productId: over, counted: '100050.5' },
      ]),
    );
    expect(await onHand(short)).toBe(99_800);
    expect(await onHand(exact)).toBe(100_000);
    expect(await onHand(over)).toBe(100_050.5);

    const { rows } = await owner.query<{ amount: string; reason: string; notes: string }>(
      `SELECT amount::text, reason, notes FROM stock_movements
        WHERE stocktake_id = $1 ORDER BY amount`,
      [id],
    );
    expect(rows).toEqual([
      { amount: '-200.000', reason: 'count', notes: 'Invented Sunday count' },
      { amount: '50.500', reason: 'count', notes: 'Invented Sunday count' },
    ]);
    const saved = (await getStocktake(shopId, id))!;
    expect(saved).toMatchObject({ lineCount: 3, differences: 2 });
    expect(saved.lines.map((line) => [line.expected, line.counted, line.settled])).toEqual([
      [100_000, 99_800, true],
      [100_000, 100_050.5, true],
      [100_000, 100_000, false],
    ]);
  });

  it('counts a product with variants by variant', async () => {
    const tee = await product();
    // The stock received before it had variants is counted down first.
    await adjustStock(member, shopId, {
      businessDate: nextDate(),
      productId: tee,
      variantId: null,
      amount: '-100000',
      reason: 'correction',
      notes: 'Invented: moved into variants',
      idempotencyKey: randomUUID(),
    });
    const red = (await addVariant(admin, { productId: tee, label: `Red ${RUN}` })).id;
    await receiveStock(admin, shopId, {
      businessDate: nextDate(),
      productId: tee,
      variantId: red,
      amount: '500',
      costCents: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    await recordStocktake(
      member,
      shopId,
      count(nextDate(), [{ productId: tee, variantId: red, counted: '480' }]),
    );
    expect(await onHand(tee, red)).toBe(480);
  });

  it('records once, however often the same count is sent', async () => {
    const id = await product();
    const input = count(nextDate(), [{ productId: id, counted: '99000' }]);
    const first = await recordStocktake(member, shopId, input);
    expect(await recordStocktake(member, shopId, input)).toBe(first);
    expect(await onHand(id)).toBe(99_000);
  });

  it('takes no count below nothing, and at least one product', () => {
    expect(
      stocktakeInput.safeParse({
        businessDate: nextDate(),
        lines: [{ productId: 1, counted: '-1' }],
        idempotencyKey: randomUUID(),
      }).success,
    ).toBe(false);
    expect(
      stocktakeInput.safeParse({
        businessDate: nextDate(),
        lines: [],
        idempotencyKey: randomUUID(),
      }).success,
    ).toBe(false);
  });

  it('is fixed once saved, and its adjustments are written only with it (SC068)', async () => {
    const id = await product();
    const countId = await recordStocktake(
      member,
      shopId,
      count(nextDate(), [{ productId: id, counted: '90000' }]),
    );
    const app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
    const client = await app.connect();
    const attempt = async (sql: string, params: unknown[]) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [admin.id]);
      await client.query(`SELECT set_config('app.actor_role', 'admin', true)`);
      const error = await client.query(sql, params).catch((caught: { code?: string }) => caught);
      await client.query('ROLLBACK');
      return (error as { code?: string }).code;
    };
    try {
      expect(
        await attempt(`UPDATE stocktakes SET notes = 'changed' WHERE id = $1`, [countId]),
      ).toBe('SC068');
      expect(
        await attempt('UPDATE stocktake_lines SET counted_amount = 1 WHERE stocktake_id = $1', [
          countId,
        ]),
      ).toBe('SC068');
      expect(
        await attempt('UPDATE stock_movements SET stocktake_id = NULL WHERE stocktake_id = $1', [
          countId,
        ]),
      ).not.toBeUndefined();
      expect(
        await attempt(
          `INSERT INTO stock_movements
             (shop_id, business_date, product_id, kind, amount, reason, notes, stocktake_id)
           VALUES ($1, $2, $3, 'adjustment', 1, 'count', 'x', $4)`,
          [shopId, nextDate(), id, countId],
        ),
      ).toBe('SC068');
    } finally {
      client.release();
      await app.end();
    }
  });

  it('can have an adjustment voided like any other, and says so', async () => {
    const id = await product();
    const date = nextDate();
    const countId = await recordStocktake(
      member,
      shopId,
      count(date, [{ productId: id, counted: '99500' }]),
    );
    const { rows } = await owner.query<{ id: number }>(
      'SELECT id::int FROM stock_movements WHERE stocktake_id = $1',
      [countId],
    );
    await voidRow(admin, shopId, 'stock_movements', rows[0]!.id, 1, 'Invented miscount', date);
    expect(await onHand(id)).toBe(100_000);
    expect((await getStocktake(shopId, countId))!.lines[0]!.settled).toBe(false);
  });
});

describe('adjustments by reason', () => {
  it('add up by why, valued at cost for the owner', async () => {
    const id = await product();
    const uncosted = await product();
    // An invented cost: $20.00 a pound.
    await setProductCost(businessOwner, { id, version: 1, costCents: 20_00 });
    const date = nextDate();
    const adjust = (productId: number, amount: string, reason: 'damaged' | 'found') =>
      adjustStock(member, shopId, {
        businessDate: date,
        productId,
        variantId: null,
        amount,
        reason,
        notes: 'Invented',
        idempotencyKey: randomUUID(),
      });
    await adjust(id, '-448', 'damaged');
    await adjust(id, '-224', 'damaged');
    await adjust(uncosted, '-100', 'damaged');
    await adjust(id, '112', 'found');
    const byReason = await getStockAdjustments(shopId, date, date, {
      withCost: true,
      gramsPerOunce: 28,
    });
    expect(byReason).toEqual([
      { reason: 'damaged', entries: 3, valueCents: -30_00, uncosted: 1 },
      { reason: 'found', entries: 1, valueCents: 5_00, uncosted: 0 },
    ]);
    const withoutCost = await getStockAdjustments(shopId, date, date, {
      withCost: false,
      gramsPerOunce: 28,
    });
    expect(withoutCost.map((each) => each.valueCents)).toEqual([null, null]);
  });
});

describe('a count dated before later entries (review, 2026-12-18)', () => {
  it('is compared with the books as they stood at the end of that day', async () => {
    const id = await product();
    const countDay = nextDate();
    const laterDay = nextDate();
    // After the day counted, some is lost.
    await adjustStock(member, shopId, {
      businessDate: laterDay,
      productId: id,
      variantId: null,
      amount: '-500',
      reason: 'damaged',
      notes: 'Invented: dropped',
      idempotencyKey: randomUUID(),
    });
    // The shelf on the day counted held exactly what was received.
    const countId = await recordStocktake(
      member,
      shopId,
      count(countDay, [{ productId: id, counted: '100000' }]),
    );
    const counted = (await getStocktake(shopId, countId))!;
    expect(counted.lines[0]).toMatchObject({ expected: 100_000, counted: 100_000 });
    expect(counted.differences).toBe(0);
    // The later loss stands: nothing was written to undo it.
    expect(await onHand(id)).toBe(99_500);
  });
});
