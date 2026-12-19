import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import {
  PAUSED_REASON,
  PeriodAlreadyAddedError,
  addAllDueBills,
  addScheduledBill,
  createBillSchedule,
  dueBills,
  getBillSchedule,
  listBillSchedules,
  pauseBillSchedule,
  resumeBillSchedule,
  skipBillPeriod,
  updateBillSchedule,
  voidBillSkip,
} from '@/lib/revenue/bill-schedules';
import { getSupplierBill, voidSupplierBill } from '@/lib/revenue/bills';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { billScheduleInput, scheduledBillInput } from '@/lib/revenue/schemas';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Repeating bills (migration 0033): a schedule lists each period as it comes
 * due, a period is added as an ordinary bill at most once or skipped with a
 * reason, and the database holds who may set one up and which periods it can
 * take. Its own shops, so every list is the fixture's. Every name and figure
 * is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let app: Pool;
let shopId: number;
let otherShop: number;
let category: number;
let wages: number;
let payee: number;
let stranger: number;
const userIds: string[] = [];
let member: Principal;
let admin: Principal;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `schedules-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

function schedule(extra: Record<string, unknown> = {}) {
  return billScheduleInput.parse({
    categoryId: String(category),
    payeeId: String(payee),
    cycle: 'monthly',
    firstDate: '2166-01-31',
    endsOn: '',
    dueDays: '10',
    amountCents: '1,200.00',
    amountVaries: '',
    paidAutomatically: '',
    notes: '',
    idempotencyKey: randomUUID(),
    ...extra,
  });
}

function periodBill(scheduleId: number, periodDate: string, amount: string, due = periodDate) {
  return scheduledBillInput.parse({
    scheduleId: String(scheduleId),
    periodDate,
    dueDate: due,
    amountCents: amount,
    reference: '',
    idempotencyKey: randomUUID(),
  });
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
  const shop = async (name: string) =>
    (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        name,
      ])
    ).rows[0]!.id;
  shopId = await shop(`Schedules Fixture ${RUN}`);
  otherShop = await shop(`Schedules Other ${RUN}`);
  const cat = async (name: string, pays = false) =>
    (
      await owner.query<{ id: number }>(
        `INSERT INTO expense_categories (name, normalized_key, pays_staff)
         VALUES ($1, lower($1), $2) RETURNING id::int`,
        [name, pays],
      )
    ).rows[0]!.id;
  category = await cat(`Schedules Probe Rent ${RUN}`);
  wages = await cat(`Schedules Probe Wages ${RUN}`, true);
  payee = await testPayee(owner, category);
  stranger = (
    await owner.query<{ id: number }>(
      `INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
      [`Schedules Stranger ${RUN}`],
    )
  ).rows[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
});

afterAll(async () => {
  const shops = [shopId, otherShop];
  for (const table of ['expenses', 'supplier_bills']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query(
    'ALTER TABLE bill_schedule_skips DISABLE TRIGGER bill_schedule_skips_no_delete',
  );
  await owner.query(
    `DELETE FROM bill_schedule_skips WHERE schedule_id IN
       (SELECT id FROM bill_schedules WHERE shop_id = ANY($1::bigint[]))`,
    [shops],
  );
  await owner.query('ALTER TABLE bill_schedule_skips ENABLE TRIGGER bill_schedule_skips_no_delete');
  await owner.query('ALTER TABLE bill_schedules DISABLE TRIGGER bill_schedules_no_delete');
  await owner.query('DELETE FROM bill_schedules WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE bill_schedules ENABLE TRIGGER bill_schedules_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE table_name IN ('bill_schedules', 'bill_schedule_skips', 'supplier_bills', 'expenses')
        AND actor_id = ANY($1::uuid[])`,
    [userIds],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Schedules Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Schedules Probe %'`);
  await owner.query(`DELETE FROM payees WHERE name LIKE 'Schedules Stranger %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  await deleteOrphanTestAudit(owner);
  await app.end();
  await owner.end();
  await closeDatabase();
});

async function refused(promise: Promise<unknown>, reason: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  expect((error as LedgerRefusalError).reason).toBe(reason);
}

describe('a repeating bill', () => {
  it('lists each period as it comes due, and a period added is an ordinary bill', async () => {
    const id = await createBillSchedule(admin, shopId, schedule());
    const due = (today: string) =>
      listBillSchedules(shopId).then((all) =>
        dueBills(
          all.filter((each) => each.id === id),
          today,
        ),
      );
    expect(await due('2166-01-30')).toEqual([]);
    expect((await due('2166-03-31')).map((bill) => [bill.periodDate, bill.dueDate])).toEqual([
      ['2166-01-31', '2166-02-10'],
      ['2166-02-28', '2166-03-10'],
      ['2166-03-31', '2166-04-10'],
    ]);

    const billId = await addScheduledBill(
      member,
      shopId,
      periodBill(id, '2166-02-28', '1,250.00', '2166-03-10'),
    );
    const { bill } = (await getSupplierBill(shopId, billId))!;
    expect(bill).toMatchObject({
      businessDate: '2166-02-28',
      dueDate: '2166-03-10',
      payeeId: payee,
      categoryId: category,
      amountCents: 125_000,
      status: 'open',
    });
    expect((await due('2166-03-31')).map((each) => each.periodDate)).toEqual([
      '2166-01-31',
      '2166-03-31',
    ]);
  });

  it('adds a period once, however many times it is added', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2166-05-01' }));
    const results = await Promise.allSettled([
      addScheduledBill(member, shopId, periodBill(id, '2166-05-01', '10.00')),
      addScheduledBill(member, shopId, periodBill(id, '2166-05-01', '10.00')),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected');
    expect((failure as PromiseRejectedResult).reason).toBeInstanceOf(PeriodAlreadyAddedError);

    // Voided, it can be added again.
    const { rows } = await owner.query<{ id: number; version: number }>(
      'SELECT id::int, version FROM supplier_bills WHERE schedule_id = $1',
      [id],
    );
    await voidSupplierBill(
      admin,
      shopId,
      rows[0]!.id,
      rows[0]!.version,
      'Wrong amount',
      '2166-05-01',
    );
    await addScheduledBill(member, shopId, periodBill(id, '2166-05-01', '12.00'));
  });

  it('takes only its own periods, in its shop, from its payee (SC073)', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2166-06-15' }));
    // Not a period: the 16th, and before the first.
    await refused(
      addScheduledBill(member, shopId, periodBill(id, '2166-07-16', '1.00')),
      'schedule_period',
    );
    await refused(
      addScheduledBill(member, shopId, periodBill(id, '2166-05-15', '1.00')),
      'schedule_period',
    );
    // Another shop's form cannot reach it.
    await expect(
      addScheduledBill(member, otherShop, periodBill(id, '2166-06-15', '1.00')),
    ).rejects.toThrow(/another shop/);
    // Nor can a bill written straight in name another payee, even one paid
    // under the category, or move its period.
    const another = (
      await owner.query<{ id: number }>(
        `INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
        [`Schedules Stranger Tagged ${RUN}`],
      )
    ).rows[0]!.id;
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      another,
      category,
    ]);
    await expect(
      owner.query(
        `INSERT INTO supplier_bills (shop_id, business_date, due_date, payee_id, category_id,
                                     amount_cents, schedule_id, period_date)
         VALUES ($1, '2166-06-15', '2166-06-15', $2, $3, 100, $4, '2166-06-15')`,
        [shopId, another, category, id],
      ),
    ).rejects.toMatchObject({ code: 'SC073' });
    const billId = await addScheduledBill(member, shopId, periodBill(id, '2166-06-15', '1.00'));
    await expect(
      owner.query(`UPDATE supplier_bills SET period_date = '2166-07-15' WHERE id = $1`, [billId]),
    ).rejects.toMatchObject({ code: 'SC073' });
  });

  it('skips a period with a reason, which then takes no bill, nor skips one that has a bill', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2166-08-01' }));
    await skipBillPeriod(member, shopId, {
      scheduleId: id,
      periodDate: '2166-08-01',
      reason: 'Waived',
    });
    await refused(
      addScheduledBill(member, shopId, periodBill(id, '2166-08-01', '1.00')),
      'schedule_period',
    );
    await addScheduledBill(member, shopId, periodBill(id, '2166-09-01', '1.00'));
    await refused(
      skipBillPeriod(member, shopId, { scheduleId: id, periodDate: '2166-09-01', reason: 'Oops' }),
      'schedule_period',
    );
    const found = (await getBillSchedule(shopId, id))!;
    expect([...found.taken].sort()).toEqual(['2166-08-01', '2166-09-01']);
    expect(found.used).toBe(true);
  });

  it('records the payment with the bill when it is paid automatically', async () => {
    const id = await createBillSchedule(
      admin,
      shopId,
      schedule({
        firstDate: '2166-10-03',
        dueDays: '2',
        paidAutomatically: 'on',
        amountCents: '45.99',
      }),
    );
    // The amount and due day are the schedule's, whatever the form sent.
    const billId = await addScheduledBill(
      member,
      shopId,
      periodBill(id, '2166-10-03', '1.00', '2166-10-20'),
    );
    const { bill, payments } = (await getSupplierBill(shopId, billId))!;
    expect(bill).toMatchObject({ amountCents: 4_599, dueDate: '2166-10-05', status: 'paid' });
    expect(payments.map((each) => [each.businessDate, each.amountCents])).toEqual([
      ['2166-10-05', 4_599],
    ]);
  });

  it('adds every known period due at once, passing over those that vary', async () => {
    const shop = otherShop;
    const fixed = await createBillSchedule(
      admin,
      shop,
      schedule({ cycle: 'weekly', firstDate: '2167-01-01' }),
    );
    await createBillSchedule(
      admin,
      shop,
      schedule({ firstDate: '2167-01-02', amountCents: '', amountVaries: 'on' }),
    );
    expect(await addAllDueBills(member, shop, '2167-01-15')).toEqual({ added: 3, refused: [] });
    // Again: nothing left to add.
    expect(await addAllDueBills(member, shop, '2167-01-15')).toEqual({ added: 0, refused: [] });
    const left = dueBills(await listBillSchedules(shop), '2167-01-15');
    expect(left.map((bill) => [bill.periodDate, bill.amountCents])).toEqual([['2167-01-02', null]]);
    expect((await getBillSchedule(shop, fixed))!.taken.size).toBe(3);
  });

  it('skips what fell while paused, with "Paused" as the reason', async () => {
    const id = await createBillSchedule(
      admin,
      shopId,
      schedule({ cycle: 'weekly', firstDate: '2167-03-01' }),
    );
    let found = (await getBillSchedule(shopId, id))!;
    await pauseBillSchedule(admin, shopId, id, found.version, '2167-03-10');
    found = (await getBillSchedule(shopId, id))!;
    expect(found.pausedOn).toBe('2167-03-10');
    expect(dueBills([found], '2167-04-01').map((bill) => bill.periodDate)).toEqual([
      '2167-03-01',
      '2167-03-08',
    ]);
    expect(await resumeBillSchedule(admin, shopId, id, found.version, '2167-03-29')).toBe(2);
    const { rows } = await owner.query<{ period: string; reason: string }>(
      `SELECT period_date::text AS period, reason FROM bill_schedule_skips
        WHERE schedule_id = $1 ORDER BY period_date`,
      [id],
    );
    expect(rows).toEqual([
      { period: '2167-03-15', reason: PAUSED_REASON },
      { period: '2167-03-22', reason: PAUSED_REASON },
    ]);
    found = (await getBillSchedule(shopId, id))!;
    expect(found.pausedOn).toBeNull();
    expect(dueBills([found], '2167-03-29').map((bill) => bill.periodDate)).toEqual([
      '2167-03-01',
      '2167-03-08',
      '2167-03-29',
    ]);
  });
});

describe('who sets one up, and what it names (SC072)', () => {
  it('refuses a member at the database, not only in the app', async () => {
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [member.id]);
      await client.query(`SELECT set_config('app.actor_role', 'member', true)`);
      await expect(
        client.query(
          `INSERT INTO bill_schedules (shop_id, payee_id, category_id, cycle, first_date)
           VALUES ($1, $2, $3, 'monthly', '2166-01-01')`,
          [shopId, payee, category],
        ),
      ).rejects.toMatchObject({ code: 'SC072' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('names a payee paid under its category, which does not pay staff', async () => {
    await refused(
      createBillSchedule(admin, shopId, schedule({ payeeId: String(stranger) })),
      'bill_payee',
    );
    await refused(
      createBillSchedule(admin, shopId, schedule({ categoryId: String(wages) })),
      'bill_category',
    );
  });

  it('applies a change to bills added after it, and fixes its timing once used', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2168-01-01' }));
    let found = (await getBillSchedule(shopId, id))!;
    // Unused, its timing can still change.
    const { idempotencyKey: _key, ...input } = schedule({ firstDate: '2168-01-05' });
    await updateBillSchedule(admin, shopId, id, found.version, input);
    const first = await addScheduledBill(member, shopId, periodBill(id, '2168-01-05', '1,200.00'));

    found = (await getBillSchedule(shopId, id))!;
    await updateBillSchedule(admin, shopId, id, found.version, {
      ...input,
      amountCents: 130_000,
    });
    found = (await getBillSchedule(shopId, id))!;
    expect(found.amountCents).toBe(130_000);
    expect((await getSupplierBill(shopId, first))!.bill.amountCents).toBe(120_000);

    await refused(
      updateBillSchedule(admin, shopId, id, found.version, { ...input, cycle: 'weekly' }),
      'schedule_fixed',
    );
    await refused(
      updateBillSchedule(admin, shopId, id, found.version, { ...input, firstDate: '2168-01-06' }),
      'schedule_fixed',
    );
    await expect(
      owner.query('UPDATE bill_schedules SET shop_id = $2 WHERE id = $1', [id, otherShop]),
    ).rejects.toMatchObject({ code: 'SC089' });
  });
});

describe('a skipped or paused period (review, 2026-12-18)', () => {
  it('takes a skip back when an administrator voids it, with a reason', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2168-02-01' }));
    await skipBillPeriod(member, shopId, {
      scheduleId: id,
      periodDate: '2168-02-01',
      reason: 'Invented: skipped by mistake',
    });
    expect(dueBills([(await getBillSchedule(shopId, id))!], '2168-02-15')).toEqual([]);
    // A member may skip, but only an administrator or the owner takes one back.
    await expect(
      voidBillSkip(member, shopId, { scheduleId: id, periodDate: '2168-02-01', reason: 'Oops' }),
    ).rejects.toThrow();
    await voidBillSkip(admin, shopId, {
      scheduleId: id,
      periodDate: '2168-02-01',
      reason: 'Invented: rent was due after all',
    });
    const found = (await getBillSchedule(shopId, id))!;
    expect(dueBills([found], '2168-02-15').map((bill) => bill.periodDate)).toEqual(['2168-02-01']);
    // Its timing stays fixed: a period was skipped once.
    expect(found.used).toBe(true);
    await addScheduledBill(member, shopId, periodBill(id, '2168-02-01', '1,200.00'));
    // And the period can be skipped again later, once its bill is voided.
    const { rows } = await owner.query<{ voided: boolean }>(
      `SELECT voided_at IS NOT NULL AS voided FROM bill_schedule_skips WHERE schedule_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ voided: true }]);
  });

  it('takes no bill for a period on or after the day it was paused', async () => {
    const id = await createBillSchedule(admin, shopId, schedule({ firstDate: '2168-05-01' }));
    const found = (await getBillSchedule(shopId, id))!;
    await pauseBillSchedule(admin, shopId, id, found.version, '2168-06-15');
    await addScheduledBill(member, shopId, periodBill(id, '2168-06-01', '1,200.00'));
    await refused(
      addScheduledBill(member, shopId, periodBill(id, '2168-07-01', '1,200.00')),
      'schedule_period',
    );
  });
});
