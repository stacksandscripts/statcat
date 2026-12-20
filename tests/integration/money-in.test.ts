import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { buildLedgerCsv } from '@/lib/reporting/ledger-export';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addMoneyIn, getMoneyInTotals, listMoneyIn, voidMoneyIn } from '@/lib/revenue/money-in';
import { moneyInInput } from '@/lib/revenue/schemas';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Money in that is not revenue (migration 0044): what the owner put in,
 * money borrowed, a supplier's refund. Never revenue; a refund comes off the
 * category it was spent under in profit and loss, the rest is listed under
 * the result; an entry is fixed and only voided (SC090). Its own shop, so
 * every total is the fixture's. Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const GPO = { gramsPerOunce: 28 as const };
const FROM = '2167-03-01';
const TO = '2167-03-31';

let owner: Pool;
let shopId: number;
let otherShop: number;
let rent: number;
let wages: number;
let landlord: number;
let stranger: number;
const userIds: string[] = [];
let member: Principal;
let admin: Principal;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `money-in-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

function entry(kind: string, date: string, amount: string, extra: Record<string, unknown> = {}) {
  return moneyInInput.parse({
    businessDate: date,
    kind,
    amountCents: amount,
    categoryId: kind === 'refund' ? String(rent) : '',
    payeeId: kind === 'refund' ? String(landlord) : '',
    notes: '',
    idempotencyKey: randomUUID(),
    ...extra,
  });
}

const versionOf = async (id: number) =>
  (await owner.query<{ version: number }>('SELECT version FROM money_in WHERE id = $1', [id]))
    .rows[0]!.version;

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = async (name: string) =>
    (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        name,
      ])
    ).rows[0]!.id;
  shopId = await shop(`Money In Fixture ${RUN}`);
  otherShop = await shop(`Money In Other ${RUN}`);
  const cat = async (name: string, pays = false) =>
    (
      await owner.query<{ id: number }>(
        `INSERT INTO expense_categories (name, normalized_key, pays_staff)
         VALUES ($1, lower($1), $2) RETURNING id::int`,
        [name, pays],
      )
    ).rows[0]!.id;
  rent = await cat(`Money Probe Rent ${RUN}`);
  wages = await cat(`Money Probe Wages ${RUN}`, true);
  landlord = await testPayee(owner, rent);
  stranger = (
    await owner.query<{ id: number }>(
      `INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
      [`Money Stranger ${RUN}`],
    )
  ).rows[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');

  // March: counter takings of 500.00 and rent of 300.00.
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, '2167-03-02', 50000)`,
    [shopId],
  );
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
     VALUES ($1, '2167-03-03', 30000, $2, $3)`,
    [shopId, rent, landlord],
  );
});

afterAll(async () => {
  for (const table of ['money_in', 'expenses', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [
      [shopId, otherShop],
    ]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR (table_name = 'expense_categories'
             AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Money Probe %')`,
    [[String(shopId), String(otherShop)]],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Money Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Money Probe %'`);
  await owner.query(`DELETE FROM payees WHERE name LIKE 'Money Stranger %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [
    [shopId, otherShop],
  ]);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [[shopId, otherShop]]);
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

async function refused(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  expect((error as LedgerRefusalError).reason).toBe('money_in_rules');
}

describe('money in that is not revenue', () => {
  it('is never revenue, and is listed under the result of profit and loss', async () => {
    const before = await getProfitAndLoss(shopId, FROM, TO, GPO);
    expect(before).toMatchObject({ revenueCents: 50000, expensesCents: 30000, paidIn: [] });

    await addMoneyIn(admin, shopId, entry('capital', '2167-03-05', '2,000.00'));
    await addMoneyIn(admin, shopId, entry('capital', '2167-03-06', '500.00'));
    await addMoneyIn(admin, shopId, entry('borrowed', '2167-03-07', '1,000.00'));
    await addMoneyIn(
      admin,
      shopId,
      entry('other', '2167-03-08', '12.50', { notes: 'Deposit back' }),
    );
    // Outside the range, so in no figure.
    await addMoneyIn(admin, shopId, entry('capital', '2167-04-01', '9.00'));

    const after = await getProfitAndLoss(shopId, FROM, TO, GPO);
    expect(after.paidIn).toEqual([
      { kind: 'capital', amountCents: 250000, entries: 2 },
      { kind: 'borrowed', amountCents: 100000, entries: 1 },
      { kind: 'other', amountCents: 1250, entries: 1 },
    ]);
    expect(after.paidInCents).toBe(351250);
    // Nothing else moved: it is not revenue and not a cost.
    expect({ ...after, paidIn: [], paidInCents: 0 }).toEqual(before);
    expect((await getRangeBreakdown(shopId, FROM, TO)).totalRevenueCents).toBe(50000);
    expect(await getMoneyInTotals(shopId, FROM, TO)).toEqual({
      capitalCents: 250000,
      borrowedCents: 100000,
      refundCents: 0,
      otherCents: 1250,
      incomeCents: 0,
    });
  });

  it('takes a supplier’s refund off the category it was spent under', async () => {
    const before = await getProfitAndLoss(shopId, FROM, TO, GPO);
    const id = await addMoneyIn(admin, shopId, entry('refund', '2167-03-10', '45.00'));
    const after = await getProfitAndLoss(shopId, FROM, TO, GPO);
    expect(after.expenses).toEqual([
      {
        categoryName: `Money Probe Rent ${RUN}`,
        amountCents: 30000 - 4500,
        entries: 1,
        refundCents: 4500,
      },
    ]);
    expect(after.expensesCents).toBe(25500);
    expect(after.netProfitCents).toBe(before.netProfitCents + 4500);
    expect(after.revenueCents).toBe(before.revenueCents);

    // A refund in a month with nothing spent under the category is a line below zero.
    await addMoneyIn(admin, shopId, entry('refund', '2167-05-10', '20.00'));
    const may = await getProfitAndLoss(shopId, '2167-05-01', '2167-05-31', GPO);
    expect(may.expenses).toEqual([
      {
        categoryName: `Money Probe Rent ${RUN}`,
        amountCents: -2000,
        entries: 0,
        refundCents: 2000,
      },
    ]);
    expect(may.netProfitCents).toBe(2000);

    // Voided, it comes off nothing.
    await voidMoneyIn(admin, shopId, id, await versionOf(id), 'Entered twice');
    expect((await getProfitAndLoss(shopId, FROM, TO, GPO)).expensesCents).toBe(30000);
  });

  it('lists entries newest first, voided ones marked, and exports the standing ones', async () => {
    const listed = await listMoneyIn(shopId, FROM, TO);
    expect(listed.map((row) => [row.businessDate, row.kind, row.amountCents, row.voided])).toEqual([
      ['2167-03-10', 'refund', 4500, true],
      ['2167-03-08', 'other', 1250, false],
      ['2167-03-07', 'borrowed', 100000, false],
      ['2167-03-06', 'capital', 50000, false],
      ['2167-03-05', 'capital', 200000, false],
    ]);
    expect(listed[0]).toMatchObject({
      voidReason: 'Entered twice',
      category: `Money Probe Rent ${RUN}`,
    });

    const { csv, rows } = await buildLedgerCsv('money-in', shopId, FROM, TO, {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' },
      shopName: 'Fixture',
      generatedAt: new Date('2167-04-01T00:00:00Z'),
      generatedBy: 'Reviewer',
      seesCost: false,
    });
    expect(rows).toBe(4);
    expect(csv).toContain('2167-03-05,Put in by the owner,2000.00,,,');
    expect(csv).toContain('2167-03-08,Other money in,12.50,,,Deposit back,');
    expect(csv).not.toContain('45.00');
  });

  it('is an administrator’s or the owner’s to record and void, in the shop it belongs to', async () => {
    await expect(
      addMoneyIn(member, shopId, entry('capital', '2167-03-12', '1.00')),
    ).rejects.toThrow();
    const id = await addMoneyIn(admin, shopId, entry('capital', '2167-03-12', '1.00'));
    await expect(
      voidMoneyIn(member, shopId, id, await versionOf(id), 'Not mine'),
    ).rejects.toThrow();
    await expect(
      voidMoneyIn(admin, otherShop, id, await versionOf(id), 'Wrong shop'),
    ).rejects.toThrow(/another shop/i);
    // A double submit records once.
    const twice = entry('capital', '2167-03-13', '2.00');
    expect(await addMoneyIn(admin, shopId, twice)).toBe(await addMoneyIn(admin, shopId, twice));
  });
});

describe('the rules the database keeps (SC090)', () => {
  it('asks a refund, and only a refund, for its supplier and category', async () => {
    expect(
      moneyInInput.safeParse({ ...entry('refund', '2167-03-14', '5.00'), categoryId: '' }).success,
    ).toBe(false);
    // The other kinds carry neither, whatever the form sent.
    expect(
      entry('capital', '2167-03-14', '5.00', {
        categoryId: String(rent),
        payeeId: String(landlord),
      }),
    ).toMatchObject({ categoryId: null, payeeId: null });
    await expect(
      owner.query(
        `INSERT INTO money_in (shop_id, business_date, kind, amount_cents, category_id, payee_id)
         VALUES ($1, '2167-03-14', 'capital', 500, $2, $3)`,
        [shopId, rent, landlord],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query(
        `INSERT INTO money_in (shop_id, business_date, kind, amount_cents)
         VALUES ($1, '2167-03-14', 'refund', 500)`,
        [shopId],
      ),
    ).rejects.toMatchObject({ code: 'SC090' });
  });

  it('refuses a refund under a category that pays staff, or from a supplier not paid under it', async () => {
    await refused(
      addMoneyIn(
        admin,
        shopId,
        entry('refund', '2167-03-15', '5.00', { categoryId: String(wages) }),
      ),
    );
    await refused(
      addMoneyIn(
        admin,
        shopId,
        entry('refund', '2167-03-15', '5.00', { payeeId: String(stranger) }),
      ),
    );
  });

  it('keeps an entry as written: only voided, once, with a reason, and never deleted', async () => {
    const id = await addMoneyIn(admin, shopId, entry('borrowed', '2167-03-16', '70.00'));
    for (const change of [
      'amount_cents = 7100',
      `business_date = '2167-03-17'`,
      `kind = 'capital'`,
      `notes = 'Changed'`,
    ]) {
      await expect(
        owner.query(`UPDATE money_in SET ${change} WHERE id = $1`, [id]),
        change,
      ).rejects.toMatchObject({ code: 'SC090' });
    }
    await expect(
      owner.query(`UPDATE money_in SET voided_at = now() WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'SC090' });
    await expect(owner.query('DELETE FROM money_in WHERE id = $1', [id])).rejects.toThrow();

    await voidMoneyIn(admin, shopId, id, await versionOf(id), 'Lender changed their mind');
    await expect(
      owner.query(`UPDATE money_in SET voided_at = NULL, void_reason = NULL WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'SC090' });
    await expect(voidMoneyIn(admin, shopId, id, await versionOf(id), 'Again')).rejects.toThrow(
      /Someone else changed|Reload/i,
    );

    const audit = await owner.query<{ operation: string }>(
      `SELECT operation FROM revenue_audit
        WHERE table_name = 'money_in' AND row_id = $1 ORDER BY id`,
      [String(id)],
    );
    expect(audit.rows.map((row) => row.operation)).toEqual(['INSERT', 'UPDATE']);
  });

  it('refuses an entry, or a void, in a closed period', async () => {
    const id = await addMoneyIn(admin, shopId, entry('capital', '2167-06-10', '30.00'));
    await owner.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end) VALUES ($1, '2167-06-01', '2167-06-30')`,
      [shopId],
    );
    await expect(addMoneyIn(admin, shopId, entry('capital', '2167-06-11', '1.00'))).rejects.toThrow(
      /closed/i,
    );
    await expect(voidMoneyIn(admin, shopId, id, await versionOf(id), 'Too late')).rejects.toThrow(
      /closed/i,
    );
  });
});
