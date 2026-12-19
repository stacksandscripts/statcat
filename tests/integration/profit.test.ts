import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import {
  getCategoryStock,
  setCategoryBuysStock,
  setCategoryOutsideProfit,
} from '@/lib/revenue/stock-categories';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Profit and loss (migration 0031), against its own shop so every total is
 * exactly the fixture's. Cost of goods sold is stock at the start, plus what
 * the stock categories bought, less stock at the end, valued at cost. Every
 * name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const GPO = { gramsPerOunce: 28 as const };

let owner: Pool;
let shopId: number;
let typeId: number;
let eachId: number;
let stockCategory: number;
let rentCategory: number;
let staffCategory: number;
const userIds: string[] = [];
let businessOwner: Principal;
let admin: Principal;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `profit-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

async function category(name: string, extra = ''): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO expense_categories (name, normalized_key${extra ? ', ' + extra : ''})
     VALUES ($1, lower($1)${extra ? ', true' : ''}) RETURNING id::int`,
    [name],
  );
  return rows[0]!.id;
}

let productCounter = 0;
async function product(costCents: number | null): Promise<number> {
  productCounter += 1;
  const brand = await owner.query<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ($1, lower($1))
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name RETURNING id::int`,
    [`Profit Brand ${RUN}`],
  );
  const variety = await owner.query<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, lower($1))
     RETURNING id::int`,
    [`Profit Name ${RUN}-${productCounter}`],
  );
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
     VALUES ($1, $2, $3, $4) RETURNING id::int`,
    [typeId, brand.rows[0]!.id, variety.rows[0]!.id, costCents],
  );
  return rows[0]!.id;
}

async function receive(productId: number, date: string, amount: number): Promise<void> {
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, $2, $3, 'receipt', $4)`,
    [shopId, date, productId, amount],
  );
}

async function sell(productId: number, date: string, quantity: number, unitCents: number) {
  await owner.query(
    `INSERT INTO bulk_sales
       (shop_id, business_date, product_id, size_id, size_label, size_amount, quantity,
        unit_price_cents)
     VALUES ($1, $2, $3, $4, 'Each', 1, $5, $6)`,
    [shopId, date, productId, eachId, quantity, unitCents],
  );
}

async function expense(categoryId: number, date: string, cents: number): Promise<void> {
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [shopId, date, cents, categoryId, await testPayee(owner, categoryId)],
  );
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = await owner.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id::int`,
    [`Profit Fixture ${RUN}`],
  );
  shopId = shop.rows[0]!.id;
  const type = await owner.query<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ($1, lower($1), 'count') RETURNING id::int`,
    [`Profit Soap ${RUN}`],
  );
  typeId = type.rows[0]!.id;
  const each = await owner.query<{ id: number }>(
    `SELECT id::int FROM product_sizes WHERE product_type_id = $1 ORDER BY id LIMIT 1`,
    [typeId],
  );
  eachId =
    each.rows[0]?.id ??
    (
      await owner.query<{ id: number }>(
        `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
         VALUES ($1, 'Each', 'each', 1) RETURNING id::int`,
        [typeId],
      )
    ).rows[0]!.id;
  stockCategory = await category(`Profit Probe Stock ${RUN}`, 'buys_stock');
  rentCategory = await category(`Profit Probe Rent ${RUN}`);
  staffCategory = await category(`Profit Probe Wages ${RUN}`, 'pays_staff');
  businessOwner = await makeUser('owner');
  admin = await makeUser('admin');
});

afterAll(async () => {
  for (const table of [
    'daily_revenue',
    'sale_returns',
    'deferred_payments',
    'deferred_sales',
    'expenses',
    'supplier_bills',
    'bulk_sales',
    'stock_movements',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [shopId]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text
         OR (table_name = 'expense_categories'
             AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Profit Probe %')`,
    [shopId],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM stock_balances WHERE shop_id = $1', [shopId]);
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Profit Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Profit Probe %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  if (userIds.length) {
    // The test's owner may be the only active one left, which the database
    // otherwise refuses to remove.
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

describe('profit and loss', () => {
  it('works out cost of goods from stock at the start, stock bought and stock at the end', async () => {
    const soap = await product(200);
    const uncosted = await product(null);
    // Before the range: ten bars, so the range opens with 10 x 2.00 at cost.
    await receive(soap, '2164-01-05', 10);
    await receive(uncosted, '2164-01-05', 3);
    // In February: five more bought for 10.00, four sold for 5.00 each, a
    // counter day of 30.00 and the rent.
    await receive(soap, '2164-02-03', 5);
    await expense(stockCategory, '2164-02-03', 1000);
    await sell(soap, '2164-02-10', 4, 500);
    await owner.query(
      `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, $2, $3)`,
      [shopId, '2164-02-11', 3000],
    );
    await expense(rentCategory, '2164-02-12', 700);
    // After the range, so in no figure.
    await sell(soap, '2164-03-02', 1, 500);

    const pl = await getProfitAndLoss(shopId, '2164-02-01', '2164-02-29', GPO);
    expect(pl).toMatchObject({
      counterCents: 3000,
      productSalesCents: 2000,
      revenueCents: 5000,
      openingStock: { cents: 2000, uncosted: 1, belowZero: 0 },
      purchasesCents: 1000,
      // 10 + 5 - 4 = 11 bars.
      closingStock: { cents: 2200, uncosted: 1, belowZero: 0 },
      // 2000 + 1000 - 2200: the four bars sold, at 2.00.
      costOfGoodsCents: 800,
      grossProfitCents: 4200,
      grossMargin: 0.84,
      expensesCents: 700,
      netProfitCents: 3500,
      hasStockCategory: true,
    });
    expect(pl.purchases.map((line) => line.categoryName)).toEqual([`Profit Probe Stock ${RUN}`]);
    expect(pl.expenses.map((line) => line.categoryName)).toEqual([`Profit Probe Rent ${RUN}`]);
  });

  it('counts a category as a running cost until it is marked as buying stock', async () => {
    const before = await getProfitAndLoss(shopId, '2164-02-01', '2164-02-29', GPO);
    const version = async () =>
      (
        await owner.query<{ version: number }>(
          'SELECT version FROM expense_categories WHERE id = $1',
          [rentCategory],
        )
      ).rows[0]!.version;

    await setCategoryBuysStock(businessOwner, rentCategory, await version(), true);
    expect(await getCategoryStock(rentCategory)).toEqual({
      buysStock: true,
      outsideProfit: false,
      blocked: null,
    });
    const after = await getProfitAndLoss(shopId, '2164-02-01', '2164-02-29', GPO);
    expect(after.purchasesCents).toBe(before.purchasesCents + 700);
    expect(after.expensesCents).toBe(0);
    // The money is the same; only where it is shown moved.
    expect(after.netProfitCents).toBe(before.netProfitCents);

    await setCategoryBuysStock(businessOwner, rentCategory, await version(), false);
    expect((await getCategoryStock(rentCategory))!.buysStock).toBe(false);
  });
});

describe('which categories buy stock (SC069)', () => {
  const version = async (id: number) =>
    (
      await owner.query<{ version: number }>(
        'SELECT version FROM expense_categories WHERE id = $1',
        [id],
      )
    ).rows[0]!.version;

  it('is the owner’s to say', async () => {
    await expect(
      setCategoryBuysStock(admin, rentCategory, await version(rentCategory), true),
    ).rejects.toMatchObject({ code: 'SC069' });
  });

  it('refuses a category that pays staff, or one the app files into', async () => {
    expect(await getCategoryStock(staffCategory)).toEqual({
      buysStock: false,
      outsideProfit: false,
      blocked: 'pays_staff',
    });
    await expect(
      setCategoryBuysStock(businessOwner, staffCategory, await version(staffCategory), true),
    ).rejects.toMatchObject({ code: 'SC069' });

    const { rows } = await owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE system_key = 'bad_debt'`,
    );
    const badDebt = rows[0]!.id;
    expect(await getCategoryStock(badDebt)).toMatchObject({ blocked: 'system' });
    await expect(
      setCategoryBuysStock(businessOwner, badDebt, await version(badDebt), true),
    ).rejects.toMatchObject({ code: 'SC069' });
  });

  it('keeps a stock category from starting to pay staff', async () => {
    const unused = await category(`Profit Probe Unused ${RUN}`, 'buys_stock');
    await expect(
      owner.query('UPDATE expense_categories SET pays_staff = true WHERE id = $1', [unused]),
    ).rejects.toMatchObject({ code: 'SC069' });
  });
});

describe('money out that is not a business cost (migration 0042, SC085)', () => {
  const version = async (id: number) =>
    (
      await owner.query<{ version: number }>(
        'SELECT version FROM expense_categories WHERE id = $1',
        [id],
      )
    ).rows[0]!.version;

  it('is in no figure of profit and loss, and listed under the result', async () => {
    const drawings = await category(`Profit Probe Drawings ${RUN}`);
    // What the owner took out in April, beside the month's rent.
    await expense(drawings, '2164-04-10', 900);
    await expense(drawings, '2164-04-20', 600);
    await expense(rentCategory, '2164-04-12', 700);

    // Until it is marked, it lowers profit like any running cost.
    const before = await getProfitAndLoss(shopId, '2164-04-01', '2164-04-30', GPO);
    expect(before.expensesCents).toBe(2200);
    expect(before.notCosts).toEqual([]);

    await setCategoryOutsideProfit(businessOwner, drawings, await version(drawings), true);
    expect(await getCategoryStock(drawings)).toEqual({
      buysStock: false,
      outsideProfit: true,
      blocked: null,
    });
    const after = await getProfitAndLoss(shopId, '2164-04-01', '2164-04-30', GPO);
    expect(after.expensesCents).toBe(700);
    expect(after.expenses.map((line) => line.categoryName)).toEqual([`Profit Probe Rent ${RUN}`]);
    expect(after.netProfitCents).toBe(before.netProfitCents + 1500);
    expect(after.costOfGoodsCents).toBe(before.costOfGoodsCents);
    expect(after.notCosts).toEqual([
      { categoryName: `Profit Probe Drawings ${RUN}`, amountCents: 1500, entries: 2 },
    ]);
    expect(after.notCostsCents).toBe(1500);

    // And back: it moved no money, only where it is shown.
    await setCategoryOutsideProfit(businessOwner, drawings, await version(drawings), false);
    expect(await getProfitAndLoss(shopId, '2164-04-01', '2164-04-30', GPO)).toEqual(before);
  });

  it('is the owner’s to say', async () => {
    await expect(
      setCategoryOutsideProfit(admin, rentCategory, await version(rentCategory), true),
    ).rejects.toMatchObject({ code: 'SC085' });
  });

  it('refuses a category that buys stock, pays staff, or that the app files into', async () => {
    await expect(
      setCategoryOutsideProfit(businessOwner, stockCategory, await version(stockCategory), true),
    ).rejects.toMatchObject({ code: 'SC085' });
    await expect(
      setCategoryOutsideProfit(businessOwner, staffCategory, await version(staffCategory), true),
    ).rejects.toMatchObject({ code: 'SC085' });
    const { rows } = await owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE system_key = 'bad_debt'`,
    );
    await expect(
      setCategoryOutsideProfit(businessOwner, rows[0]!.id, await version(rows[0]!.id), true),
    ).rejects.toMatchObject({ code: 'SC085' });
  });

  it('keeps such a category from starting to buy stock or pay staff', async () => {
    const outside = await category(`Profit Probe Tax Paid ${RUN}`, 'outside_profit');
    await expect(
      setCategoryBuysStock(businessOwner, outside, await version(outside), true),
    ).rejects.toMatchObject({ code: 'SC085' });
    await expect(
      owner.query('UPDATE expense_categories SET pays_staff = true WHERE id = $1', [outside]),
    ).rejects.toMatchObject({ code: 'SC085' });
  });
});

describe('stock moved between shops (review, 2026-12-18)', () => {
  it('is its own line at cost, not cost of goods sold', async () => {
    const other = (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        `Profit Other ${RUN}`,
      ])
    ).rows[0]!.id;
    const soap = await product(200);
    await receive(soap, '2164-05-05', 10);
    await owner.query(
      `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, to_shop_id)
       VALUES ($1, '2164-06-10', $2, 'transfer', 4, $3)`,
      [shopId, soap, other],
    );
    try {
      // Nothing was sold in June, so neither shop has any cost of goods.
      const sent = await getProfitAndLoss(shopId, '2164-06-01', '2164-06-30', GPO);
      // Other tests' stock sits in this shop too, so only the change is the fixture's.
      expect(sent).toMatchObject({ movedOutCents: 800, movedInCents: 0, costOfGoodsCents: 0 });
      expect(sent.openingStock.cents - sent.closingStock.cents).toBe(800);
      const received = await getProfitAndLoss(other, '2164-06-01', '2164-06-30', GPO);
      expect(received).toMatchObject({
        openingStock: { cents: 0 },
        movedInCents: 800,
        movedOutCents: 0,
        closingStock: { cents: 800 },
        costOfGoodsCents: 0,
        grossProfitCents: 0,
      });
    } finally {
      await owner.query('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_delete');
      await owner.query('DELETE FROM stock_movements WHERE to_shop_id = $1', [other]);
      await owner.query('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_delete');
      await owner.query('DELETE FROM stock_balances WHERE shop_id = $1', [other]);
      await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
      await owner.query(`DELETE FROM revenue_audit WHERE row_after ->> 'to_shop_id' = $1`, [
        String(other),
      ]);
      await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
      await owner.query('DELETE FROM shops WHERE id = $1', [other]);
    }
  });
});

describe('what was earned and owed, not what was paid (owner’s choice, 2026-12-18)', () => {
  const MAY = ['2166-05-01', '2166-05-31'] as const;
  const JUNE = ['2166-06-01', '2166-06-30'] as const;
  let saleId: number;
  let equipment: number;

  async function bill(categoryId: number, date: string, cents: number): Promise<number> {
    const { rows } = await owner.query<{ id: number }>(
      `INSERT INTO supplier_bills (shop_id, business_date, due_date, payee_id, category_id, amount_cents)
       VALUES ($1, $2, $2, $3, $4, $5) RETURNING id::int`,
      [shopId, date, await testPayee(owner, categoryId), categoryId, cents],
    );
    return rows[0]!.id;
  }
  async function payBill(billId: number, categoryId: number, date: string, cents: number) {
    await owner.query(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, bill_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [shopId, date, cents, categoryId, await testPayee(owner, categoryId), billId],
    );
  }

  beforeAll(async () => {
    const buyer = await owner.query<{ id: number }>(
      `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, $2, lower($2)) RETURNING id::int`,
      [shopId, `Profit Buyer ${RUN}`],
    );
    equipment = await category(`Profit Probe Equipment ${RUN}`, 'outside_profit');
    // Ten bars at 1.00 arrive on a bill of 10.00 that is not paid in May.
    const bar = await product(100);
    await receive(bar, '2166-05-01', 10);
    await bill(stockCategory, '2166-05-02', 1000);
    // Four go out on credit at 3.00; one comes back off the account; 5.00
    // is paid in June.
    const sale = await owner.query<{ id: number }>(
      `INSERT INTO deferred_sales
         (shop_id, business_date, buyer_id, product_id, size_id, size_label, size_amount,
          quantity, unit_price_cents)
       VALUES ($1, '2166-05-05', $2, $3, $4, 'Each', 1, 4, 300) RETURNING id::int`,
      [shopId, buyer.rows[0]!.id, bar, eachId],
    );
    saleId = sale.rows[0]!.id;
    await owner.query(
      `INSERT INTO sale_returns
         (shop_id, business_date, deferred_sale_id, quantity, refund_cents, refund_tax_cents,
          refund_method, restock, reason)
       VALUES ($1, '2166-05-20', $2, 1, 300, 0, 'account', false, 'Damaged')`,
      [shopId, saleId],
    );
    await owner.query(
      `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
       VALUES ($1, $2, '2166-06-03', 500)`,
      [shopId, saleId],
    );
    // Rent: a bill of 7.00 in May, 4.00 of it paid in May and 3.00 in June,
    // beside 0.50 paid straight out.
    const rent = await bill(rentCategory, '2166-05-10', 700);
    await payBill(rent, rentCategory, '2166-05-25', 400);
    await payBill(rent, rentCategory, '2166-06-05', 300);
    await expense(rentCategory, '2166-05-12', 50);
    // Equipment is not a business cost: a bill of 20.00, 8.00 paid in May.
    const till = await bill(equipment, '2166-05-15', 2000);
    await payBill(till, equipment, '2166-05-28', 800);
  });

  it('counts a credit sale on the day sold, less what came back, and not when it is paid', async () => {
    const may = await getProfitAndLoss(shopId, ...MAY, GPO);
    expect(may.creditCents).toBe(900);
    expect(may.revenueCents).toBe(900);
    const june = await getProfitAndLoss(shopId, ...JUNE, GPO);
    expect(june.creditCents).toBe(0);
    expect(june.revenueCents).toBe(0);
  });

  it('counts a bill on the day it is dated, and its payments in no figure', async () => {
    const may = await getProfitAndLoss(shopId, ...MAY, GPO);
    // The stock on the unpaid bill is bought in May, beside the stock it put
    // on the shelf: ten in, four out, six left at 1.00.
    expect(may.purchases).toEqual([
      { categoryName: `Profit Probe Stock ${RUN}`, amountCents: 1000, entries: 1, bills: 1 },
    ]);
    expect(may.closingStock.cents - may.openingStock.cents).toBe(600);
    expect(may.costOfGoodsCents).toBe(400);
    expect(may.grossProfitCents).toBe(500);
    expect(may.expenses).toEqual([
      { categoryName: `Profit Probe Rent ${RUN}`, amountCents: 750, entries: 2, bills: 1 },
    ]);
    expect(may.netProfitCents).toBe(-250);

    const june = await getProfitAndLoss(shopId, ...JUNE, GPO);
    expect(june.purchases).toEqual([]);
    expect(june.expenses).toEqual([]);
    expect(june.netProfitCents).toBe(0);
  });

  it('lists what was paid out, bill payments included, for a category that is not a cost', async () => {
    const may = await getProfitAndLoss(shopId, ...MAY, GPO);
    expect(may.notCosts).toEqual([
      { categoryName: `Profit Probe Equipment ${RUN}`, amountCents: 800, entries: 1 },
    ]);
  });

  it('counts what was still owed on a written-off credit sale as a cost that day', async () => {
    // 12.00 sold, 3.00 came back, 5.00 was paid: 4.00 is lost.
    await owner.query(
      `UPDATE deferred_sales
          SET written_off_at = '2166-06-15T12:00:00Z', write_off_reason = 'Buyer closed down'
        WHERE id = $1`,
      [saleId],
    );
    const june = await getProfitAndLoss(shopId, ...JUNE, GPO);
    expect(june.expenses).toEqual([
      { categoryName: 'Credit sales written off', amountCents: 400, entries: 1 },
    ]);
    expect(june.netProfitCents).toBe(-400);
    // May is as it was: the sale was real.
    expect((await getProfitAndLoss(shopId, ...MAY, GPO)).creditCents).toBe(900);
  });
});

describe('stock valued at its cost on the day (migration 0045)', () => {
  const costs = async (id: number) =>
    (
      await owner.query<{ day: string; cents: number }>(
        `SELECT effective_date::text AS day, cost_cents::int AS cents
           FROM product_costs WHERE product_id = $1 ORDER BY effective_date`,
        [id],
      )
    ).rows;
  const today = async () =>
    (
      await owner.query<{ day: string }>(
        `SELECT (now() AT TIME ZONE coalesce(
                  (SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date::text AS day`,
      )
    ).rows[0]!.day;

  it('keeps a first cost from the start and a later one from the day it was set', async () => {
    const bar = await product(100);
    expect(await costs(bar)).toEqual([{ day: '2000-01-01', cents: 100 }]);
    await owner.query('UPDATE products SET cost_cents = 150 WHERE id = $1', [bar]);
    await owner.query('UPDATE products SET cost_cents = 160 WHERE id = $1', [bar]);
    // Two changes in a day: the day's cost is the last one.
    expect(await costs(bar)).toEqual([
      { day: '2000-01-01', cents: 100 },
      { day: await today(), cents: 160 },
    ]);
    // A change that is not to the cost adds nothing.
    await owner.query('UPDATE products SET is_active = true WHERE id = $1', [bar]);
    expect(await costs(bar)).toHaveLength(2);

    // A product added without a cost has none until it is given one, and
    // that one counts from the start, as it does for its earlier sales.
    const unknown = await product(null);
    expect(await costs(unknown)).toEqual([]);
    await owner.query('UPDATE products SET cost_cents = 70 WHERE id = $1', [unknown]);
    expect(await costs(unknown)).toEqual([{ day: '2000-01-01', cents: 70 }]);
  });

  it('leaves an earlier period as it was when the cost changes', async () => {
    // Ten bars at 1.00 on the shelf through January 2001.
    const bar = await product(100);
    await receive(bar, '2001-01-05', 10);
    const before = await getProfitAndLoss(shopId, '2001-01-01', '2001-01-31', GPO);
    expect(before.closingStock.cents).toBe(1000);

    // The cost rises to 1.50 today.
    await owner.query('UPDATE products SET cost_cents = 150 WHERE id = $1', [bar]);
    expect(await getProfitAndLoss(shopId, '2001-01-01', '2001-01-31', GPO)).toEqual(before);

    // A period that runs past today opens at the old cost and ends at the
    // new: the ten bars are worth 5.00 more, with nothing bought or sold.
    const day = await today();
    const across = await getProfitAndLoss(shopId, day, day, GPO);
    expect(across.closingStock.cents - across.openingStock.cents).toBe(500);
  });
});
