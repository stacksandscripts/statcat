import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { closeDatabase } from '@/lib/db/client';
import { businessStatement, getBusinessProfit } from '@/lib/reporting/profit-business';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Profit and loss for the whole business (lib/reporting/profit-business.ts),
 * against two shops of its own in a range no other suite writes to. The test
 * database holds other suites' shops too, so the assertions are about these
 * two columns and about the total being the sum of every column. Every name
 * and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const GPO = { gramsPerOunce: 28 as const };
const FROM = '2095-06-01';
const TO = '2095-06-30';

let owner: Pool;
let first: number;
let second: number;
let closed: number;

async function one<T>(sql: string, params: unknown[]): Promise<T> {
  const { rows } = await owner.query(sql, params);
  return rows[0] as T;
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = (name: string) =>
    one<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [name]);
  first = (await shop(`Whole First ${RUN}`)).id;
  second = (await shop(`Whole Second ${RUN}`)).id;
  closed = (await shop(`Whole Closed ${RUN}`)).id;

  const type = await one<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ($1, lower($1), 'count') RETURNING id::int`,
    [`Whole Type ${RUN}`],
  );
  const each =
    (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM product_sizes WHERE product_type_id = $1 ORDER BY id LIMIT 1`,
        [type.id],
      )
    ).rows[0] ??
    (await one<{ id: number }>(
      `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
       VALUES ($1, 'Each', 'each', 1) RETURNING id::int`,
      [type.id],
    ));
  const brand = await one<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [`Whole Brand ${RUN}`],
  );
  const variety = await one<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [`Whole Soap ${RUN}`],
  );
  const product = await one<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
     VALUES ($1, $2, $3, 200) RETURNING id::int`,
    [type.id, brand.id, variety.id],
  );
  const stock = await one<{ id: number }>(
    `INSERT INTO expense_categories (name, normalized_key, buys_stock)
     VALUES ($1, lower($1), true) RETURNING id::int`,
    [`Whole Probe Stock ${RUN}`],
  );
  const rent = await one<{ id: number }>(
    `INSERT INTO expense_categories (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [`Whole Probe Rent ${RUN}`],
  );

  // The first shop buys 100 at 2.00, sends 30 to the second and sells 50 at 5.00.
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, '2095-06-02', $2, 'receipt', 100)`,
    [first, product.id],
  );
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, '2095-06-02', 20000, $2, $3), ($1, '2095-06-03', 7000, $4, $5),
            ($6, '2095-06-03', 9000, $4, $5)`,
    [
      first,
      stock.id,
      await testPayee(owner, stock.id),
      rent.id,
      await testPayee(owner, rent.id),
      second,
    ],
  );
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, to_shop_id)
     VALUES ($1, '2095-06-04', $2, 'transfer', 30, $3)`,
    [first, product.id, second],
  );
  const sell = (shopId: number, quantity: number) =>
    owner.query(
      `INSERT INTO bulk_sales
         (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label,
          size_amount, quantity, unit_price_cents)
       VALUES ($1, '2095-06-05', $2, $3, $4, $5, 'Each', 1, $6, 500)`,
      [shopId, product.id, brand.id, variety.id, each.id, quantity],
    );
  // A third shop paid 40.00 of rent in June and has since been retired.
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, '2095-06-06', 4000, $2, $3)`,
    [closed, rent.id, await testPayee(owner, rent.id)],
  );
  await owner.query('UPDATE shops SET retired_at = now() WHERE id = $1', [closed]);
  await sell(first, 50);
  // The second sells 10 of the 30 it was sent.
  await sell(second, 10);
});

afterAll(async () => {
  for (const table of ['bulk_sales', 'stock_movements', 'expenses']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [
      [first, second, closed],
    ]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR (table_name = 'expense_categories'
             AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Whole Probe %')`,
    [[String(first), String(second), String(closed)]],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM stock_balances WHERE shop_id = ANY($1::bigint[])', [
    [first, second, closed],
  ]);
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Whole Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Whole Probe %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [[first, second, closed]]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('profit and loss for the whole business', () => {
  it('gives each shop its own statement, with stock moved out of one and into the other', async () => {
    const business = await getBusinessProfit(FROM, TO, GPO);
    const a = business.shops.find((shop) => shop.shopId === first)!.pl;
    const b = business.shops.find((shop) => shop.shopId === second)!.pl;

    // First: bought 200.00, moved out 60.00, 20 left at 2.00 = 40.00: sold 100.00 of stock.
    expect(a.revenueCents).toBe(25000);
    expect(a.movedOutCents).toBe(6000);
    expect(a.costOfGoodsCents).toBe(10000);
    expect(a.netProfitCents).toBe(25000 - 10000 - 7000);
    // Second: moved in 60.00, 20 left = 40.00: sold 20.00 of stock.
    expect(b.revenueCents).toBe(5000);
    expect(b.movedInCents).toBe(6000);
    expect(b.costOfGoodsCents).toBe(2000);
    expect(b.netProfitCents).toBe(5000 - 2000 - 9000);
  });

  it('adds every shop up to the business, line by line', async () => {
    const business = await getBusinessProfit(FROM, TO, GPO);
    for (const row of businessStatement(business)) {
      expect(
        row.cells.reduce((sum, cents) => sum + cents, 0),
        row.label,
      ).toBe(row.total);
    }
    // Nothing else is recorded in this range, so the business is these shops.
    expect(business.total.revenueCents).toBe(30000);
    expect(business.total.movedInCents).toBe(business.total.movedOutCents);
    // Bought 200.00 and 40 left at 2.00: 120.00 of stock sold, in whichever shop.
    expect(business.total.costOfGoodsCents).toBe(12000);
    // The retired shop's 40.00 of rent is the business's too.
    expect(business.total.netProfitCents).toBe(30000 - 12000 - 16000 - 4000);
  });

  it('lists a retired shop while it has figures in the range, and not without them', async () => {
    const june = await getBusinessProfit(FROM, TO, GPO);
    const retired = june.shops.find((shop) => shop.shopId === closed);
    expect(retired?.pl.expensesCents).toBe(4000);
    // Retired shops come after the trading ones.
    const ids = june.shops.map((shop) => shop.shopId);
    expect(ids.indexOf(closed)).toBeGreaterThan(ids.indexOf(first));
    expect(ids.indexOf(closed)).toBeGreaterThan(ids.indexOf(second));

    const august = await getBusinessProfit('2095-08-01', '2095-08-31', GPO);
    expect(august.shops.map((shop) => shop.shopId)).not.toContain(closed);
  });

  it('lists trading shops even when they recorded nothing in the range', async () => {
    const business = await getBusinessProfit('2095-08-01', '2095-08-31', GPO);
    expect(business.shops.map((shop) => shop.shopId)).toEqual(
      expect.arrayContaining([first, second]),
    );
  });
});
