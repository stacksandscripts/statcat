import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import {
  getExpensesByCategory,
  getFirstRecordedDate,
  getPeriods,
  getReport,
  getTotals,
} from '@/lib/reporting/queries';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { getRecentDays } from '@/lib/revenue/queries';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Reporting aggregates against a real database.
 *
 * These use their own shop, so the fixtures are exactly what the assertions
 * describe and real trading data cannot drift into a total. Every query filters
 * by shop, which is what makes the isolation work.
 *
 * The ISO week facts asserted here were taken from PostgreSQL itself rather
 * than worked out by hand: 2026 has a week 53, running Mon 2026-12-28 to Sun
 * 2027-01-03, so New Year's Day 2027 reports under 2026-W53.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shopId: number;
/** The product and size the fixture's product sales are of. */
let productId: number;
let sizeId: number;
let rentCategoryId: number;

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });

  const shop = await owner.query<{ id: number }>(
    `INSERT INTO shops (name)
     VALUES ('Reporting Fixture') RETURNING id`,
  );
  shopId = shop.rows[0]!.id;

  const type = await owner.query<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ('Reporting Fixture Type', 'reporting fixture type', 'weight')
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const size = await owner.query<{ id: number }>(
    `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
     VALUES ($1, '1/8', '1/8', 3.5)
     ON CONFLICT (product_type_id, normalized_key) DO UPDATE SET label = EXCLUDED.label
     RETURNING id`,
    [type.rows[0]!.id],
  );
  sizeId = size.rows[0]!.id;
  const brand = await owner.query<{ id: number }>(
    `INSERT INTO brands (name, normalized_key)
     VALUES ('Reporting Fixture Brand', 'reporting fixture brand')
     ON CONFLICT (normalized_key) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const variety = await owner.query<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key)
     VALUES ('Reporting Fixture Strain', 'reporting fixture strain')
     ON CONFLICT (normalized_key) DO UPDATE SET canonical_name = EXCLUDED.canonical_name
     RETURNING id`,
  );
  const product = await owner.query<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (product_type_id, brand_id, variety_id) DO UPDATE SET is_active = true
     RETURNING id`,
    [type.rows[0]!.id, brand.rows[0]!.id, variety.rows[0]!.id],
  );
  productId = product.rows[0]!.id;
  // Enough stock for every sale below; stock is shared, so it is the shop's own receipt.
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
     VALUES ($1, '2026-01-01', $2, 'receipt', 100000)`,
    [shopId, productId],
  );

  const category = await owner.query<{ id: number }>(
    `SELECT id FROM expense_categories WHERE normalized_key = 'premises'`,
  );
  rentCategoryId = category.rows[0]!.id;
});

afterAll(async () => {
  // Lines before the days they split, which their foreign key points at.
  for (const table of [
    'counter_revenue_lines',
    'daily_revenue',
    'expenses',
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
     WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text`,
    [shopId],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM closed_periods WHERE shop_id = $1', [shopId]);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function counter(
  date: string,
  cents: number,
  voided = false,
  notes: string | null = null,
): Promise<void> {
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, voided_at, notes)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() ELSE NULL END, $5)`,
    [shopId, date, cents, voided, notes],
  );
}

async function bulkSale(date: string, quantity: number, unitCents: number): Promise<void> {
  await owner.query(
    `INSERT INTO bulk_sales
       (shop_id, business_date, product_id, size_id, size_label, size_amount, quantity,
        unit_price_cents)
     VALUES ($1, $2, $3, $4, '1/8', 3.5, $5, $6)`,
    [shopId, date, productId, sizeId, quantity, unitCents],
  );
}

async function expense(date: string, cents: number): Promise<void> {
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [shopId, date, cents, rentCategoryId, await testPayee(owner, rentCategoryId)],
  );
}

describe('week definition', () => {
  it('starts weeks on Monday and labels them by ISO year', async () => {
    // The week that straddles New Year 2026/2027.
    await counter('2026-12-28', 10000); // Monday, first day of the week
    await counter('2027-01-01', 20000); // Friday, still the same ISO week
    await counter('2027-01-03', 30000); // Sunday, last day of the week

    const periods = await getPeriods(shopId, '2026-12-28', '2027-01-03', 'week');

    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({
      label: '2026-W53',
      bucketStart: '2026-12-28',
      bucketEnd: '2027-01-03',
      counterRevenueCents: 60000,
      isPartial: false,
    });
  });

  it('splits the following Monday into the next ISO week', async () => {
    await counter('2027-01-04', 40000); // Monday, so a new week begins

    const periods = await getPeriods(shopId, '2026-12-28', '2027-01-04', 'week');

    expect(periods.map((p) => p.label)).toEqual(['2026-W53', '2027-W01']);
    expect(periods[1]).toMatchObject({ bucketStart: '2027-01-04', counterRevenueCents: 40000 });
    // The second week is clipped by the range end, and says so.
    expect(periods[1]!.isPartial).toBe(true);
  });

  it('files early January under the previous ISO year when the week began there', async () => {
    const periods = await getPeriods(shopId, '2027-01-01', '2027-01-01', 'week');
    // A calendar-year label would call this 2027-W53, a week that does not exist.
    expect(periods[0]!.label).toBe('2026-W53');
  });
});

describe('partial periods', () => {
  it('marks a bucket clipped by the range and counts only the days inside it', async () => {
    // 2026-01-01 is a Thursday, so its ISO week began on 2025-12-29.
    await counter('2025-12-30', 99999); // outside the range, inside the bucket
    await counter('2026-01-02', 11111); // inside both

    const periods = await getPeriods(shopId, '2026-01-01', '2026-01-04', 'week');

    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({
      label: '2026-W01',
      bucketStart: '2025-12-29',
      isPartial: true,
      // The December day is excluded: a partial bucket must not quietly reach
      // outside the range the reader asked for.
      counterRevenueCents: 11111,
    });
  });
});

describe('month and quarter boundaries', () => {
  // A year of its own, so these totals are exactly the rows inserted here and
  // not also the fixtures other tests placed in January.
  beforeAll(async () => {
    await counter('2031-03-31', 1000);
    await counter('2031-04-01', 2000);
  });

  it('separates the last day of a month from the first of the next', async () => {
    const months = await getPeriods(shopId, '2031-03-01', '2031-04-30', 'month');
    expect(months.map((p) => p.label)).toEqual(['2031-03', '2031-04']);
    expect(months[0]).toMatchObject({
      counterRevenueCents: 1000,
      bucketStart: '2031-03-01',
      bucketEnd: '2031-03-31',
    });
    expect(months[1]).toMatchObject({ counterRevenueCents: 2000, bucketEnd: '2031-04-30' });
  });

  it('separates the quarters those days fall in', async () => {
    const quarters = await getPeriods(shopId, '2031-01-01', '2031-06-30', 'quarter');
    expect(quarters.map((p) => p.label)).toEqual(['2031-Q1', '2031-Q2']);
    expect(quarters[0]).toMatchObject({
      bucketStart: '2031-01-01',
      // `interval '1 quarter'` is not valid in PostgreSQL; the bucket length is
      // three months, which is what puts the end on 31 March.
      bucketEnd: '2031-03-31',
      counterRevenueCents: 1000,
    });
    expect(quarters[1]).toMatchObject({
      bucketStart: '2031-04-01',
      bucketEnd: '2031-06-30',
      counterRevenueCents: 2000,
    });
  });
});

describe('leap years', () => {
  it('reports the leap day and includes it in its month', async () => {
    await counter('2028-02-29', 5000);

    const days = await getPeriods(shopId, '2028-02-28', '2028-03-01', 'day');
    expect(days.map((p) => p.label)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
    expect(days[1]!.counterRevenueCents).toBe(5000);

    const months = await getPeriods(shopId, '2028-02-01', '2028-02-29', 'month');
    expect(months[0]).toMatchObject({
      label: '2028-02',
      bucketEnd: '2028-02-29',
      counterRevenueCents: 5000,
      isPartial: false,
    });
  });

  it('gives February 28 days in a non-leap year', async () => {
    const months = await getPeriods(shopId, '2026-02-01', '2026-02-28', 'month');
    expect(months[0]!.bucketEnd).toBe('2026-02-28');
  });
});

describe('totals and reconciliation', () => {
  const FROM = '2030-01-01';
  const TO = '2030-01-31';

  beforeAll(async () => {
    await counter(`${'2030-01-06'}`, 100000);
    await counter('2030-01-07', 200000);
    await bulkSale('2030-01-06', 3, 3500); // 10500
    await bulkSale('2030-01-20', 2, 6000); // 12000
    await expense('2030-01-06', 25000);
    await expense('2030-01-25', 15000);
    // A voided entry that must not reach any total.
    await counter('2030-01-08', 999999, true);
  });

  it('adds the two revenue streams rather than reconciling them', async () => {
    const totals = await getTotals(shopId, FROM, TO);
    expect(totals.counterRevenueCents).toBe(300000);
    expect(totals.bulkRevenueCents).toBe(22500);
    expect(totals.totalRevenueCents).toBe(322500);
    expect(totals.expensesCents).toBe(40000);
    expect(totals.netCents).toBe(282500);
    // Three dates saw money come in: 01-06 and 01-07 across the counter, and
    // 01-20 from a wholesale sale alone. The voided counter figure on 01-08 is
    // not a trading day, and neither is 01-25, which only paid a bill.
    expect(totals.tradingDays).toBe(3);
  });

  it('counts a day whose only money in was a wholesale sale', async () => {
    // Finding 6. This counted rows in daily_revenue, so 2030-01-20 — a day
    // that sold stock and recorded no counter figure — read as a day the shop
    // was shut, and every average over trading days was divided by too small
    // a number.
    const totals = await getTotals(shopId, '2030-01-20', '2030-01-20');
    expect(totals.counterRevenueCents).toBe(0);
    expect(totals.bulkRevenueCents).toBe(12000);
    expect(totals.tradingDays).toBe(1);
  });

  it('does not count a day that only paid a bill', async () => {
    // The other half of the rule, and why this is not simply "any day with a
    // row": 2030-01-25 has an expense and no money in. A day the shop paid
    // rent is not a day it traded.
    const totals = await getTotals(shopId, '2030-01-25', '2030-01-25');
    expect(totals.expensesCents).toBe(15000);
    expect(totals.tradingDays).toBe(0);
  });

  it('excludes voided entries', async () => {
    const totals = await getTotals(shopId, FROM, TO);
    expect(totals.counterRevenueCents).not.toBe(300000 + 999999);
  });

  it('reconciles the sum of periods with the range totals, at every grouping', async () => {
    const totals = await getTotals(shopId, FROM, TO);

    for (const grouping of ['day', 'week', 'month'] as const) {
      const periods = await getPeriods(shopId, FROM, TO, grouping);
      const summed = periods.reduce(
        (acc, p) => ({
          counter: acc.counter + p.counterRevenueCents,
          weight: acc.weight + p.bulkRevenueCents,
          expenses: acc.expenses + p.expensesCents,
          net: acc.net + p.netCents,
        }),
        { counter: 0, weight: 0, expenses: 0, net: 0 },
      );

      // Exact, not approximate: these are integer cents.
      expect(summed.counter, grouping).toBe(totals.counterRevenueCents);
      expect(summed.weight, grouping).toBe(totals.bulkRevenueCents);
      expect(summed.expenses, grouping).toBe(totals.expensesCents);
      expect(summed.net, grouping).toBe(totals.netCents);
    }
  });

  it('returns every day in the range, including ones with no trading', async () => {
    const days = await getPeriods(shopId, FROM, TO, 'day');
    expect(days).toHaveLength(31);
    const quiet = days.find((d) => d.label === '2030-01-02')!;
    // Present with zeroes rather than absent, so a gap is visible.
    expect(quiet.totalRevenueCents).toBe(0);
    expect(quiet.netCents).toBe(0);
  });

  it('groups expenses by category, largest first', async () => {
    const categories = await getExpensesByCategory(shopId, FROM, TO);
    expect(categories).toEqual([{ categoryName: 'Premises', amountCents: 40000, entryCount: 2 }]);
  });

  it('assembles a whole report consistently', async () => {
    const report = await getReport(shopId, FROM, TO, 'week');
    expect(report.from).toBe(FROM);
    expect(report.to).toBe(TO);
    expect(report.grouping).toBe('week');
    expect(report.totals.totalRevenueCents).toBe(322500);
    expect(report.products[0]).toMatchObject({
      quantity: 5,
      amountCents: 22500,
      unitKind: 'weight',
    });
  });
});

describe('one definition of a trading day', () => {
  // Second review. The home page counted any day with a row, the CSV any day
  // with an income row, and the reports page and PDF any day with money in —
  // three numbers under one label. A shop shut on Sunday with a "Shop closed"
  // Count of zero, paying rent on Monday, was 7, 6 and 5 days traded at once.
  const DAYS = ['2031-08-03', '2031-08-04', '2031-08-05', '2031-08-06'];

  beforeAll(async () => {
    await counter(DAYS[0]!, 0); //                shop closed, recorded as zero
    await expense(DAYS[1]!, 90000); //            paid a bill, took nothing
    await bulkSale(DAYS[2]!, 1, 50000); //      wholesale only
    await counter(DAYS[3]!, 150000); //           an ordinary day
  });

  it('counts only days when money came in, everywhere it is counted', async () => {
    const totals = await getTotals(shopId, DAYS[0]!, DAYS[3]!);
    const breakdown = await getRangeBreakdown(shopId, DAYS[0]!, DAYS[3]!);
    const recent = await getRecentDays(shopId, 4, DAYS[3]!);

    expect(totals.tradingDays).toBe(2);
    expect(breakdown.tradingDays).toBe(2);
    expect(recent.filter((day) => day.traded)).toHaveLength(2);
  });

  it('still shows the closed day and the bill-only day as recorded', async () => {
    // Traded and recorded are different questions; the home page keeps both.
    const recent = await getRecentDays(shopId, 4, DAYS[3]!);
    expect(recent.every((day) => day.hasEntry)).toBe(true);
  });
});

describe('an ordinary day at the counter', () => {
  // Product sales come in lumps at another price point. Counted in, one
  // wholesale sale made its day the best of the range and pulled the average
  // up with it, so the figures described no day the counter actually had.
  const DAYS = ['2031-10-05', '2031-10-06', '2031-10-07', '2031-10-08'];

  beforeAll(async () => {
    await counter(DAYS[0]!, 100000); //     a quiet counter day...
    await bulkSale(DAYS[0]!, 1, 900000); // ...with a large product sale
    await counter(DAYS[1]!, 200000); //     a busy counter day
    await bulkSale(DAYS[2]!, 1, 500000); // weight only, the counter took nothing
    await counter(DAYS[3]!, 0); //          shut
  });

  it('averages counter revenue over the days the counter took money', async () => {
    const breakdown = await getRangeBreakdown(shopId, DAYS[0]!, DAYS[3]!);
    expect(breakdown.counterDays).toBe(2);
    expect(breakdown.averageCounterDayCents).toBe(150000);
    expect(breakdown.medianCounterDayCents).toBe(150000);
  });

  it('picks the best and weakest days by counter revenue alone', async () => {
    const breakdown = await getRangeBreakdown(shopId, DAYS[0]!, DAYS[3]!);
    expect(breakdown.bestCounterDay).toMatchObject({ businessDate: DAYS[1], counterCents: 200000 });
    expect(breakdown.weakestCounterDay).toMatchObject({
      businessDate: DAYS[0],
      counterCents: 100000,
    });
  });

  it('keeps product sales in the totals and the weight-only day as traded', async () => {
    const breakdown = await getRangeBreakdown(shopId, DAYS[0]!, DAYS[3]!);
    expect(breakdown.bulkRevenueCents).toBe(1400000);
    expect(breakdown.totalRevenueCents).toBe(1700000);
    expect(breakdown.tradingDays).toBe(3);
  });
});

describe('an empty range', () => {
  it('returns zeroes rather than nothing at all', async () => {
    const totals = await getTotals(shopId, '2040-01-01', '2040-01-31');
    expect(totals).toMatchObject({
      counterRevenueCents: 0,
      bulkRevenueCents: 0,
      totalRevenueCents: 0,
      expensesCents: 0,
      netCents: 0,
      tradingDays: 0,
    });

    const periods = await getPeriods(shopId, '2040-01-01', '2040-01-31', 'day');
    expect(periods).toHaveLength(31);
    expect(periods.every((p) => p.totalRevenueCents === 0)).toBe(true);
  });

  it('handles a single-day range', async () => {
    const periods = await getPeriods(shopId, '2030-01-06', '2030-01-06', 'day');
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({
      bucketStart: '2030-01-06',
      bucketEnd: '2030-01-06',
      counterRevenueCents: 100000,
      bulkRevenueCents: 10500,
      totalRevenueCents: 110500,
    });
  });
});

describe('what each day of a report knows about itself', () => {
  // Closed, no sales, not recorded and traded, with the day's note, for the
  // weekday and note columns of the reports page and PDF.
  const DAYS = ['2031-09-07', '2031-09-08', '2031-09-09', '2031-09-10', '2031-09-11'];

  beforeAll(async () => {
    await counter(DAYS[0]!, 0, false, '  Shop closed: holiday  '); // closed, with a note
    await expense(DAYS[1]!, 20000); //                                a bill, no sales
    //                                                                DAYS[2]: nothing at all
    await counter(DAYS[3]!, 120000, false, ''); //                    traded, blank note
    await counter(DAYS[4]!, 99900, true, 'Voided entry note'); //     only a voided entry
  });

  it('carries the note and whether anything was entered', async () => {
    const { days } = await getRangeBreakdown(shopId, DAYS[0]!, DAYS[4]!);
    expect(
      days.map(({ hasCounterEntry, hasEntry, notes, traded }) => ({
        hasCounterEntry,
        hasEntry,
        notes,
        traded,
      })),
    ).toEqual([
      { hasCounterEntry: true, hasEntry: true, notes: 'Shop closed: holiday', traded: false },
      { hasCounterEntry: false, hasEntry: true, notes: null, traded: false },
      { hasCounterEntry: false, hasEntry: false, notes: null, traded: false },
      { hasCounterEntry: true, hasEntry: true, notes: null, traded: true },
      // A voided entry is not there, and neither is its note.
      { hasCounterEntry: false, hasEntry: false, notes: null, traded: false },
    ]);
  });
});

describe('the first recorded date', () => {
  it('is the earliest entry in any stream, ignoring voided ones', async () => {
    const shop = await owner.query<{ id: number }>(
      `INSERT INTO shops (name)
       VALUES ('First Date Fixture') RETURNING id`,
    );
    const id = shop.rows[0]!.id;
    try {
      expect(await getFirstRecordedDate(id)).toBeNull();

      await owner.query(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, '2031-05-10', 100)`,
        [id],
      );
      // An expense earlier than any revenue still starts the history.
      await owner.query(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
         VALUES ($1, '2031-05-02', 100, $2, $3)`,
        [id, rentCategoryId, await testPayee(owner, rentCategoryId)],
      );
      // A voided entry keyed with the wrong year must not drag it back.
      await owner.query(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, voided_at)
         VALUES ($1, '2013-05-10', 100, now())`,
        [id],
      );
      expect(await getFirstRecordedDate(id)).toBe('2031-05-02');
    } finally {
      for (const table of ['daily_revenue', 'expenses']) {
        await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
        await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [id]);
        await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
      await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
      await owner.query(
        `DELETE FROM revenue_audit
         WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text`,
        [id],
      );
      await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
      await owner.query('DELETE FROM shops WHERE id = $1', [id]);
    }
  });
});
