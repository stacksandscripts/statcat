import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal, Role } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { loadCorrectable } from '@/lib/corrections/entries';
import { listCorrections } from '@/lib/corrections/log';
import {
  addExpense,
  correctCounterRevenue,
  correctExpense,
  recordCounterRevenue,
  voidRow,
} from '@/lib/revenue/mutations';
import { CorrectionRefusedError } from '@/lib/revenue/errors';
import { getDay, listExpenseCategories } from '@/lib/revenue/queries';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';
import { testPayee } from './payees';

/**
 * Correcting and voiding recorded entries: only administrators and the owner,
 * only with a reason, and every one listed in the shop's corrections log with
 * what it was before and after.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shop: number;
let other: number;
let linesShop: number;
let windowLine: number;
let floorLine: number;
let member: Principal;
let admin: Principal;
let shopOwner: Principal;
let categories: { id: number; name: string }[];
const users: string[] = [];

let counter = 0;
function nextDate(): string {
  counter += 1;
  return new Date(Date.UTC(2161, 0, 1) + counter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Role): Promise<Principal> {
  const email = `corrections-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, display_name) VALUES ($1, $2, 'active', $3) RETURNING id`,
    [email, role, `Test ${role}`],
  );
  users.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: `Test ${role}`,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [name],
  );
  return Number(rows[0]!.id);
}

async function makeLine(shopId: number, name: string, sortOrder: number): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
     VALUES ($1, $2, lower($2), $3) RETURNING id`,
    [shopId, name, sortOrder],
  );
  return Number(rows[0]!.id);
}

async function recordDay(shopId: number, date: string, amountCents: number): Promise<number> {
  return recordCounterRevenue(member, shopId, {
    businessDate: date,
    amountCents,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

async function recordExpense(date: string, amountCents: number): Promise<number> {
  return addExpense(member, shop, {
    businessDate: date,
    amountCents,
    categoryId: categories[0]!.id,
    payeeId: await testPayee(owner, categories[0]!.id),
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  shop = await makeShop('Corrections shop');
  other = await makeShop('Corrections other shop');
  linesShop = await makeShop('Corrections lines shop');
  windowLine = await makeLine(linesShop, 'Window', 10);
  floorLine = await makeLine(linesShop, 'Floor', 20);
  member = await makeUser('member');
  admin = await makeUser('admin');
  shopOwner = await makeUser('owner');
  // Not Salary: moving an expense into it is the owner's (migration 0032),
  // and these corrections are an administrator's.
  categories = (await listExpenseCategories()).filter((category) => !category.paysStaff);
  expect(categories.length).toBeGreaterThan(1);
});

afterAll(async () => {
  const shops = [shop, other, linesShop];
  for (const table of ['expenses', 'counter_revenue_lines', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM revenue_lines WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR table_name = 'shops' AND row_id = ANY($1::text[])`,
    [shops.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [users]);
  // The test owner may be the only active owner in a fresh database, which
  // the last-owner rule refuses to remove; lifted here as other suites lift
  // the immutability triggers.
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [users]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('who may correct or void', () => {
  it('refuses a member, and changes nothing', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 1_000);

    await expect(
      correctCounterRevenue(member, shop, id, 1, 2_000, null, date, [], 'Recount'),
    ).rejects.toThrow(
      new CorrectionRefusedError('Only an administrator or the owner can correct an entry.'),
    );
    await expect(
      voidRow(member, shop, 'daily_revenue', id, 1, 'Entered twice', date),
    ).rejects.toThrow(
      new CorrectionRefusedError('Only an administrator or the owner can void an entry.'),
    );

    const day = await getDay(shop, date);
    expect(day.counterRevenue).toMatchObject({ amountCents: 1_000, version: 1 });
  });

  it('opens and voids an entry too large for a 32-bit number', async () => {
    // Thirty million: saved without complaint, and then the correction page
    // read its amount as an integer and failed, so it could not be undone.
    const date = nextDate();
    const id = await recordDay(shop, date, 3_000_000_000);
    const entry = await loadCorrectable(shop, 'counter', id);
    expect(entry).toMatchObject({ kind: 'counter', id, version: 1 });
    await voidRow(admin, shop, 'daily_revenue', id, 1, 'Typed three zeros too many', date);
    expect((await getDay(shop, date)).counterRevenueCents).toBe(0);
  });

  it('lets an administrator and the owner correct', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 1_000);
    await correctCounterRevenue(admin, shop, id, 1, 1_500, null, date, [], 'Recount');
    await correctCounterRevenue(shopOwner, shop, id, 2, 1_600, null, date, [], 'Recount again');
    expect((await getDay(shop, date)).counterRevenueCents).toBe(1_600);
  });

  it('refuses a correction or void without a reason', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 1_000);
    for (const reason of ['', '   ']) {
      await expect(
        correctCounterRevenue(admin, shop, id, 1, 2_000, null, date, [], reason),
      ).rejects.toThrow(new CorrectionRefusedError('Give a reason for the change.'));
      await expect(voidRow(admin, shop, 'daily_revenue', id, 1, reason, date)).rejects.toThrow(
        new CorrectionRefusedError('Give a reason for the change.'),
      );
    }
    expect((await getDay(shop, date)).counterRevenue).toMatchObject({ version: 1 });
  });
});

describe('the reason', () => {
  it('is kept in the audit trail beside the change it explains', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 1_000);
    await correctCounterRevenue(admin, shop, id, 1, 1_250, null, date, [], '  Till miscounted  ');

    const { rows } = await owner.query<{ operation: string; reason: string | null }>(
      `SELECT operation::text, reason FROM revenue_audit
       WHERE table_name = 'daily_revenue' AND row_id = $1 ORDER BY id`,
      [String(id)],
    );
    // Recording carries no reason; the correction carries its own, trimmed.
    expect(rows).toEqual([
      { operation: 'INSERT', reason: null },
      { operation: 'UPDATE', reason: 'Till miscounted' },
    ]);
  });

  it('does not leak into the next transaction on the same connection', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 1_000);
    await correctCounterRevenue(admin, shop, id, 1, 1_100, null, date, [], 'First');
    const later = await recordDay(shop, nextDate(), 500);
    const { rows } = await owner.query<{ reason: string | null }>(
      `SELECT reason FROM revenue_audit WHERE table_name = 'daily_revenue' AND row_id = $1`,
      [String(later)],
    );
    expect(rows).toEqual([{ reason: null }]);
  });
});

describe('the corrections log', () => {
  it('lists a correction with its before, after, who and why, and a void with its reason', async () => {
    const date = nextDate();
    const expenseId = await recordExpense(date, 4_200);
    await correctExpense(
      admin,
      shop,
      {
        id: expenseId,
        version: 1,
        amountCents: 2_400,
        categoryId: categories[1]!.id,
        payeeId: await testPayee(owner, categories[1]!.id),
        notes: 'Receipt says 24',
      },
      date,
      'Digits swapped',
    );
    const dayId = await recordDay(shop, date, 9_900);
    await voidRow(admin, shop, 'daily_revenue', dayId, 1, 'Entered on the wrong day', date);

    const log = await listCorrections(shop);
    const voided = log.find((entry) => entry.kind === 'voided' && entry.businessDate === date);
    const corrected = log.find(
      (entry) => entry.kind === 'corrected' && entry.businessDate === date,
    );

    expect(voided).toMatchObject({
      what: 'Counter revenue',
      actorName: 'Test admin',
      reason: 'Entered on the wrong day',
      changes: [],
    });
    expect(corrected).toMatchObject({
      what: 'Expense',
      actorName: 'Test admin',
      reason: 'Digits swapped',
    });
    expect(corrected!.changes).toEqual([
      { label: 'Category', before: categories[0]!.name, after: categories[1]!.name },
      { label: 'Amount', before: '$42.00', after: '$24.00' },
      { label: 'Notes', before: '—', after: 'Receipt says 24' },
    ]);
    // Newest first.
    expect(log.indexOf(voided!)).toBeLessThan(log.indexOf(corrected!));
  });

  it("does not show another shop's corrections", async () => {
    const date = nextDate();
    const id = await recordDay(other, date, 700);
    await voidRow(admin, other, 'daily_revenue', id, 1, 'Other shop void', date);
    expect((await listCorrections(shop)).some((entry) => entry.reason === 'Other shop void')).toBe(
      false,
    );
    expect((await listCorrections(other)).some((entry) => entry.reason === 'Other shop void')).toBe(
      true,
    );
  });

  it('shows a correction to a day counted in lines as one entry, lines then total', async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(
      member,
      linesShop,
      { businessDate: date, amountCents: 3_000, notes: null, idempotencyKey: randomUUID() },
      [
        { lineId: windowLine, amountCents: 2_000 },
        { lineId: floorLine, amountCents: 1_000 },
      ],
    );
    await correctCounterRevenue(
      admin,
      linesShop,
      id,
      1,
      3_500,
      null,
      date,
      [
        { lineId: windowLine, amountCents: 2_000 },
        { lineId: floorLine, amountCents: 1_500 },
      ],
      'Floor miscounted',
    );

    const entries = (await listCorrections(linesShop)).filter((e) => e.businessDate === date);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'corrected', reason: 'Floor miscounted' });
    expect(entries[0]!.changes).toEqual([
      { label: 'Floor', before: '$10.00', after: '$15.00' },
      { label: 'Counter revenue', before: '$30.00', after: '$35.00' },
    ]);
  });

  it('does not list ordinary entry', async () => {
    const date = nextDate();
    await recordDay(shop, date, 300);
    expect((await listCorrections(shop)).some((entry) => entry.businessDate === date)).toBe(false);
  });
});

describe('an entry on its correction page', () => {
  it('shows the figures as recorded, ready to change', async () => {
    const date = nextDate();
    const id = await recordExpense(date, 1_234);
    const entry = await loadCorrectable(shop, 'expense', id);
    expect(entry).toMatchObject({
      kind: 'expense',
      id,
      version: 1,
      businessDate: date,
      closedBecause: null,
    });
    expect(entry!.fields.map((field) => [field.name, field.value])).toEqual([
      ['amount', '12.34'],
      ['categoryId', String(categories[0]!.id)],
      // Who it was paid to (migration 0033), on everyone's form.
      ['payeeId', String(await testPayee(owner, categories[0]!.id))],
      ['notes', ''],
    ]);
  });

  it('is not found from another shop', async () => {
    const id = await recordDay(other, nextDate(), 100);
    expect(await loadCorrectable(shop, 'counter', id)).toBeNull();
    expect(await loadCorrectable(other, 'counter', id)).not.toBeNull();
  });

  it('cannot be changed once voided', async () => {
    const date = nextDate();
    const id = await recordDay(shop, date, 100);
    await voidRow(admin, shop, 'daily_revenue', id, 1, 'Test void', date);
    expect((await loadCorrectable(shop, 'counter', id))!.closedBecause).toMatch(/voided/);
  });
});
