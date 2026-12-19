import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { countSalesSummary, recordSalesFromCount } from '@/lib/revenue/count-sales';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addProduct, addVariant, receiveStock } from '@/lib/revenue/products';
import { countSalesInput } from '@/lib/revenue/schemas';
import { recordStocktake } from '@/lib/revenue/stocktakes';
import { stocktakeInput } from '@/lib/revenue/schemas';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Sales from a count (migration 0049). A shop counts what is left at the end
 * of the day, and what is gone since the books was sold at the price typed,
 * given away at no price, or damaged. The sales and the damaged stock are
 * written with the count, which the database checks they add up to (SC092).
 * Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2164-01-01';
const TO = '2164-12-31';
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let bottles: TestType;
let coffee: TestType;
const userIds: string[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 2;
  return new Date(Date.UTC(2164, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `count-sales-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
/** A product with stock received on a day: by count, or by weight in grams. */
async function product(
  date: string,
  amount: string,
  type: TestType = bottles,
  costCents: number | null = 3_000,
): Promise<number> {
  counter += 1;
  const { id } = await addProduct(businessOwner, {
    brandName: `Count Sales Brand ${RUN}`,
    varietyName: `Count Sales Name ${RUN}-${counter}`,
    typeId: type.id,
    costCents,
  });
  await receiveStock(admin, shopId, {
    businessDate: date,
    productId: id,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

type Line = {
  productId: number;
  variantId?: number;
  left: string;
  given?: string;
  damaged?: string;
  priceCents?: string;
};

function counted(date: string, lines: Line[], key = randomUUID()) {
  return countSalesInput.parse({
    businessDate: date,
    notes: 'Invented close of the night',
    lines,
    idempotencyKey: key,
  });
}

async function onHand(productId: number, variantId: number | null = null): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT shop_on_hand($1, $2, $3)::text AS amount',
    [shopId, productId, variantId],
  );
  return Number(rows[0]!.amount);
}

async function salesOf(stocktakeId: number) {
  const { rows } = await owner.query<{
    productId: number;
    quantity: number;
    sizeLabel: string;
    sizeAmount: string;
    unitPriceCents: number;
    lineTotalCents: number;
    unitCostCents: number | null;
  }>(
    `SELECT product_id::int AS "productId", quantity, size_label AS "sizeLabel",
            size_amount::text AS "sizeAmount", unit_price_cents::int AS "unitPriceCents",
            line_total_cents::int AS "lineTotalCents", unit_cost_cents::int AS "unitCostCents"
       FROM bulk_sales WHERE stocktake_id = $1 ORDER BY product_id, unit_price_cents DESC`,
    [stocktakeId],
  );
  return rows;
}

async function lineOf(stocktakeId: number, productId: number) {
  const { rows } = await owner.query<{
    expected: string;
    counted: string;
    sold: string;
    given: string;
    damaged: string;
    movementId: number | null;
  }>(
    `SELECT expected_amount::text AS expected, counted_amount::text AS counted,
            sold_amount::text AS sold, given_amount::text AS given,
            damaged_amount::text AS damaged, movement_id AS "movementId"
       FROM stocktake_lines WHERE stocktake_id = $1 AND product_id = $2`,
    [stocktakeId, productId],
  );
  return rows[0];
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  return (error as LedgerRefusalError).reason;
}

async function clear(): Promise<void> {
  const counts = 'SELECT id FROM stocktakes WHERE business_date BETWEEN $1 AND $2';
  const guarded = ['stocktake_lines', 'bulk_sales', 'stock_movements', 'stocktakes'];
  for (const table of guarded) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
  }
  try {
    await owner.query(`DELETE FROM stocktake_lines WHERE stocktake_id IN (${counts})`, [FROM, TO]);
    await owner.query('DELETE FROM bulk_sales WHERE business_date BETWEEN $1 AND $2', [FROM, TO]);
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
         OR (table_name = 'stocktake_lines'
             AND (row_after ->> 'stocktake_id')::bigint NOT IN (SELECT id FROM stocktakes))`,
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
  // Only the owner sets what a product cost.
  businessOwner = await makeUser('owner');
  bottles = await testType(admin, 'count', 'Test Bottle');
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

describe('sales from a count', () => {
  it('sells a night’s fifty bottles at four hundred each, at their cost', async () => {
    const date = nextDate();
    const bottle = await product(date, '50');
    const id = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [{ productId: bottle, left: '0', priceCents: '400' }]),
    );
    expect(await onHand(bottle)).toBe(0);
    expect(await salesOf(id)).toEqual([
      {
        productId: bottle,
        quantity: 50,
        sizeLabel: 'Each',
        sizeAmount: '1.000',
        unitPriceCents: 40_000,
        lineTotalCents: 2_000_000,
        unitCostCents: 3_000,
      },
    ]);
    expect(await lineOf(id, bottle)).toEqual({
      expected: '0.000',
      counted: '0.000',
      sold: '50.000',
      given: '0.000',
      damaged: '0.000',
      movementId: null,
    });
    expect(await countSalesSummary(id)).toEqual({ sales: 1, takingsCents: 2_000_000, given: 0 });
    // The count is kept as one, and says what it settled with.
    const { rows } = await owner.query<{ kind: string; adjustments: number }>(
      `SELECT kind, (SELECT count(*)::int FROM stock_movements WHERE stocktake_id = s.id) AS adjustments
         FROM stocktakes s WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ kind: 'sales', adjustments: 0 });
  });

  it('splits what is gone into sold, given away and damaged', async () => {
    const date = nextDate();
    const bottle = await product(date, '24');
    const id = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [
        { productId: bottle, left: '10', given: '2', damaged: '1', priceCents: '9.00' },
      ]),
    );
    expect(await onHand(bottle)).toBe(10);
    expect(
      (await salesOf(id)).map((sale) => [sale.quantity, sale.unitPriceCents, sale.unitCostCents]),
    ).toEqual([
      [11, 900, 3_000],
      [2, 0, 3_000],
    ]);
    const damaged = await owner.query<{ amount: string; reason: string }>(
      'SELECT amount::text, reason FROM stock_movements WHERE stocktake_id = $1',
      [id],
    );
    expect(damaged.rows).toEqual([{ amount: '-1.000', reason: 'damaged' }]);
    expect(await lineOf(id, bottle)).toMatchObject({
      counted: '10.000',
      expected: '10.000',
      sold: '11.000',
      given: '2.000',
      damaged: '1.000',
    });
    expect(await countSalesSummary(id)).toEqual({ sales: 1, takingsCents: 9_900, given: 1 });
  });

  it('counts the books as they stood at the end of the day, not later', async () => {
    const date = nextDate();
    const bottle = await product(date, '12');
    // A delivery the next morning is not in that night's books.
    await receiveStock(admin, shopId, {
      businessDate: nextDate(),
      productId: bottle,
      amount: '48',
      costCents: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const id = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [{ productId: bottle, left: '5', priceCents: '7' }]),
    );
    expect((await salesOf(id))[0]).toMatchObject({ quantity: 7, unitPriceCents: 700 });
    expect(await onHand(bottle)).toBe(53);
  });

  it('sells goods sold by weight at a price per unit, and leaves a product with nothing gone', async () => {
    const date = nextDate();
    const beans = await product(date, '10000', coffee, null);
    const untouched = await product(date, '6');
    const id = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [
        { productId: beans, left: '9250', priceCents: '0.02' },
        { productId: untouched, left: '6' },
      ]),
    );
    const sales = await salesOf(id);
    expect(sales).toHaveLength(1);
    // 750 g at two cents a gram.
    expect(sales[0]).toMatchObject({
      productId: beans,
      quantity: 1,
      sizeLabel: 'By weight',
      sizeAmount: '750.000',
      lineTotalCents: 1_500,
      unitCostCents: null,
    });
    expect(await lineOf(id, untouched)).toMatchObject({ sold: '0.000', counted: '6.000' });
    expect(await onHand(beans)).toBe(9_250);
  });

  it('counts a product with variants by variant', async () => {
    const date = nextDate();
    counter += 1;
    const { id: tee } = await addProduct(admin, {
      brandName: `Count Sales Brand ${RUN}`,
      varietyName: `Count Sales Tee ${RUN}-${counter}`,
      typeId: bottles.id,
      costCents: 500,
    });
    const small = await addVariant(admin, { productId: tee, label: 'Small' });
    const large = await addVariant(admin, { productId: tee, label: 'Large' });
    for (const variant of [small, large]) {
      await receiveStock(admin, shopId, {
        businessDate: date,
        productId: tee,
        variantId: variant.id,
        amount: '8',
        costCents: null,
        notes: null,
        idempotencyKey: randomUUID(),
      });
    }
    await recordSalesFromCount(
      member,
      shopId,
      counted(date, [
        { productId: tee, variantId: small.id, left: '3', priceCents: '20' },
        { productId: tee, variantId: large.id, left: '8', priceCents: '20' },
      ]),
    );
    expect(await onHand(tee, small.id)).toBe(3);
    expect(await onHand(tee, large.id)).toBe(8);
  });

  it('saves the same form once, however often it is sent', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    const key = randomUUID();
    const first = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [{ productId: bottle, left: '4', priceCents: '5' }], key),
    );
    const again = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [{ productId: bottle, left: '4', priceCents: '5' }], key),
    );
    expect(again).toBe(first);
    expect(await salesOf(first)).toHaveLength(1);
    expect(await onHand(bottle)).toBe(4);
  });

  it('refuses more than the books hold, a sale with no price, and part of a bottle, saving nothing', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    const before = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM stocktakes WHERE business_date = $1',
      [date],
    );
    expect(
      await refusal(
        recordSalesFromCount(
          member,
          shopId,
          counted(date, [{ productId: bottle, left: '8', given: '3', priceCents: '5' }]),
        ),
      ),
    ).toBe('count_more_than_books');
    expect(
      await refusal(
        recordSalesFromCount(member, shopId, counted(date, [{ productId: bottle, left: '8' }])),
      ),
    ).toBe('count_needs_price');
    expect(
      await refusal(
        recordSalesFromCount(
          member,
          shopId,
          counted(date, [{ productId: bottle, left: '8.5', priceCents: '5' }]),
        ),
      ),
    ).toBe('whole_units');
    const after = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM stocktakes WHERE business_date = $1',
      [date],
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    expect(await onHand(bottle)).toBe(10);
  });

  it('keeps a stocktake a stocktake', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    const id = await recordStocktake(
      member,
      shopId,
      stocktakeInput.parse({
        businessDate: date,
        notes: null,
        lines: [{ productId: bottle, counted: '9' }],
        idempotencyKey: randomUUID(),
      }),
    );
    expect(await salesOf(id)).toEqual([]);
    expect(await lineOf(id, bottle)).toMatchObject({ sold: '0.000', given: '0.000' });
  });
});

describe('the database keeps sales from a count true to the count (SC092)', () => {
  /** As the app's role, in a transaction rolled back after. */
  async function inRollback(fn: (c: PoolClient) => Promise<void>): Promise<void> {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE statcat_app');
      await c.query(`SELECT set_config('app.actor_id', $1, true)`, [member.id]);
      await c.query(`SELECT set_config('app.actor_role', 'member', true)`);
      await fn(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }

  async function refused(c: PoolClient, sql: string, params: unknown[]) {
    await c.query('SAVEPOINT attempt');
    await expect(c.query(sql, params)).rejects.toMatchObject({ code: 'SC092' });
    await c.query('ROLLBACK TO SAVEPOINT attempt');
  }

  const head = (kind: string) =>
    `INSERT INTO stocktakes (shop_id, business_date, kind, created_by, updated_by)
     VALUES ($1, $2, '${kind}', $3, $3) RETURNING id::int AS id`;
  const line = `INSERT INTO stocktake_lines
                  (stocktake_id, product_id, expected_amount, counted_amount, sold_amount,
                   given_amount, damaged_amount)
                VALUES ($1, $2, 0, $3::numeric, $4::numeric, 0, 0)`;

  it('refuses a count recorded as sales whose entries do not bring the books to it', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    await inRollback(async (c) => {
      const { rows } = await c.query<{ id: number }>(head('sales'), [shopId, date, member.id]);
      // Nothing was sold, yet four are said to have gone.
      await refused(c, line, [rows[0]!.id, bottle, '6', '4']);
      // And a count of six, with no sales, would leave the books at ten.
      await refused(c, line, [rows[0]!.id, bottle, '6', '0']);
    });
  });

  it('refuses sales or damage on a stocktake, and an entry for another shop or day', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    const sale = `INSERT INTO bulk_sales
                    (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label,
                     size_amount, quantity, unit_price_cents, stocktake_id)
                  SELECT $1, $2::date, p.id, p.brand_id, p.variety_id, $4, 'Each', 1, 1, 100, $5
                    FROM products p WHERE p.id = $3`;
    await inRollback(async (c) => {
      const stocktake = await c.query<{ id: number }>(head('count'), [shopId, date, member.id]);
      await refused(c, sale, [shopId, date, bottle, bottles.sizes.each, stocktake.rows[0]!.id]);
      await refused(c, line, [stocktake.rows[0]!.id, bottle, '10', '1']);
      const sales = await c.query<{ id: number }>(head('sales'), [shopId, date, member.id]);
      await refused(c, sale, [shopId, nextDate(), bottle, bottles.sizes.each, sales.rows[0]!.id]);
    });
  });

  it('refuses an entry written after its product’s line, or moved to another count', async () => {
    const date = nextDate();
    const bottle = await product(date, '10');
    const id = await recordSalesFromCount(
      member,
      shopId,
      counted(date, [{ productId: bottle, left: '7', priceCents: '5' }]),
    );
    await inRollback(async (c) => {
      await refused(
        c,
        `INSERT INTO stock_movements
           (shop_id, business_date, product_id, kind, amount, reason, stocktake_id, notes)
         VALUES ($1, $2, $3, 'adjustment', -1, 'damaged', $4, 'Late')`,
        [shopId, date, bottle, id],
      );
      const other = await c.query<{ id: number }>(head('sales'), [shopId, date, member.id]);
      await refused(c, 'UPDATE bulk_sales SET stocktake_id = $2 WHERE stocktake_id = $1', [
        id,
        other.rows[0]!.id,
      ]);
    });
  });
});
