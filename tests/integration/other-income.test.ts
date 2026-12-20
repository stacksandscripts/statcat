import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import { getFirstRecordedDate, getPeriods, getTotals } from '@/lib/reporting/queries';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { buildLedgerCsv } from '@/lib/reporting/ledger-export';
import { addMoneyIn, getMoneyInTotals, voidMoneyIn } from '@/lib/revenue/money-in';
import { getDay, getRecentDays } from '@/lib/revenue/queries';
import { moneyInInput } from '@/lib/revenue/schemas';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Other income that counts as revenue (migration 0054): money in of kind
 * 'income', such as rent received, a booking fee or a commission. Unlike the
 * other kinds of money in, it is revenue: the day, Reports and profit and
 * loss count it as "Other income", beside loan interest. Its own shop and
 * year, so every total is the fixture's. Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const GPO = { gramsPerOunce: 28 as const };
const FROM = '2176-06-01';
const TO = '2176-06-30';

let owner: Pool;
let shopId: number;
let rent: number;
const userIds: string[] = [];
let admin: Principal;

function income(date: string, amount: string, notes = 'Rent from the flat upstairs') {
  return moneyInInput.parse({
    businessDate: date,
    kind: 'income',
    amountCents: amount,
    categoryId: '',
    payeeId: '',
    notes,
    idempotencyKey: randomUUID(),
  });
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  shopId = (
    await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
      `Other Income Fixture ${RUN}`,
    ])
  ).rows[0]!.id;
  rent = (
    await owner.query<{ id: number }>(
      `INSERT INTO expense_categories (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
      [`Income Probe Rent ${RUN}`],
    )
  ).rows[0]!.id;
  const email = `other-income-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'admin', 'active') RETURNING id`,
    [email],
  );
  userIds.push(rows[0]!.id);
  admin = {
    id: rows[0]!.id,
    email,
    displayName: null,
    role: 'admin',
    status: 'active',
    mustChangePassword: false,
  };

  // June: counter takings of 400.00 on the 2nd, and 100.00 spent on the 3rd.
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, '2176-06-02', 40000)`,
    [shopId],
  );
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, '2176-06-03', 10000, $2, $3)`,
    [shopId, rent, await testPayee(owner, rent)],
  );
});

afterAll(async () => {
  for (const table of ['money_in', 'expenses', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [shopId]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1
         OR (table_name = 'expense_categories'
             AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Income Probe %')`,
    [String(shopId)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Income Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Income Probe %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('other income that counts as revenue', () => {
  it('is dated its own day and counted first, even with nothing else recorded', async () => {
    await addMoneyIn(admin, shopId, income('2176-06-01', '750.00'));
    expect(await getFirstRecordedDate(shopId)).toBe('2176-06-01');

    const day = await getDay(shopId, '2176-06-01');
    expect(day).toMatchObject({
      otherIncomeCents: 75000,
      totalRevenueCents: 75000,
      netCents: 75000,
    });
    const recent = await getRecentDays(shopId, 3, '2176-06-03');
    expect(
      recent.map((row) => [row.businessDate, row.otherIncomeCents, Number(row.totalRevenueCents)]),
    ).toEqual([
      ['2176-06-03', 0, 0],
      ['2176-06-02', 0, 40000],
      ['2176-06-01', 75000, 75000],
    ]);
    expect(recent.find((row) => row.businessDate === '2176-06-01')).toMatchObject({
      traded: true,
      hasEntry: true,
    });
  });

  it('adds to the revenue of Reports, the range breakdown and profit and loss', async () => {
    await addMoneyIn(admin, shopId, income('2176-06-15', '25.50', 'Booking fee'));

    const totals = await getTotals(shopId, FROM, TO);
    expect(totals).toMatchObject({
      counterRevenueCents: 40000,
      otherIncomeCents: 77550,
      totalRevenueCents: 117550,
      expensesCents: 10000,
      netCents: 107550,
    });
    const periods = await getPeriods(shopId, FROM, TO, 'month');
    expect(periods.map((row) => [row.otherIncomeCents, row.totalRevenueCents])).toEqual([
      [77550, 117550],
    ]);
    const breakdown = await getRangeBreakdown(shopId, FROM, TO);
    expect(breakdown).toMatchObject({ otherIncomeCents: 77550, totalRevenueCents: 117550 });

    const pl = await getProfitAndLoss(shopId, FROM, TO, GPO);
    expect(pl).toMatchObject({ otherIncomeCents: 77550, revenueCents: 117550 });
    // Revenue, so not listed again under money paid in below the result.
    expect(pl.paidIn).toEqual([]);
    expect(await getMoneyInTotals(shopId, FROM, TO)).toEqual({
      capitalCents: 0,
      borrowedCents: 0,
      refundCents: 0,
      otherCents: 0,
      incomeCents: 77550,
    });
  });

  it('leaves revenue once voided, while the other kinds of money in never enter it', async () => {
    const id = await addMoneyIn(admin, shopId, income('2176-06-20', '10.00', 'Commission'));
    expect((await getTotals(shopId, FROM, TO)).otherIncomeCents).toBe(78550);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM money_in WHERE id = $1',
      [id],
    );
    await voidMoneyIn(admin, shopId, id, rows[0]!.version, 'Paid next month');
    await addMoneyIn(
      admin,
      shopId,
      moneyInInput.parse({
        businessDate: '2176-06-21',
        kind: 'capital',
        amountCents: '1,000.00',
        categoryId: '',
        payeeId: '',
        notes: '',
        idempotencyKey: randomUUID(),
      }),
    );
    const totals = await getTotals(shopId, FROM, TO);
    expect(totals).toMatchObject({ otherIncomeCents: 77550, totalRevenueCents: 117550 });
    const pl = await getProfitAndLoss(shopId, FROM, TO, GPO);
    expect(pl.revenueCents).toBe(117550);
    expect(pl.paidIn).toEqual([{ kind: 'capital', amountCents: 100000, entries: 1 }]);
  });

  it('names no supplier or category, and the export calls it other income', async () => {
    const parsed = moneyInInput.parse({
      businessDate: '2176-06-22',
      kind: 'income',
      amountCents: '5.00',
      categoryId: String(rent),
      payeeId: '',
      notes: '',
      idempotencyKey: randomUUID(),
    });
    expect(parsed).toMatchObject({ categoryId: null, payeeId: null });
    await expect(
      owner.query(
        `INSERT INTO money_in (shop_id, business_date, kind, amount_cents, category_id)
         VALUES ($1, '2176-06-22', 'income', 500, $2)`,
        [shopId, rent],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'money_in_refund' });

    const { csv } = await buildLedgerCsv('money-in', shopId, FROM, TO, {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' },
      shopName: 'Fixture',
      generatedAt: new Date('2176-07-01T00:00:00Z'),
      generatedBy: 'Reviewer',
      seesCost: false,
    });
    expect(csv).toContain('2176-06-15,Other income,25.50,,,Booking fee,');
    expect(csv).toContain('Only other income, such as rent received, is revenue.');
  });
});
