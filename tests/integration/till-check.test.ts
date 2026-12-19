import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { buildLedgerCsv } from '@/lib/reporting/ledger-export';
import { getTotals } from '@/lib/reporting/queries';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { tillCheckInput } from '@/lib/revenue/schemas';
import {
  getTillCheck,
  lastCountedBefore,
  listTillChecks,
  recordTillCheck,
  voidTillCheck,
} from '@/lib/revenue/till-check';
import { tillVerdictText } from '@/lib/revenue/till-verdict';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * The daily till check (migration 0047): the cash a till started with, took
 * and paid out against the cash counted. The database works out what should
 * be there and the difference; a day is checked once, and a check is fixed
 * and only voided (SC091). Its own shops, so nothing here meets another
 * test's entries.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let otherShop: number;
const userIds: string[] = [];
let member: Principal;
let admin: Principal;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `till-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

/** A check as the form sends it: start, taken, paid out, counted. */
function check(date: string, start: string, taken: string, paid: string, counted: string) {
  return tillCheckInput.parse({
    businessDate: date,
    floatCents: start,
    cashInCents: taken,
    cashOutCents: paid,
    countedCents: counted,
    notes: '',
    idempotencyKey: randomUUID(),
  });
}

const versionOf = async (id: number) =>
  (await owner.query<{ version: number }>('SELECT version FROM till_checks WHERE id = $1', [id]))
    .rows[0]!.version;

async function refused(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  expect((error as LedgerRefusalError).reason).toBe('till_check_rules');
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = async (name: string) =>
    (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        name,
      ])
    ).rows[0]!.id;
  shopId = await shop(`Till Fixture ${RUN}`);
  otherShop = await shop(`Till Other ${RUN}`);
  member = await makeUser('member');
  admin = await makeUser('admin');
});

afterAll(async () => {
  const shops = [shopId, otherShop];
  await owner.query('ALTER TABLE till_checks DISABLE TRIGGER till_checks_no_delete');
  await owner.query('DELETE FROM till_checks WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE till_checks ENABLE TRIGGER till_checks_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR table_name = 'shops' AND row_id = ANY($1::text[])`,
    [shops.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('a day’s till check', () => {
  it('works out what the till should hold and how far the count is from it', async () => {
    // 100.00 to start, 450.00 taken, 30.00 paid out: 520.00 should be there.
    await recordTillCheck(
      member,
      shopId,
      check('2172-03-02', '100.00', '450.00', '30.00', '518.00'),
    );
    await recordTillCheck(member, shopId, check('2172-03-03', '100.00', '200.00', '', '305.50'));
    await recordTillCheck(member, shopId, check('2172-03-04', '', '80.00', '', '80.00'));

    expect(await getTillCheck(shopId, '2172-03-02')).toMatchObject({
      floatCents: 100_00,
      cashInCents: 450_00,
      cashOutCents: 30_00,
      countedCents: 518_00,
      expectedCents: 520_00,
      differenceCents: -2_00,
      recordedBy: member.email,
    });
    const checks = await listTillChecks(shopId, '2172-03-01', '2172-03-31');
    expect(checks.map((each) => [each.businessDate, each.differenceCents])).toEqual([
      ['2172-03-02', -2_00],
      ['2172-03-03', 5_50],
      ['2172-03-04', 0],
    ]);
    const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
    expect(checks.map((each) => tillVerdictText(each.differenceCents, dollars))).toEqual([
      'Short by $2.00',
      'Over by $5.50',
      'Balanced',
    ]);

    // Another shop, and a day not checked, have none.
    expect(await getTillCheck(otherShop, '2172-03-02')).toBeNull();
    expect(await getTillCheck(shopId, '2172-03-05')).toBeNull();
    // The next day's form starts from what was last counted.
    expect(await lastCountedBefore(shopId, '2172-03-04')).toBe(305_50);
    expect(await lastCountedBefore(shopId, '2172-03-02')).toBeNull();
  });

  it('is in no figure of revenue', async () => {
    const totals = await getTotals(shopId, '2172-03-01', '2172-03-31');
    expect(totals.totalRevenueCents).toBe(0);
    expect(totals.counterRevenueCents).toBe(0);
  });

  it('is checked once a day, until the check is voided', async () => {
    const id = await recordTillCheck(
      member,
      shopId,
      check('2172-04-01', '50.00', '10.00', '', '60.00'),
    );
    await refused(
      recordTillCheck(member, shopId, check('2172-04-01', '50.00', '10.00', '', '61.00')),
    );
    // The same form sent twice is the check it already saved.
    const twice = check('2172-04-02', '', '5.00', '', '5.00');
    expect(await recordTillCheck(member, shopId, twice)).toBe(
      await recordTillCheck(member, shopId, twice),
    );

    // Voiding is an administrator's, in the check's own shop, with a reason.
    await expect(
      voidTillCheck(member, shopId, id, await versionOf(id), 'Counted wrongly'),
    ).rejects.toThrow();
    await expect(
      voidTillCheck(admin, otherShop, id, await versionOf(id), 'Counted wrongly'),
    ).rejects.toThrow(/another shop/i);
    await voidTillCheck(admin, shopId, id, await versionOf(id), 'Counted wrongly');
    expect(await getTillCheck(shopId, '2172-04-01')).toBeNull();

    await recordTillCheck(member, shopId, check('2172-04-01', '50.00', '10.00', '', '61.00'));
    expect((await getTillCheck(shopId, '2172-04-01'))!.differenceCents).toBe(1_00);
  });

  it('refuses a figure that is missing, negative or not money', () => {
    const sent = (fields: Record<string, string>) =>
      tillCheckInput.safeParse({
        businessDate: '2172-04-03',
        floatCents: '',
        cashInCents: '10.00',
        cashOutCents: '',
        countedCents: '10.00',
        notes: '',
        idempotencyKey: randomUUID(),
        ...fields,
      }).success;
    expect(sent({})).toBe(true);
    expect(sent({ countedCents: '' })).toBe(false);
    expect(sent({ cashInCents: '' })).toBe(false);
    expect(sent({ cashOutCents: '-1.00' })).toBe(false);
    expect(sent({ floatCents: 'ten' })).toBe(false);
  });
});

describe('the rules the database keeps (SC091)', () => {
  it('keeps a check as written: only voided, once, with a reason, and never deleted', async () => {
    const id = await recordTillCheck(
      member,
      shopId,
      check('2172-05-01', '20.00', '30.00', '5.00', '45.00'),
    );
    for (const change of [
      'counted_cents = 4600',
      'cash_in_cents = 1',
      'cash_out_cents = 1',
      'float_cents = 1',
      `business_date = '2172-05-02'`,
      `notes = 'Changed'`,
    ]) {
      await expect(
        owner.query(`UPDATE till_checks SET ${change} WHERE id = $1`, [id]),
        change,
      ).rejects.toMatchObject({ code: 'SC091' });
    }
    await expect(
      owner.query('UPDATE till_checks SET voided_at = now() WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC091' });
    await expect(owner.query('DELETE FROM till_checks WHERE id = $1', [id])).rejects.toThrow();
    await expect(
      owner.query(
        `INSERT INTO till_checks (shop_id, business_date, cash_in_cents, counted_cents)
         VALUES ($1, '2172-05-03', -1, 0)`,
        [shopId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await voidTillCheck(admin, shopId, id, await versionOf(id), 'Wrong drawer counted');
    await expect(
      owner.query('UPDATE till_checks SET voided_at = NULL, void_reason = NULL WHERE id = $1', [
        id,
      ]),
    ).rejects.toMatchObject({ code: 'SC091' });

    const audit = await owner.query<{ operation: string }>(
      `SELECT operation FROM revenue_audit
        WHERE table_name = 'till_checks' AND row_id = $1 ORDER BY id`,
      [String(id)],
    );
    expect(audit.rows.map((row) => row.operation)).toEqual(['INSERT', 'UPDATE']);
  });

  it('refuses a check, or a void, in a closed period', async () => {
    const id = await recordTillCheck(member, shopId, check('2172-06-10', '', '30.00', '', '30.00'));
    await owner.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end) VALUES ($1, '2172-06-01', '2172-06-30')`,
      [shopId],
    );
    await expect(
      recordTillCheck(member, shopId, check('2172-06-11', '', '1.00', '', '1.00')),
    ).rejects.toThrow(/closed/i);
    await expect(voidTillCheck(admin, shopId, id, await versionOf(id), 'Too late')).rejects.toThrow(
      /closed/i,
    );
  });
});

describe('the accountant’s listing', () => {
  it('lists each standing check with its difference, short as a negative', async () => {
    const { csv, rows } = await buildLedgerCsv('till-checks', shopId, '2172-03-01', '2172-03-31', {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' },
      shopName: 'Fixture',
      generatedAt: new Date('2172-04-01T00:00:00Z'),
      generatedBy: 'Reviewer',
      seesCost: false,
    });
    expect(rows).toBe(3);
    expect(csv).toContain(
      'Date,Cash at the start,Cash taken,Cash paid out,Should be in the till,Cash counted,Over or short,Notes,Recorded by',
    );
    expect(csv).toContain('2172-03-02,100.00,450.00,30.00,520.00,518.00,-2.00,');
    expect(csv).toContain('2172-03-03,100.00,200.00,0.00,300.00,305.50,5.50,');
  });
});
