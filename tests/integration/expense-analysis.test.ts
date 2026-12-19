import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import {
  getCategoryBreakdown,
  getCategoryTrend,
  getExpenseEntries,
  getExpenseSummary,
} from '@/lib/reporting/expenses';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Expense analysis (lib/reporting/expenses.ts) against a real database.
 *
 * Its own shop, so every figure below is exactly what the fixtures put in. The
 * amounts are invented; the dates sit far in the future so no real entry can
 * share them.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shopId: number;
let otherShopId: number;
let rent: number;
let travel: number;

async function expense(
  shop: number,
  date: string,
  cents: number,
  categoryId: number,
  { voided = false, notes = null as string | null } = {},
): Promise<void> {
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, notes, voided_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() ELSE NULL END)`,
    [shop, date, cents, categoryId, await testPayee(owner, categoryId), notes, voided],
  );
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shops = await owner.query<{ id: number }>(
    `INSERT INTO shops (name)
     VALUES ('Expense Analysis Fixture'),
            ('Expense Analysis Other')
     RETURNING id`,
  );
  shopId = shops.rows[0]!.id;
  otherShopId = shops.rows[1]!.id;

  const categories = await owner.query<{ id: number; normalized_key: string }>(
    `SELECT id, normalized_key FROM expense_categories WHERE normalized_key IN ('premises', 'sundries')`,
  );
  rent = categories.rows.find((c) => c.normalized_key === 'premises')!.id;
  travel = categories.rows.find((c) => c.normalized_key === 'sundries')!.id;

  // January: rent 300 + travel 100 (one voided travel that must not count).
  await expense(shopId, '2091-01-05', 30000, rent, { notes: 'january rent' });
  await expense(shopId, '2091-01-20', 10000, travel);
  await expense(shopId, '2091-01-21', 99900, travel, { voided: true });
  // February nothing. March: travel 200.
  await expense(shopId, '2091-03-02', 20000, travel);
  // Another shop's spend in the same range must never appear.
  await expense(otherShopId, '2091-01-06', 77700, rent);
});

afterAll(async () => {
  await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
  await owner.query('DELETE FROM expenses WHERE shop_id = ANY($1)', [[shopId, otherShopId]]);
  await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
     WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])`,
    [[String(shopId), String(otherShopId)]],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = ANY($1)', [[shopId, otherShopId]]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('getCategoryBreakdown', () => {
  it('totals each category, largest first, with its share of the whole', async () => {
    const rows = await getCategoryBreakdown(shopId, '2091-01-01', '2091-03-31');
    // A tie on amount falls back to the category name: Premises before Sundries.
    expect(rows.map((r) => [r.categoryId, r.amountCents, r.entryCount])).toEqual([
      [rent, 30000, 1],
      [travel, 30000, 2],
    ]);
    expect(rows.reduce((sum, r) => sum + r.share, 0)).toBeCloseTo(1);
    expect(rows.every((r) => r.share === 0.5)).toBe(true);
  });

  it('is empty, not a division by zero, when nothing was spent', async () => {
    expect(await getCategoryBreakdown(shopId, '2091-02-01', '2091-02-28')).toEqual([]);
  });
});

describe('getExpenseEntries', () => {
  it('lists live entries newest first, with who they paid', async () => {
    const rows = await getExpenseEntries(shopId, '2091-01-01', '2091-03-31', null);
    expect(rows.map((r) => [r.businessDate, r.amountCents])).toEqual([
      ['2091-03-02', 20000],
      ['2091-01-20', 10000],
      ['2091-01-05', 30000],
    ]);
    expect(rows[2]!.notes).toBe('january rent');
    expect(rows.every((r) => r.payeeName === 'Fixture Payee')).toBe(true);
    expect(rows.every((r) => r.staffName === null)).toBe(true);
  });

  it('filters to one category and honours the limit', async () => {
    const travelOnly = await getExpenseEntries(shopId, '2091-01-01', '2091-03-31', travel);
    expect(travelOnly.map((r) => r.amountCents)).toEqual([20000, 10000]);
    const limited = await getExpenseEntries(shopId, '2091-01-01', '2091-03-31', null, 1);
    expect(limited).toHaveLength(1);
  });
});

describe('getCategoryTrend', () => {
  it('gives every month a point, including an empty one, split by category', async () => {
    const points = await getCategoryTrend(shopId, '2091-01-01', '2091-03-31', 'month');
    expect(points.map((p) => [p.label, p.totalCents])).toEqual([
      ['2091-01', 40000],
      ['2091-02', 0],
      ['2091-03', 20000],
    ]);
    expect(Object.values(points[0]!.byCategory).sort()).toEqual([10000, 30000]);
    expect(points[1]!.byCategory).toEqual({});
  });

  it('labels quarters and years in their own notation', async () => {
    const quarters = await getCategoryTrend(shopId, '2091-01-01', '2091-06-30', 'quarter');
    expect(quarters.map((p) => [p.label, p.totalCents])).toEqual([
      ['2091-Q1', 60000],
      ['2091-Q2', 0],
    ]);
    const years = await getCategoryTrend(shopId, '2091-01-01', '2091-12-31', 'year');
    expect(years.map((p) => [p.label, p.totalCents])).toEqual([['2091', 60000]]);
  });
});

describe('getExpenseSummary', () => {
  it('averages over the periods that had spend and names the largest entry', async () => {
    const summary = await getExpenseSummary(shopId, '2091-01-01', '2091-03-31', 'month');
    expect(summary.totalCents).toBe(60000);
    expect(summary.entryCount).toBe(3);
    // Two months with spend (January, March); February does not drag it down.
    expect(summary.averagePerPeriodCents).toBe(30000);
    expect(summary.largest).toEqual({
      amountCents: 30000,
      categoryName: expect.any(String),
      businessDate: '2091-01-05',
    });
  });

  it('reports zeros and no largest entry for an empty range', async () => {
    expect(await getExpenseSummary(shopId, '2091-02-01', '2091-02-28', 'day')).toEqual({
      totalCents: 0,
      entryCount: 0,
      averagePerPeriodCents: 0,
      largest: null,
    });
  });
});
