import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { addExpense } from '@/lib/revenue/mutations';
import {
  createReferenceRow,
  listReferenceRows,
  mergeReferenceRows,
} from '@/lib/revenue/reference-data';
import { listStaff } from '@/lib/revenue/staff';
import {
  getAdvanceOwed,
  getAdvancesOwed,
  getPaidThrough,
  getPayDue,
  getPayPayments,
  getPayPeople,
  getPayPerson,
  listLinkableAccounts,
  PayProfileError,
  savePayProfile,
  type PayProfile,
} from '@/lib/revenue/pay';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { withActor } from '@/lib/db/tx';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Staff profiles and the Pay page's figures (migration 0023), against a real
 * database.
 *
 *  - a person added from a shop's list works in that shop, and is offered and
 *    listed there only;
 *  - salary names someone who works in its shop (SC058);
 *  - pay terms, the account and "every shop" are the owner's (SC057);
 *  - the Pay page adds a person's pay up across shops.
 *
 * Two shops of its own, so every figure read back is this file's alone.
 * Every name and amount is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FIXTURES = ['Pay Fixture East', 'Pay Fixture West'] as const;

let owner: Pool;
let east: number;
let west: number;
let ownerUser: Principal;
let admin: Principal;
let member: Principal;
let salary: number;
const userIds: string[] = [];

const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dayCounter = 0;
function nextDay(): string {
  dayCounter += 1;
  return new Date(Date.UTC(2190, 0, 1) + (RUN_OFFSET * 7 + dayCounter) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
const FROM = '2190-01-01';
const TO = '2240-12-31';

async function makeUser(role: 'member' | 'admin' | 'owner'): Promise<Principal> {
  const email = `pay-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  userIds.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function clearFixture(): Promise<void> {
  const shops = [east, west].filter(Boolean);
  if (shops.length === 0) return;
  await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
  try {
    await owner.query('DELETE FROM expenses WHERE shop_id = ANY($1::bigint[])', [shops]);
  } finally {
    await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
        WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])`,
      [shops.map(String)],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  const shop = async (name: string) => {
    await owner.query(
      `INSERT INTO shops (name) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM shops WHERE name = $1)`,
      [name],
    );
    const { rows } = await owner.query<{ id: number }>(
      'SELECT min(id)::int AS id FROM shops WHERE name = $1',
      [name],
    );
    return rows[0]!.id;
  };
  east = await shop(FIXTURES[0]);
  west = await shop(FIXTURES[1]);
  await clearFixture();
  ownerUser = await makeUser('owner');
  admin = await makeUser('admin');
  member = await makeUser('member');
  salary = (
    await owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
    )
  ).rows[0]!.id;
});

afterAll(async () => {
  await clearFixture();
  await owner.query('UPDATE staff SET user_id = NULL WHERE user_id = ANY($1::uuid[])', [userIds]);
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

async function person(shopId = east): Promise<{ id: number; name: string }> {
  const name = `Pay Person ${randomUUID().slice(0, 8)}`;
  return { id: (await createReferenceRow(member, 'staff', shopId, name)).id, name };
}

function pay(shopId: number, staffId: number, amountCents: number, by = member): Promise<number> {
  return addExpense(by, shopId, {
    businessDate: nextDay(),
    amountCents,
    categoryId: salary,
    staffId,
    payeeId: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

async function profileOf(id: number): Promise<PayProfile & { version: number }> {
  const found = (await getPayPerson(id))!;
  return {
    payCents: found.payCents,
    payCycle: found.payCycle,
    startedOn: found.startedOn,
    endedOn: found.endedOn,
    allShops: found.allShops,
    shopIds: found.shopIds,
    userId: found.userId,
    version: found.version,
  };
}

describe('where a person works', () => {
  it('puts someone added from a shop’s list in that shop, and offers them there only', async () => {
    const who = await person(east);
    expect(await getPayPerson(who.id)).toMatchObject({ allShops: false, shopIds: [east] });

    expect(await listStaff(east)).toContainEqual(who);
    expect(await listStaff(west)).not.toContainEqual(who);
    const listed = async (shopId: number) =>
      (await listReferenceRows('staff', shopId)).map((row) => row.id);
    expect(await listed(east)).toContain(who.id);
    expect(await listed(west)).not.toContain(who.id);
  });

  it('adds the shop when a name already on the list is added from another shop', async () => {
    const who = await person(east);
    const again = await createReferenceRow(member, 'staff', west, who.name);
    expect(again).toMatchObject({ id: who.id, created: false });
    expect((await getPayPerson(who.id))!.shopIds).toEqual([east, west].sort((a, b) => a - b));
  });

  it('refuses salary that names someone who does not work in the shop (SC058)', async () => {
    const who = await person(east);
    await expect(pay(east, who.id, 90_00)).resolves.toBeGreaterThan(0);
    const refused = await pay(west, who.id, 90_00).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LedgerRefusalError);
    expect((refused as LedgerRefusalError).reason).toBe('staff_not_in_shop');
  });

  it('takes salary anywhere for someone who works in every shop', async () => {
    const who = await person(east);
    const { version, ...profile } = await profileOf(who.id);
    await savePayProfile(ownerUser, who.id, version, { ...profile, allShops: true });
    await expect(pay(west, who.id, 75_00)).resolves.toBeGreaterThan(0);
  });

  it('gives the person kept in a merge every shop the other worked or was paid in', async () => {
    const from = await person(west);
    const into = await person(east);
    const paid = await pay(west, from.id, 60_00);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM staff WHERE id = $1',
      [from.id],
    );
    await mergeReferenceRows(ownerUser, 'staff', east, from.id, into.id, rows[0]!.version);
    expect((await getPayPerson(into.id))!.shopIds).toEqual([east, west].sort((a, b) => a - b));
    const moved = await owner.query<{ staff_id: number }>(
      'SELECT staff_id::int FROM expenses WHERE id = $1',
      [paid],
    );
    expect(moved.rows[0]!.staff_id).toBe(into.id);
  });
});

describe('a pay profile is the owner’s (SC057)', () => {
  it('saves and reads back the terms, the shops and the account', async () => {
    const who = await person(east);
    const { version } = await profileOf(who.id);
    expect(await listLinkableAccounts(who.id)).toContainEqual(
      expect.objectContaining({ id: member.id }),
    );
    await savePayProfile(ownerUser, who.id, version, {
      payCents: 450_00,
      payCycle: 'weekly',
      startedOn: '2190-01-06',
      endedOn: null,
      allShops: false,
      shopIds: [east, west],
      userId: member.id,
    });
    expect(await getPayPerson(who.id)).toMatchObject({
      payCents: 450_00,
      payCycle: 'weekly',
      startedOn: '2190-01-06',
      endedOn: null,
      allShops: false,
      shopIds: [east, west].sort((a, b) => a - b),
      userId: member.id,
    });

    // Taking a shop away switches it off, and clears nothing else.
    const next = await profileOf(who.id);
    await savePayProfile(ownerUser, who.id, next.version, { ...next, shopIds: [west] });
    expect((await getPayPerson(who.id))!.shopIds).toEqual([west]);
    const kept = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM staff_shops WHERE staff_id = $1',
      [who.id],
    );
    expect(kept.rows[0]!.n).toBe(2);
  });

  it('refuses an administrator and a member, in the app and in the database', async () => {
    const who = await person(east);
    const { version, ...profile } = await profileOf(who.id);
    for (const actor of [admin, member]) {
      await expect(
        savePayProfile(actor, who.id, version, { ...profile, payCents: 300_00 }),
      ).rejects.toBeInstanceOf(PayProfileError);
      for (const change of [
        'pay_cents = 30000',
        `pay_cycle = 'monthly'`,
        `started_on = '2190-02-01'`,
        'all_shops = true',
        `user_id = '${actor.id}'`,
      ]) {
        await expect(
          withActor(actor, (client) =>
            client.query(`UPDATE staff SET ${change} WHERE id = $1`, [who.id]),
          ),
        ).rejects.toMatchObject({ code: 'SC057' });
      }
    }
    expect(await getPayPerson(who.id)).toMatchObject({ payCents: null, allShops: false });
  });

  it('still lets anyone who keeps the lists rename a person', async () => {
    const who = await person(east);
    await expect(
      withActor(member, (client) =>
        client.query(`UPDATE staff SET name = name || ' B' WHERE id = $1`, [who.id]),
      ),
    ).resolves.toBeTruthy();
  });

  it('needs a shop, and links an account to one person only', async () => {
    const first = await person(east);
    const second = await person(east);
    const a = await profileOf(first.id);
    await expect(
      savePayProfile(ownerUser, first.id, a.version, { ...a, shopIds: [] }),
    ).rejects.toBeInstanceOf(PayProfileError);

    await savePayProfile(ownerUser, first.id, a.version, { ...a, userId: admin.id });
    const b = await profileOf(second.id);
    await expect(
      savePayProfile(ownerUser, second.id, b.version, { ...b, userId: admin.id }),
    ).rejects.toThrow('already linked');
    // Offered to nobody else, and still to the person who has it.
    const offered = async (id: number) => (await listLinkableAccounts(id)).map((row) => row.id);
    expect(await offered(second.id)).not.toContain(admin.id);
    expect(await offered(first.id)).toContain(admin.id);
  });
});

describe('the Pay page’s figures', () => {
  it('adds a person’s pay up across shops, and lists each payment with its shop', async () => {
    const who = await person(east);
    await createReferenceRow(member, 'staff', west, who.name);
    await pay(east, who.id, 200_00);
    await pay(east, who.id, 50_00);
    await pay(west, who.id, 125_00);

    const row = (await getPayPeople(FROM, TO)).find((each) => each.id === who.id)!;
    expect(row).toMatchObject({ payments: 3, paidCents: 375_00, isActive: true });
    expect(row.lastPaidOn).not.toBeNull();

    const payments = await getPayPayments(who.id, FROM, TO);
    expect(payments.map((payment) => [payment.shopId, payment.amountCents])).toEqual([
      [west, 125_00],
      [east, 50_00],
      [east, 200_00],
    ]);
    expect(payments[0]!.shopName).toBe(FIXTURES[1]);

    // Outside the range: still listed, with nothing paid, and the last day kept.
    const outside = (await getPayPeople('2189-01-01', '2189-12-31')).find(
      (each) => each.id === who.id,
    )!;
    expect(outside).toMatchObject({ payments: 0, paidCents: 0, lastPaidOn: row.lastPaidOn });
  });

  it('leaves a voided payment out', async () => {
    const who = await person(east);
    const id = await pay(east, who.id, 80_00);
    await owner.query(
      `UPDATE expenses SET voided_at = now(), void_reason = 'entered twice' WHERE id = $1`,
      [id],
    );
    const row = (await getPayPeople(FROM, TO)).find((each) => each.id === who.id)!;
    expect(row).toMatchObject({ payments: 0, paidCents: 0, lastPaidOn: null });
    expect(await getPayPayments(who.id, FROM, TO)).toEqual([]);
  });
});

describe('who is due (migration 0024)', () => {
  async function weekly(payCents = 300_00): Promise<{ id: number; name: string }> {
    const who = await person(east);
    const current = await profileOf(who.id);
    await savePayProfile(ownerUser, who.id, current.version, {
      ...current,
      payCents,
      payCycle: 'weekly',
    });
    return who;
  }
  const paid = (
    staffId: number,
    businessDate: string,
    detail: {
      payKind?: 'regular' | 'bonus';
      payPeriodStart?: string | null;
      payPeriodEnd?: string | null;
    } = {},
  ) =>
    addExpense(ownerUser, east, {
      businessDate,
      amountCents: 300_00,
      categoryId: salary,
      staffId,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
      ...detail,
    });

  it('expects the week after the last day regular pay covered', async () => {
    const who = await weekly();
    const paidOn = nextDay();
    await paid(who.id, paidOn, {
      payKind: 'regular',
      payPeriodStart: '2190-03-01',
      payPeriodEnd: '2190-03-07',
    });
    expect(await getPaidThrough(who.id)).toBe('2190-03-07');
    const due = (await getPayDue('2190-03-20')).find((each) => each.id === who.id)!;
    expect(due).toMatchObject({
      payCents: 300_00,
      payCycle: 'weekly',
      paidThrough: '2190-03-07',
      period: { start: '2190-03-08', end: '2190-03-14' },
    });
    // Kept on the payment, to read back.
    expect((await getPayPayments(who.id, FROM, TO))[0]).toMatchObject({
      payKind: 'regular',
      payPeriodStart: '2190-03-01',
      payPeriodEnd: '2190-03-07',
    });
  });

  it('follows the day paid when salary names no period, as from the expense forms', async () => {
    const who = await weekly();
    const paidOn = nextDay();
    await pay(east, who.id, 300_00);
    const through = (await getPaidThrough(who.id))!;
    expect(through >= paidOn).toBe(true);
    expect((await getPayPayments(who.id, FROM, TO))[0]).toMatchObject({
      payKind: 'regular',
      payPeriodStart: null,
      payPeriodEnd: null,
    });
  });

  it('is not moved on by a bonus, or by a payment since voided', async () => {
    const who = await weekly();
    await paid(who.id, nextDay(), {
      payKind: 'regular',
      payPeriodStart: '2190-03-01',
      payPeriodEnd: '2190-03-07',
    });
    await paid(who.id, '2230-01-01', { payKind: 'bonus' });
    const mistake = await paid(who.id, nextDay(), {
      payKind: 'regular',
      payPeriodStart: '2190-03-08',
      payPeriodEnd: '2190-03-14',
    });
    await owner.query(
      `UPDATE expenses SET voided_at = now(), void_reason = 'entered twice' WHERE id = $1`,
      [mistake],
    );
    expect(await getPaidThrough(who.id)).toBe('2190-03-07');
  });

  it('lists only people in use with a usual amount and a fixed cycle', async () => {
    const dueOne = await weekly();
    const noTerms = await person(east);
    const retired = await weekly();
    await owner.query('UPDATE staff SET is_active = false WHERE id = $1', [retired.id]);
    const ids = (await getPayDue('2190-03-20')).map((each) => each.id);
    expect(ids).toContain(dueOne.id);
    expect(ids).not.toContain(noTerms.id);
    expect(ids).not.toContain(retired.id);
  });

  it('keeps pay details off an expense that names nobody, and a period whole and in order', async () => {
    const who = await weekly();
    const insert = (columns: string, values: string) =>
      owner.query(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, created_by,
                               updated_by, staff_id, ${columns})
         VALUES ($1, $2, 1000, $3, $4, $4, $5, ${values})`,
        [east, nextDay(), salary, ownerUser.id, who.id],
      );
    await expect(insert('pay_kind', `'commission'`)).rejects.toMatchObject({
      constraint: 'expenses_pay_kind',
    });
    await expect(insert('pay_period_start', `'2190-03-01'`)).rejects.toMatchObject({
      constraint: 'expenses_pay_period',
    });
    await expect(
      insert('pay_period_start, pay_period_end', `'2190-03-07', '2190-03-01'`),
    ).rejects.toMatchObject({ constraint: 'expenses_pay_period' });

    // Rent names a payee, not a person: it can carry no pay kind.
    const rent = (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM expense_categories
          WHERE NOT pays_staff AND is_active AND system_key IS NULL ORDER BY id LIMIT 1`,
      )
    ).rows[0]!.id;
    await expect(
      owner.query(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, created_by,
                               updated_by, payee_id, pay_kind)
         VALUES ($1, $2, 1000, $3, $4, $4, $5, 'bonus')`,
        [east, nextDay(), rent, ownerUser.id, await testPayee(owner, rent)],
      ),
    ).rejects.toMatchObject({ constraint: 'expenses_pay_needs_staff' });
  });
});

describe('advances on pay (migration 0025)', () => {
  const record = (
    staffId: number,
    amountCents: number,
    detail: { payKind: 'regular' | 'bonus' | 'advance'; advanceSettledCents?: number | null },
    by = ownerUser,
  ) =>
    addExpense(by, east, {
      businessDate: nextDay(),
      amountCents,
      categoryId: salary,
      staffId,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
      ...detail,
    });
  const voidIt = (id: number) =>
    withActor(ownerUser, (client) =>
      client.query(
        `UPDATE expenses SET voided_at = now(), voided_by = $2, void_reason = 'entered twice'
          WHERE id = $1`,
        [id, ownerUser.id],
      ),
    );

  it('owes what was advanced, less what later pay took off', async () => {
    const who = await person(east);
    expect(await getAdvanceOwed(who.id)).toBe(0);

    await record(who.id, 100_00, { payKind: 'advance' });
    expect(await getAdvanceOwed(who.id)).toBe(100_00);
    expect((await getAdvancesOwed()).find((each) => each.id === who.id)).toMatchObject({
      owedCents: 100_00,
    });

    // Paid 240 after 60 came off: the expense is what left the till.
    await record(who.id, 240_00, { payKind: 'regular', advanceSettledCents: 60_00 });
    expect(await getAdvanceOwed(who.id)).toBe(40_00);
    const [latest] = await getPayPayments(who.id, FROM, TO);
    expect(latest).toMatchObject({
      payKind: 'regular',
      amountCents: 240_00,
      advanceSettledCents: 60_00,
    });
    // Every amount is counted once: 100 advanced and 240 paid.
    const row = (await getPayPeople(FROM, TO)).find((each) => each.id === who.id)!;
    expect(row.paidCents).toBe(340_00);

    await record(who.id, 260_00, { payKind: 'regular', advanceSettledCents: 40_00 });
    expect(await getAdvanceOwed(who.id)).toBe(0);
    expect((await getAdvancesOwed()).some((each) => each.id === who.id)).toBe(false);
  });

  it('does not move the next pay on', async () => {
    const who = await person(east);
    await record(who.id, 100_00, { payKind: 'advance' });
    expect(await getPaidThrough(who.id)).toBeNull();
  });

  it('refuses pay that takes off more than is owed (SC059)', async () => {
    const who = await person(east);
    await expect(
      record(who.id, 200_00, { payKind: 'regular', advanceSettledCents: 10_00 }),
    ).rejects.toBeInstanceOf(LedgerRefusalError);
    await record(who.id, 50_00, { payKind: 'advance' });
    await expect(
      record(who.id, 200_00, { payKind: 'regular', advanceSettledCents: 50_01 }),
    ).rejects.toThrow(/owes in advances/);
    expect(await getAdvanceOwed(who.id)).toBe(50_00);
  });

  it('refuses to void or shrink an advance that later pay has taken off (SC059)', async () => {
    const who = await person(east);
    const advance = await record(who.id, 80_00, { payKind: 'advance' });
    const later = await record(who.id, 200_00, { payKind: 'regular', advanceSettledCents: 80_00 });

    await expect(voidIt(advance)).rejects.toMatchObject({ code: 'SC059' });
    await expect(
      withActor(ownerUser, (client) =>
        client.query('UPDATE expenses SET amount_cents = 7000, updated_by = $2 WHERE id = $1', [
          advance,
          ownerUser.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: 'SC059' });

    // Once the later pay is voided, the advance is owed again and can go.
    await voidIt(later);
    expect(await getAdvanceOwed(who.id)).toBe(80_00);
    await voidIt(advance);
    expect(await getAdvanceOwed(who.id)).toBe(0);
  });

  it('is the owner’s to record, in the database too (SC060)', async () => {
    const who = await person(east);
    await expect(record(who.id, 50_00, { payKind: 'advance' }, member)).rejects.toThrow(
      /Only the owner records an advance/,
    );
    await expect(record(who.id, 50_00, { payKind: 'advance' }, admin)).rejects.toThrow(
      /Only the owner records an advance/,
    );
    await record(who.id, 50_00, { payKind: 'advance' });
    await expect(
      record(who.id, 100_00, { payKind: 'regular', advanceSettledCents: 10_00 }, member),
    ).rejects.toThrow(/Only the owner records an advance/);
    // Ordinary salary is still anyone's who records expenses.
    await pay(east, who.id, 90_00);
    expect(await getAdvanceOwed(who.id)).toBe(50_00);
  });

  it('keeps a settlement off an advance, and above zero', async () => {
    const who = await person(east);
    const insert = (kind: string, settled: number) =>
      owner.query(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, created_by,
                               updated_by, staff_id, pay_kind, advance_settled_cents)
         VALUES ($1, $2, 1000, $3, $4, $4, $5, $6, $7)`,
        [east, nextDay(), salary, ownerUser.id, who.id, kind, settled],
      );
    await expect(insert('advance', 500)).rejects.toMatchObject({
      constraint: 'expenses_advance_settled',
    });
    await expect(insert('regular', 0)).rejects.toMatchObject({
      constraint: 'expenses_advance_settled',
    });
  });
});

describe('pay types and a daily cycle (migration 0026)', () => {
  async function onRate(
    payBasis: 'day' | 'hour',
    payCycle: 'daily' | 'weekly',
    payCents: number,
  ): Promise<{ id: number; name: string }> {
    const who = await person(east);
    const current = await profileOf(who.id);
    await savePayProfile(ownerUser, who.id, current.version, {
      ...current,
      payCents,
      payCycle,
      payBasis,
    });
    return who;
  }

  it('keeps every earlier profile a fixed amount, and saves a rate and a daily cycle', async () => {
    const fixed = await person(east);
    expect((await getPayPerson(fixed.id))!.payBasis).toBe('fixed');

    const who = await onRate('day', 'daily', 80_00);
    expect(await getPayPerson(who.id)).toMatchObject({
      payBasis: 'day',
      payCycle: 'daily',
      payCents: 80_00,
    });
    expect((await getPayPeople(FROM, TO)).find((each) => each.id === who.id)).toMatchObject({
      payBasis: 'day',
    });
  });

  it('has someone paid daily due today, for the days not yet recorded', async () => {
    const who = await onRate('day', 'daily', 80_00);
    await addExpense(ownerUser, east, {
      businessDate: '2190-03-16',
      amountCents: 80_00,
      categoryId: salary,
      staffId: who.id,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
      payKind: 'regular',
      payPeriodStart: '2190-03-16',
      payPeriodEnd: '2190-03-16',
    });
    const due = (await getPayDue('2190-03-20')).find((each) => each.id === who.id)!;
    expect(due).toMatchObject({
      payBasis: 'day',
      payCycle: 'daily',
      payCents: 80_00,
      period: { start: '2190-03-17', end: '2190-03-20' },
    });
  });

  it('keeps the days or hours and the rate at the time on the payment', async () => {
    const who = await onRate('hour', 'weekly', 15_25);
    await addExpense(ownerUser, east, {
      businessDate: nextDay(),
      amountCents: 114_38,
      categoryId: salary,
      staffId: who.id,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
      payKind: 'regular',
      payUnits: 7.5,
      payUnit: 'hour',
      payRateCents: 15_25,
    });
    // The rate goes up; what was recorded still says what it was paid at.
    const current = await profileOf(who.id);
    await savePayProfile(ownerUser, who.id, current.version, {
      ...current,
      payBasis: 'hour',
      payCents: 16_00,
    });
    expect((await getPayPayments(who.id, FROM, TO))[0]).toMatchObject({
      amountCents: 114_38,
      payUnits: 7.5,
      payUnit: 'hour',
      payRateCents: 15_25,
    });
  });

  it('keeps the pay type the owner’s to set (SC057)', async () => {
    const who = await person(east);
    await expect(
      withActor(admin, (client) =>
        client.query(`UPDATE staff SET pay_basis = 'day' WHERE id = $1`, [who.id]),
      ),
    ).rejects.toMatchObject({ code: 'SC057' });
    await expect(
      owner.query(`UPDATE staff SET pay_basis = 'piece' WHERE id = $1`, [who.id]),
    ).rejects.toMatchObject({ constraint: 'staff_pay_basis' });
  });

  it('keeps days, unit and rate together, above zero, and on pay that names a person', async () => {
    const who = await person(east);
    const insert = (columns: string, values: string) =>
      owner.query(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, created_by,
                               updated_by, staff_id, ${columns})
         VALUES ($1, $2, 1000, $3, $4, $4, $5, ${values})`,
        [east, nextDay(), salary, ownerUser.id, who.id],
      );
    await expect(insert('pay_units', '3')).rejects.toMatchObject({
      constraint: 'expenses_pay_units',
    });
    await expect(
      insert('pay_units, pay_unit, pay_rate_cents', `0, 'day', 8000`),
    ).rejects.toMatchObject({ constraint: 'expenses_pay_units' });
    await expect(
      insert('pay_units, pay_unit, pay_rate_cents', `3, 'week', 8000`),
    ).rejects.toMatchObject({ constraint: 'expenses_pay_units' });
    await insert('pay_units, pay_unit, pay_rate_cents', `3, 'day', 8000`);
  });
});
