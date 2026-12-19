import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { addBuyer } from '@/lib/revenue/buyers';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import {
  addDeferredPayment,
  addDeferredSale,
  addExpense,
  addBulkSale,
  closePeriod,
  correctCounterRevenue,
  correctDeferredPayment,
  correctDeferredSale,
  correctExpense,
  correctBulkSale,
  recordCounterRevenue,
  reopenPeriod,
  voidRow,
  writeOffDeferredSale,
} from '@/lib/revenue/mutations';
import { getDay, getDayHistory, getRecentDays } from '@/lib/revenue/queries';
import { listShops } from '@/lib/shops/shops';
import {
  getDeferredSale,
  getDeferredSales,
  getDeferredTotals,
  getOutstandingByBuyer,
} from '@/lib/revenue/deferred';
import { ClosedPeriodError, ConcurrentEditError, DuplicateDateError } from '@/lib/revenue/errors';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee, testPayeeFor } from './payees';
import {
  clearReturnsAndCounts,
  clearTestStock,
  stockedProduct,
  testType,
  type TestType,
} from './products';
import { addProduct } from '@/lib/revenue/products';
import { loadCorrectable } from '@/lib/corrections/entries';

/** The weight type the tests sell from, with its QP, HP and LB sizes. */
let coffee: TestType;

/**
 * The daily workflow against a real database.
 *
 * Business rows cannot be hard-deleted, by design, so each test claims its own
 * business date instead of sharing one. Cleanup disables the delete guard
 * deliberately and briefly, which only the schema owner can do; the application
 * role has no such power.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
const userIds: string[] = [];

/**
 * Distinct far-future dates, well clear of any real trading day.
 *
 * The offset is randomised per run. Business rows cannot be hard-deleted, so a
 * run that dies before its cleanup leaves rows behind; with fixed dates the
 * next run would read the previous one's audit history and attribute changes to
 * the wrong person.
 */
const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  const base = Date.UTC(2099, 0, 1);
  const date = new Date(base + (RUN_OFFSET + dateCounter) * 86_400_000);
  return date.toISOString().slice(0, 10);
}

async function makeUser(role: 'member' | 'admin'): Promise<Principal> {
  const email = `revenue-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

/** Removes every far-future test row. Only the owner can lift the delete guard. */
async function clearTestRows(): Promise<void> {
  await clearReturnsAndCounts(owner);
  // Payments are swept by their sale's date as well as their own. The
  // end-to-end credit test books a far-future sale and pays it *today*, so a
  // payment can sit outside the window while the sale it references is inside
  // it — deleting the sale then fails the foreign key.
  await owner.query('ALTER TABLE deferred_payments DISABLE TRIGGER deferred_payments_no_delete');
  await owner.query(
    `DELETE FROM deferred_payments
      WHERE business_date >= '2099-01-01'
         OR deferred_sale_id IN (SELECT id FROM deferred_sales WHERE business_date >= '2099-01-01')`,
  );
  await owner.query('ALTER TABLE deferred_payments ENABLE TRIGGER deferred_payments_no_delete');

  // Lines before the days they split, which their foreign key points at.
  for (const table of [
    'deferred_sales',
    'counter_revenue_lines',
    'daily_revenue',
    'expenses',
    'bulk_sales',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date >= '2099-01-01'`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query(`DELETE FROM closed_periods WHERE period_start >= '2099-01-01'`);
  await clearTestStock(owner);

  // revenue_audit refuses its own deletes, including from the owner, so the
  // guard has to come off explicitly. That it takes this much effort is the
  // point: history is not something anyone removes by accident.
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    // Business rows carry business_date; closed_periods carries period_start.
    // Matching only the first left the period audit rows behind every run.
    `DELETE FROM revenue_audit
     WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date') >= '2099-01-01'
        OR coalesce(row_after ->> 'period_start', row_before ->> 'period_start') >= '2099-01-01'`,
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  // Clear before as well as after: a run that failed partway leaves rows that
  // would otherwise be read as this run's history.
  await clearTestRows();
  shopId = (await listShops())[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
  coffee = await testType(admin);
});

afterAll(async () => {
  await clearTestRows();
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('recording a day', () => {
  it('records counter revenue and reports it in the day view', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 123456,
      notes: 'Busy Saturday',
      idempotencyKey: randomUUID(),
    });

    const day = await getDay(shopId, date);
    expect(day.counterRevenue).toMatchObject({ amountCents: 123456, notes: 'Busy Saturday' });
    expect(day.counterRevenueCents).toBe(123456);
    expect(day.totalRevenueCents).toBe(123456);
  });

  it('treats a resubmitted form as the same entry, not a second one', async () => {
    const date = nextDate();
    const key = randomUUID();
    const first = await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 5000,
      notes: null,
      idempotencyKey: key,
    });
    const second = await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 5000,
      notes: null,
      idempotencyKey: key,
    });

    expect(second).toBe(first);
    const day = await getDay(shopId, date);
    expect(day.counterRevenueCents).toBe(5000);
  });

  it('refuses a genuinely different second figure for the same day', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    await expect(
      recordCounterRevenue(member, shopId, {
        businessDate: date,
        amountCents: 2000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(DuplicateDateError);
  });

  it('adds the two revenue streams rather than reconciling them', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 10000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    await addBulkSale(member, shopId, {
      businessDate: date,
      productId: await stockedProduct(member, shopId, date, 'Highland Supply', 'Morning Blend'),
      sizeId: coffee.sizes.qp!,
      quantity: 3,
      unitPriceCents: 3500,
      idempotencyKey: randomUUID(),
    });
    await addExpense(member, shopId, {
      businessDate: date,
      amountCents: 2500,
      categoryId: await categoryId('premises'),
      payeeId: await testPayeeFor(owner, 'premises'),
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const day = await getDay(shopId, date);
    expect(day.counterRevenueCents).toBe(10000);
    expect(day.bulkRevenueCents).toBe(10500); // 3 x 3500, from the generated column
    expect(day.totalRevenueCents).toBe(20500);
    expect(day.expensesCents).toBe(2500);
    expect(day.netCents).toBe(18000);
  });

  it('reuses a product name regardless of how it was typed', async () => {
    await addProduct(member, {
      typeId: coffee.id,
      brandName: 'Highland Supply',
      varietyName: 'Dark  Roast',
      costCents: null,
    });
    await addProduct(member, {
      typeId: coffee.id,
      brandName: 'Other Supply',
      varietyName: '  dark roast ',
      costCents: null,
    });

    const { rows } = await owner.query<{ count: number }>(
      `SELECT count(*) FROM varieties WHERE normalized_key = 'dark roast'`,
    );
    expect(rows[0]!.count).toBe(1);
  });

  it('records the size sold as it was, and refuses a size of another product type', async () => {
    const date = nextDate();
    const productId = await stockedProduct(member, shopId, date, 'Highland Supply', 'Known Weight');
    await addBulkSale(member, shopId, {
      businessDate: date,
      productId,
      sizeId: coffee.sizes.qp!,
      quantity: 1,
      unitPriceCents: 3500,
      idempotencyKey: randomUUID(),
    });

    const day = await getDay(shopId, date);
    const sale = day.bulkSales.find((w) => w.varietyName === 'Known Weight')!;
    expect(sale).toMatchObject({ sizeLabel: 'QP', sizeAmount: 112, unitKind: 'weight' });

    // A sale draws its size's amount from stock, so the size must be one its
    // product is measured in. A counted type's "Each" is not a coffee size.
    const soap = await testType(admin, 'count');
    await expect(
      addBulkSale(member, shopId, {
        businessDate: date,
        productId,
        sizeId: soap.sizes.each!,
        quantity: 1,
        unitPriceCents: 3500,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ reason: 'size_not_of_type' });
  });

  it('keeps the same name from two brands apart', async () => {
    // The reason brand exists on a sale at all: several brands carry the same
    // strain, so the strain alone does not say what was sold.
    const date = nextDate();
    await addBulkSale(member, shopId, {
      businessDate: date,
      productId: await stockedProduct(member, shopId, date, 'Cobalt Farms', 'Shared Strain'),
      sizeId: coffee.sizes.qp!,
      quantity: 1,
      unitPriceCents: 90000,
      idempotencyKey: randomUUID(),
    });
    await addBulkSale(member, shopId, {
      businessDate: date,
      productId: await stockedProduct(member, shopId, date, 'Ridgeway', 'Shared Strain'),
      sizeId: coffee.sizes.qp!,
      quantity: 1,
      unitPriceCents: 110000,
      idempotencyKey: randomUUID(),
    });

    const day = await getDay(shopId, date);
    const shared = day.bulkSales.filter((w) => w.varietyName === 'Shared Strain');
    expect(shared).toHaveLength(2);
    expect(shared.map((w) => w.brandName).sort()).toEqual(['Cobalt Farms', 'Ridgeway']);

    // One strain row, two brand rows: the strain is reused, the sales are not
    // merged.
    const { rows } = await owner.query<{ count: number }>(
      `SELECT count(*) FROM varieties WHERE normalized_key = 'shared strain'`,
    );
    expect(rows[0]!.count).toBe(1);
  });

  it('reuses a brand regardless of how it was typed', async () => {
    const ids = [];
    for (const brandName of ['Tenth  Street', '  tenth street ']) {
      ids.push(
        (
          await addProduct(member, {
            typeId: coffee.id,
            brandName,
            varietyName: 'Casing Strain',
            costCents: null,
          })
        ).id,
      );
    }
    // The same brand and strain are the same product, found rather than added twice.
    expect(ids[1]).toBe(ids[0]);

    const { rows } = await owner.query<{ count: number }>(
      `SELECT count(*) FROM brands WHERE normalized_key = 'tenth street'`,
    );
    expect(rows[0]!.count).toBe(1);
  });
});

describe('correcting a day', () => {
  it('applies a correction and advances the version', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const before = await getDay(shopId, date);
    const entry = before.counterRevenue!;

    await correctCounterRevenue(
      admin,
      shopId,
      entry.id,
      entry.version,
      1500,
      'Recount',
      date,
      [],
      'Correcting a test entry',
    );

    const after = await getDay(shopId, date);
    expect(after.counterRevenue).toMatchObject({
      amountCents: 1500,
      notes: 'Recount',
      version: entry.version + 1,
    });
  });

  it('refuses a correction based on a stale version', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const entry = (await getDay(shopId, date)).counterRevenue!;

    // Two people opened the same entry; the first correction wins.
    await correctCounterRevenue(
      admin,
      shopId,
      entry.id,
      entry.version,
      1500,
      null,
      date,
      [],
      'Correcting a test entry',
    );

    await expect(
      correctCounterRevenue(
        admin,
        shopId,
        entry.id,
        entry.version,
        9999,
        null,
        date,
        [],
        'Correcting a test entry',
      ),
    ).rejects.toBeInstanceOf(ConcurrentEditError);

    const day = await getDay(shopId, date);
    expect(day.counterRevenueCents).toBe(1500);
  });

  it('keeps a voided entry out of the totals but not out of the record', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 4200,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const entry = (await getDay(shopId, date)).counterRevenue!;

    await voidRow(
      admin,
      shopId,
      'daily_revenue',
      entry.id,
      entry.version,
      'Entered on the wrong day',
      date,
    );

    const day = await getDay(shopId, date);
    expect(day.counterRevenue).toBeNull();
    expect(day.counterRevenueCents).toBe(0);

    const { rows } = await owner.query<{ void_reason: string }>(
      'SELECT void_reason FROM daily_revenue WHERE id = $1',
      [entry.id],
    );
    expect(rows[0]!.void_reason).toBe('Entered on the wrong day');
  });

  it('allows a replacement figure once the original is voided', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 4200,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const entry = (await getDay(shopId, date)).counterRevenue!;
    await voidRow(admin, shopId, 'daily_revenue', entry.id, entry.version, 'Wrong figure', date);

    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 5000,
      notes: 'Corrected',
      idempotencyKey: randomUUID(),
    });

    expect((await getDay(shopId, date)).counterRevenueCents).toBe(5000);
  });

  it('refuses to void twice', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 100,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const entry = (await getDay(shopId, date)).counterRevenue!;
    await voidRow(admin, shopId, 'daily_revenue', entry.id, entry.version, 'First void', date);

    await expect(
      voidRow(admin, shopId, 'daily_revenue', entry.id, entry.version, 'Second void', date),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });
});

describe('history', () => {
  it('attributes every change to the person who made it', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, shopId, {
      businessDate: date,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const entry = (await getDay(shopId, date)).counterRevenue!;
    await correctCounterRevenue(
      admin,
      shopId,
      entry.id,
      entry.version,
      2000,
      'Admin fix',
      date,
      [],
      'Correcting a test entry',
    );

    const history = await getDayHistory(shopId, date);
    expect(history.length).toBeGreaterThanOrEqual(2);
    // Newest first: the correction, then the original entry.
    expect(history[0]).toMatchObject({ operation: 'UPDATE', actorName: admin.email });
    expect(history.at(-1)).toMatchObject({ operation: 'INSERT', actorName: member.email });
    expect(history[0]!.rowBefore?.amount_cents).toBe(1000);
    expect(history[0]!.rowAfter?.amount_cents).toBe(2000);
  });
});

describe('closed periods', () => {
  it('stops everyone entering into closed books, an administrator included, until they are reopened', async () => {
    const date = nextDate();
    const periodId = await closePeriod(admin, shopId, date, date, 'Month end');

    await expect(
      recordCounterRevenue(member, shopId, {
        businessDate: date,
        amountCents: 1000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(ClosedPeriodError);

    await expect(
      recordCounterRevenue(admin, shopId, {
        businessDate: date,
        amountCents: 1000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(ClosedPeriodError);

    // Reopening restores ordinary access.
    await reopenPeriod(admin, shopId, periodId);
    await expect(
      recordCounterRevenue(admin, shopId, {
        businessDate: date,
        amountCents: 1000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toBeTypeOf('number');
    const other = nextDate();
    await closePeriod(admin, shopId, other, other, null);
    await expect(
      recordCounterRevenue(member, shopId, {
        businessDate: date,
        amountCents: 2000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(DuplicateDateError); // reachable again; the day just already has a figure
  });

  it('marks the day as closed in the day view', async () => {
    const date = nextDate();
    await closePeriod(admin, shopId, date, date, null);
    expect((await getDay(shopId, date)).isClosed).toBe(true);
  });

  it('refuses to report a reopening that changed nothing', async () => {
    // Finding 5. The UPDATE result was never consulted, so reopening a period
    // that does not exist, or one already reopened, returned as though it had
    // worked — and an administrator was told the books were open while they
    // were still closed. Every other mutation in that file checks rowCount;
    // this one did not.
    const date = nextDate();
    const periodId = await closePeriod(admin, shopId, date, date, null);

    await reopenPeriod(admin, shopId, periodId);

    // Already reopened, so the guarded UPDATE matches no row.
    await expect(reopenPeriod(admin, shopId, periodId)).rejects.toBeInstanceOf(ConcurrentEditError);

    // And an id that was never a period at all.
    await expect(reopenPeriod(admin, shopId, 2_000_000_000)).rejects.toBeInstanceOf(
      ConcurrentEditError,
    );
  });
});

describe('recent days', () => {
  it('lists every day in the window, including ones with nothing recorded', async () => {
    const days = await getRecentDays(shopId, 7);
    expect(days).toHaveLength(7);
    // A day with no rows at all still appears, with zeroes rather than absent.
    const empty = days.find((d) => !d.hasEntry);
    if (empty) {
      expect(empty.totalRevenueCents).toBe(0);
      expect(empty.netCents).toBe(0);
    }
    // Newest first.
    expect(days[0]!.businessDate > days[6]!.businessDate).toBe(true);
  });

  it('ends on the business day it is given, not on the database clock', async () => {
    // Second review. The database session is UTC, so current_date turned over
    // at 8pm Eastern: every evening the window ended on an empty tomorrow.
    const days = await getRecentDays(shopId, 3, '2031-06-15');
    expect(days.map((day) => day.businessDate)).toEqual(['2031-06-15', '2031-06-14', '2031-06-13']);
  });
});

async function categoryId(key: string): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    'SELECT id FROM expense_categories WHERE normalized_key = $1',
    [key],
  );
  return rows[0]!.id;
}

describe('corrections', () => {
  it('corrects an expense in place, keeping the row', async () => {
    const date = nextDate();
    const rentId = await categoryId('premises');
    const id = await addExpense(member, shopId, {
      businessDate: date,
      amountCents: 250000,
      categoryId: rentId,
      payeeId: await testPayee(owner, rentId),
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const before = await getDay(shopId, date);
    const expense = before.expenses.find((e) => e.id === id)!;

    await correctExpense(
      admin,
      shopId,
      {
        id,
        version: expense.version,
        amountCents: 300000,
        categoryId: rentId,
        payeeId: await testPayee(owner, rentId),
        notes: 'rent went up',
      },
      date,
      'Correcting a test entry',
    );

    const after = await getDay(shopId, date);
    const corrected = after.expenses.find((e) => e.id === id)!;
    expect(corrected.amountCents).toBe(300000);
    expect(corrected.notes).toBe('rent went up');
    // Same row, not a replacement: the version moved rather than the id.
    expect(corrected.version).toBe(expense.version + 1);
    expect(after.expensesCents).toBe(300000);
  });

  it('corrects a product sale and the line total follows', async () => {
    const date = nextDate();
    await addBulkSale(member, shopId, {
      businessDate: date,
      productId: await stockedProduct(member, shopId, date, 'Highland Supply', 'Correctable'),
      sizeId: coffee.sizes.qp!,
      quantity: 2,
      unitPriceCents: 50000,
      idempotencyKey: randomUUID(),
    });

    const before = await getDay(shopId, date);
    const sale = before.bulkSales.find((w) => w.varietyName === 'Correctable')!;
    expect(sale.lineTotalCents).toBe(100000);

    await correctBulkSale(
      admin,
      shopId,
      {
        id: sale.id,
        version: sale.version,
        productId: await stockedProduct(member, shopId, date, 'Cobalt Farms', 'Correctable'),
        sizeId: coffee.sizes.hp!,
        quantity: 3,
        unitPriceCents: 60000,
      },
      date,
      'Correcting a test entry',
    );

    const after = await getDay(shopId, date);
    const corrected = after.bulkSales.find((w) => w.id === sale.id)!;
    // The brand follows the product it was corrected to.
    expect(corrected.brandName).toBe('Cobalt Farms');
    // The generated column recomputed from the new inputs.
    expect(corrected.lineTotalCents).toBe(180000);
    // And the size's label and amount were copied again.
    expect(corrected).toMatchObject({ sizeLabel: 'HP', sizeAmount: 224 });
  });

  it('refuses a correction carrying a stale version', async () => {
    const date = nextDate();
    const rentId = await categoryId('premises');
    const id = await addExpense(member, shopId, {
      businessDate: date,
      amountCents: 1000,
      categoryId: rentId,
      payeeId: await testPayee(owner, rentId),
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const day = await getDay(shopId, date);
    const version = day.expenses.find((e) => e.id === id)!.version;

    const edit = {
      id,
      version,
      amountCents: 2000,
      categoryId: rentId,
      payeeId: await testPayee(owner, rentId),
      notes: null,
    };
    await correctExpense(admin, shopId, edit, date, 'Correcting a test entry');

    // Someone else's form still holds the version from before that change.
    await expect(
      correctExpense(admin, shopId, edit, date, 'Correcting a test entry'),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });
});

describe('the credit ledger', () => {
  // Far past the dates the closed-period tests use, so a payment here is never
  // refused for being inside a closed period when the point is something else.
  // Still inside the >= 2099 window that cleanup sweeps.
  // Its own shop, not the shared fixture. Closed periods are per shop, and an
  // earlier test in this file closes one wide enough to cover any date picked
  // here — which refuses a payment for being in a closed period when the point
  // of the test is something else entirely.
  //
  // One such shop, reused by every run. A new one per run was never removed,
  // since its entries outlive the test, and once the app showed a switcher the
  // test database had fourteen of them in it.
  let creditShopId: number;
  beforeAll(async () => {
    await owner.query(
      `INSERT INTO shops (name)
       SELECT 'Credit Ledger Fixture'
       WHERE NOT EXISTS (SELECT 1 FROM shops WHERE name = 'Credit Ledger Fixture')`,
    );
    const shop = await owner.query<{ id: number }>(
      `SELECT min(id) AS id FROM shops WHERE name = 'Credit Ledger Fixture'`,
    );
    creditShopId = shop.rows[0]!.id;
    creditProductId = await stockedProduct(
      member,
      creditShopId,
      creditDate(),
      'Credit Test Brand',
      'Credit Test Strain',
      '9000000',
    );
  });
  let creditProductId: number;

  let creditCounter = 0;
  function creditDate(): string {
    creditCounter += 1;
    return new Date(Date.UTC(2150, 0, 1) + creditCounter * 86_400_000).toISOString().slice(0, 10);
  }

  /**
   * The buyer of that name, created if the list does not have them yet.
   *
   * Buyers are chosen rather than typed now, so a test wanting a debt against
   * "Wrong Price" has to put them on the list first — the order the shop
   * follows.
   */
  async function buyerIdFor(name: string): Promise<number> {
    const { id } = await addBuyer(member, creditShopId, name);
    return id;
  }

  /** A credit sale, with nothing paid against it yet. */
  async function sellOnCredit(
    businessDate: string,
    buyerName: string,
    unitPriceCents: number,
    quantity = 1,
  ): Promise<number> {
    return addDeferredSale(member, creditShopId, {
      businessDate,
      buyerId: await buyerIdFor(buyerName),
      productId: creditProductId,
      sizeId: coffee.sizes.lb!,
      quantity,
      unitPriceCents,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
  }

  it('records what the buyer was called when the debt was recorded', async () => {
    // buyer_source_text is a snapshot. It is read from the database by id
    // rather than taken from the form, because a name posted alongside an id
    // can disagree with it and nothing downstream would ever show the mismatch.
    const name = `Snapshot ${randomUUID().slice(0, 8)}`;
    const saleId = await sellOnCredit(creditDate(), name, 50000);

    const { rows } = await owner.query<{ buyer_source_text: string | null }>(
      'SELECT buyer_source_text FROM deferred_sales WHERE id = $1',
      [saleId],
    );
    expect(rows[0]!.buyer_source_text).toBe(name);
  });

  it('records no revenue on the day the goods leave', async () => {
    // The whole point of the feature: stock has gone but no money has arrived,
    // so the day it left must show nothing.
    const outDate = creditDate();
    await sellOnCredit(outDate, 'Hoodbaby', 900000);

    const day = await getDay(creditShopId, outDate);
    expect(day.totalRevenueCents).toBe(0);
    expect(day.deferredRevenueCents).toBe(0);
  });

  it('records the revenue on the day the money arrives', async () => {
    const outDate = creditDate();
    const payDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Hoodbaby', 900000);

    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: payDate,
      amountCents: 900000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    expect((await getDay(creditShopId, outDate)).totalRevenueCents).toBe(0);
    const paid = await getDay(creditShopId, payDate);
    expect(paid.deferredRevenueCents).toBe(900000);
    expect(paid.totalRevenueCents).toBe(900000);
  });

  it('lets a debt be paid off in instalments', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Marcus', 560000);

    for (const amount of [200000, 300000]) {
      await addDeferredPayment(member, creditShopId, {
        saleId,
        businessDate: creditDate(),
        amountCents: amount,
        notes: null,
        idempotencyKey: randomUUID(),
      });
    }

    const sale = await getDeferredSale(creditShopId, saleId);
    expect(sale?.paidCents).toBe(500000);
    expect(sale?.outstandingCents).toBe(60000);
  });

  it('refuses a payment larger than what is still owed', async () => {
    const saleId = await sellOnCredit(creditDate(), 'Terrence', 100000);
    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: creditDate(),
      amountCents: 99999,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    // One cent more than the debt. The database refuses it, not the form.
    await expect(
      addDeferredPayment(member, creditShopId, {
        saleId,
        businessDate: creditDate(),
        amountCents: 2,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'overpayment' });
  });

  it('refuses a payment against a voided sale', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Voided Buyer', 100000);
    const sale = await getDeferredSale(creditShopId, saleId);
    await voidRow(
      admin,
      creditShopId,
      'deferred_sales',
      saleId,
      sale!.version,
      'Recorded in error',
      outDate,
    );

    await expect(
      addDeferredPayment(member, creditShopId, {
        saleId,
        businessDate: creditDate(),
        amountCents: 1000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'voided_sale' });
  });

  it('refuses to void a sale that has payments against it', async () => {
    // Voiding says the sale never happened, so its payments would be revenue
    // with no source — still counted on the day they arrived, attached to a
    // sale that has vanished from every screen.
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Orphan Guard', 100000);
    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: creditDate(),
      amountCents: 40000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const sale = await getDeferredSale(creditShopId, saleId);
    await expect(
      voidRow(admin, creditShopId, 'deferred_sales', saleId, sale!.version, 'Mistake', outDate),
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'sale_has_payments' });

    // Still open, still owed, money still counted.
    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(60000);
  });

  it('writes off a debt without erasing the revenue collected against it', async () => {
    const outDate = creditDate();
    const payDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Bad Debt', 100000);
    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: payDate,
      amountCents: 30000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const sale = await getDeferredSale(creditShopId, saleId);
    await writeOffDeferredSale(
      admin,
      creditShopId,
      saleId,
      sale!.version,
      'Buyer stopped paying',
      outDate,
    );

    // The $300 that did arrive is real revenue and stays counted.
    expect((await getDay(creditShopId, payDate)).deferredRevenueCents).toBe(30000);

    // The remaining $700 stops being chased: gone from open debts and from the
    // buyer's outstanding total, but the sale itself is still on record.
    const open = await getDeferredSales(creditShopId, 'open');
    expect(open.some((s) => s.id === saleId)).toBe(false);
    const written = await getDeferredSales(creditShopId, 'written_off');
    expect(written.find((s) => s.id === saleId)?.outstandingCents).toBe(70000);

    const balances = await getOutstandingByBuyer(creditShopId);
    expect(balances.some((b) => b.buyerName === 'Bad Debt')).toBe(false);
  });

  it('takes no payment once a debt is written off, and fixes the ones it had', async () => {
    // A payment form left open while someone else wrote the debt off used to
    // save, quietly shrinking the written-off figure (migration 0002, SC037).
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Stale Form', 50000);
    const paymentId = await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: creditDate(),
      amountCents: 10000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const sale = await getDeferredSale(creditShopId, saleId);
    await writeOffDeferredSale(admin, creditShopId, saleId, sale!.version, 'Gone', outDate);

    await expect(
      addDeferredPayment(member, creditShopId, {
        saleId,
        businessDate: creditDate(),
        amountCents: 5000,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'written_off' });
    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(40000);

    // The correction page says so before anyone tries.
    expect(
      (await loadCorrectable(creditShopId, 'credit-payment', paymentId))?.closedBecause,
    ).toMatch(/has been written off/);
  });

  it('refuses a member writing off a debt, in the app and in the database', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Not Yours', 50000);
    const sale = await getDeferredSale(creditShopId, saleId);
    await expect(
      writeOffDeferredSale(member, creditShopId, saleId, sale!.version, 'Gone', outDate),
    ).rejects.toMatchObject({ name: 'AuthorizationError' });
    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(50000);
  });

  it('says on the correction page that a closed period must be reopened first', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Closed Month', 50000);
    const periodId = await closePeriod(admin, creditShopId, outDate, outDate, null);
    try {
      expect((await loadCorrectable(creditShopId, 'credit-sale', saleId))?.closedBecause).toMatch(
        /closed period/,
      );
      // A credit sale was outside the guard altogether before migration 0003.
      await expect(
        voidRow(admin, creditShopId, 'deferred_sales', saleId, 1, 'Entered by mistake', outDate),
      ).rejects.toBeInstanceOf(ClosedPeriodError);
    } finally {
      await reopenPeriod(admin, creditShopId, periodId);
    }
    expect((await loadCorrectable(creditShopId, 'credit-sale', saleId))?.closedBecause).toBeNull();
  });

  it('refuses a second write-off of the same debt', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Twice Written', 50000);
    const sale = await getDeferredSale(creditShopId, saleId);
    await writeOffDeferredSale(admin, creditShopId, saleId, sale!.version, 'Gone', outDate);

    const after = await getDeferredSale(creditShopId, saleId);
    await expect(
      writeOffDeferredSale(admin, creditShopId, saleId, after!.version, 'Again', outDate),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it('corrects a sale that already has payments against it', async () => {
    // The case voiding cannot cover: a re-entered sale cannot be reattached to
    // money already received, because a payment's sale is fixed.
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Wrong Price', 100000, 3);
    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: creditDate(),
      amountCents: 90000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const before = await getDeferredSale(creditShopId, saleId);
    await correctDeferredSale(
      admin,
      creditShopId,
      {
        id: saleId,
        version: before!.version,
        businessDate: outDate,
        buyerId: await buyerIdFor('Wrong Price'),
        productId: creditProductId,
        sizeId: coffee.sizes.lb!,
        quantity: 3,
        unitPriceCents: 120000,
        dueDate: null,
        notes: 'price corrected',
      },
      'Correcting a test entry',
    );

    const after = await getDeferredSale(creditShopId, saleId);
    expect(after?.totalCents).toBe(360000);
    // The payment is still attached and still counted.
    expect(after?.paidCents).toBe(90000);
    expect(after?.outstandingCents).toBe(270000);
    expect(after?.version).toBe(before!.version + 1);
  });

  it('refuses a correction that would take a sale below what is paid', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Too Low', 100000, 3);
    await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: creditDate(),
      amountCents: 250000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const sale = await getDeferredSale(creditShopId, saleId);
    await expect(
      correctDeferredSale(
        admin,
        creditShopId,
        {
          id: saleId,
          version: sale!.version,
          businessDate: outDate,
          buyerId: await buyerIdFor('Too Low'),
          productId: creditProductId,
          sizeId: coffee.sizes.lb!,
          quantity: 1,
          unitPriceCents: 100000,
          dueDate: null,
          notes: null,
        },
        'Correcting a test entry',
      ),
      // SC006 since migration 0023. This refusal matched no phrase in the old
      // translation, so through the interface it was an error page.
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'below_paid' });
  });

  it('refuses a correction carrying a stale version', async () => {
    const outDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Stale Version', 100000);
    const sale = await getDeferredSale(creditShopId, saleId);

    const edit = {
      id: saleId,
      businessDate: outDate,
      buyerId: await buyerIdFor('Stale Version'),
      productId: creditProductId,
      sizeId: coffee.sizes.lb!,
      quantity: 1,
      unitPriceCents: 110000,
      dueDate: null,
      notes: null,
    };
    await correctDeferredSale(
      admin,
      creditShopId,
      { ...edit, version: sale!.version },
      'Correcting a test entry',
    );

    // Someone else's form still holds the old version.
    await expect(
      correctDeferredSale(
        admin,
        creditShopId,
        { ...edit, version: sale!.version },
        'Correcting a test entry',
      ),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it("corrects a payment, moving that day's revenue with it", async () => {
    const outDate = creditDate();
    const payDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Fat Finger', 500000);
    const paymentId = await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: payDate,
      amountCents: 200000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect((await getDay(creditShopId, payDate)).deferredRevenueCents).toBe(200000);

    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM deferred_payments WHERE id = $1',
      [paymentId],
    );
    await correctDeferredPayment(
      admin,
      creditShopId,
      { id: paymentId, version: rows[0]!.version, amountCents: 20000, notes: 'keyed wrong' },
      payDate,
      'Correcting a test entry',
    );

    expect((await getDay(creditShopId, payDate)).deferredRevenueCents).toBe(20000);
    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(480000);
  });

  it('restores the balance when a payment is voided', async () => {
    // Outstanding is computed, never stored, so undoing a payment cannot leave
    // a stale figure behind.
    const outDate = creditDate();
    const payDate = creditDate();
    const saleId = await sellOnCredit(outDate, 'Refund Buyer', 400000);
    const paymentId = await addDeferredPayment(member, creditShopId, {
      saleId,
      businessDate: payDate,
      amountCents: 400000,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(0);
    expect((await getDay(creditShopId, payDate)).deferredRevenueCents).toBe(400000);

    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM deferred_payments WHERE id = $1',
      [paymentId],
    );
    await voidRow(
      admin,
      creditShopId,
      'deferred_payments',
      paymentId,
      rows[0]!.version,
      'Bounced',
      payDate,
    );

    expect((await getDeferredSale(creditShopId, saleId))?.outstandingCents).toBe(400000);
    // And the revenue goes with it.
    expect((await getDay(creditShopId, payDate)).deferredRevenueCents).toBe(0);
  });

  it('ages debts and judges them overdue by the business day, not the UTC date', async () => {
    // Second review. From 8pm Eastern a debt due today showed as overdue and
    // every sale aged a day early, because the queries read the database's
    // UTC current_date. They take the business day now.
    const outDate = creditDate();
    const dueDate = creditDate();
    const saleId = await addDeferredSale(member, creditShopId, {
      businessDate: outDate,
      buyerId: await buyerIdFor('Due Today'),
      productId: creditProductId,
      sizeId: coffee.sizes.lb!,
      quantity: 1,
      unitPriceCents: 25000,
      dueDate,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    // Aged by the day given.
    expect((await getDeferredSale(creditShopId, saleId, dueDate))?.ageDays).toBe(1);

    // Due today is not overdue on its due date; it is the day after.
    const onTheDay = await getDeferredTotals(creditShopId, dueDate);
    const dayAfter = new Date(Date.parse(`${dueDate}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const late = await getDeferredTotals(creditShopId, dayAfter);
    expect(late.overdueCents - onTheDay.overdueCents).toBe(25000);
  });
});
