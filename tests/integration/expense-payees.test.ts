import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { addExpense, correctExpense } from '@/lib/revenue/mutations';
import { createReferenceRow, mergeReferenceRows } from '@/lib/revenue/reference-data';
import {
  PayeeCategoryError,
  addPayee,
  getPaidByPayee,
  listPayees,
  setPayeeCategories,
} from '@/lib/revenue/payees';
import { loadCorrectable } from '@/lib/corrections/entries';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';

/**
 * Every expense other than salary names who it was paid to (migration 0033),
 * against a real database.
 *
 *  - a new one must name a payee, tagged for its category; salary never does;
 *  - once named, the payee stays;
 *  - older expenses, with nobody, are left as they are until corrected, and a
 *    correction is where they get one;
 *  - a payee's categories can change without touching what is already filed;
 *  - merging payees, or categories, carries the tags with the expenses.
 *
 * Its own shop and its own categories, so every figure read back is this
 * file's alone.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const FIXTURE = 'Expense Payees Fixture';
const PROBE = `Payee Probe ${randomUUID().slice(0, 8)}`;

let owner: Pool;
let app: Pool;
let shopId: number;
let admin: Principal;
let member: Principal;
let salary: number;
let tab: number;
let rent: number;
const userIds: string[] = [];

const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dayCounter = 0;
function nextDay(): string {
  dayCounter += 1;
  return new Date(Date.UTC(2187, 0, 1) + (RUN_OFFSET * 7 + dayCounter) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

async function makeUser(role: 'member' | 'admin'): Promise<Principal> {
  const email = `payees-${randomUUID()}@authtest.local`;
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

/** A category of this file's own, so merging it touches nothing real. */
async function category(name: string): Promise<number> {
  return (await createReferenceRow(admin, 'category', shopId, `${PROBE} ${name}`)).id;
}

async function payee(categoryIds: number[], name = `Payee ${randomUUID().slice(0, 8)}`) {
  return (await addPayee(member, shopId, name, categoryIds)).id;
}

async function expense(
  categoryId: number,
  payeeId: number | null,
  amountCents = 100_00,
  businessDate = nextDay(),
): Promise<number> {
  return addExpense(member, shopId, {
    businessDate,
    amountCents,
    categoryId,
    payeeId,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

/** An expense from before payees were recorded: nobody on it. */
async function olderExpense(categoryId: number, businessDate = nextDay()): Promise<number> {
  // Nothing in the application writes one any more, so the owner sets the
  // rule aside for this one insert, inside the transaction that re-arms it.
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE expenses DISABLE TRIGGER expenses_payee');
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, notes)
       VALUES ($1, $2, 40_00, $3, 'name in the notes') RETURNING id::int`,
      [shopId, businessDate, categoryId],
    );
    await client.query('ALTER TABLE expenses ENABLE TRIGGER expenses_payee');
    await client.query('COMMIT');
    return rows[0]!.id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function row(id: number) {
  const { rows } = await owner.query<{
    payee_id: number | null;
    category_id: number;
    version: number;
  }>('SELECT payee_id::int, category_id::int, version FROM expenses WHERE id = $1', [id]);
  return rows[0]!;
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a refusal');
}

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await refusal(promise);
  expect(error).toBeInstanceOf(LedgerRefusalError);
  return (error as LedgerRefusalError).reason;
}

async function clearFixture(): Promise<void> {
  if (!shopId) return;
  await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
  try {
    await owner.query('DELETE FROM expenses WHERE shop_id = $1', [shopId]);
  } finally {
    await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  }
  await deleteUnreferencedLookups(owner);
  await owner.query(
    `DELETE FROM expense_categories WHERE name LIKE 'Payee Probe %' AND merged_into IS NOT NULL`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Payee Probe %'`);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
        WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text
           OR (table_name = 'payees'
               AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.id::text = row_id))
           OR (table_name = 'payee_categories'
               AND NOT EXISTS (SELECT 1 FROM payee_categories pc WHERE pc.id::text = row_id))
           OR (table_name = 'expense_categories'
               AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Payee Probe %')`,
      [shopId],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
  await owner.query(
    `INSERT INTO shops (name)
     SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM shops WHERE name = $1)`,
    [FIXTURE],
  );
  shopId = (
    await owner.query<{ id: number }>('SELECT min(id)::int AS id FROM shops WHERE name = $1', [
      FIXTURE,
    ])
  ).rows[0]!.id;
  await clearFixture();
  admin = await makeUser('admin');
  member = await makeUser('member');
  salary = (
    await owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
    )
  ).rows[0]!.id;
  tab = await category('Supplies');
  rent = await category('Premises');
});

afterAll(async () => {
  await clearFixture();
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
  await closeDatabase();
});

describe('a new expense', () => {
  it('records who it was paid to', async () => {
    const farm = await payee([tab]);
    const id = await expense(tab, farm);
    expect((await row(id)).payee_id).toBe(farm);
  });

  it('is refused without a payee', async () => {
    expect(await reason(expense(tab, null))).toBe('payee_required');
  });

  it('is refused with a payee not paid under its category', async () => {
    const landlord = await payee([rent]);
    expect(await reason(expense(tab, landlord))).toBe('payee_not_for_category');
  });

  it('is refused with a payee when it is salary, which names staff', async () => {
    // Tagged in the database directly: the list refuses Salary as a tag.
    const anyone = await payee([tab]);
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      anyone,
      salary,
    ]);
    const error = await refusal(
      addExpense(member, shopId, {
        businessDate: nextDay(),
        amountCents: 100_00,
        categoryId: salary,
        staffId: (await createReferenceRow(member, 'staff', shopId, `Staff ${randomUUID()}`)).id,
        payeeId: anyone,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    );
    expect((error as LedgerRefusalError).reason).toBe('payee_not_salary');
  });
});

describe('once named', () => {
  it('keeps its payee, whoever asks', async () => {
    const id = await expense(tab, await payee([tab]));
    await expect(
      owner.query('UPDATE expenses SET payee_id = NULL WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC016' });
  });

  it('keeps it after the payee stops being paid under that category', async () => {
    const farm = await payee([tab, rent]);
    const id = await expense(tab, farm);
    await setPayeeCategories(admin, farm, [rent]);

    // Correcting the amount leaves the payee and category as they are, so it
    // is not checked again.
    await correctExpense(
      admin,
      shopId,
      {
        id,
        version: (await row(id)).version,
        amountCents: 120_00,
        categoryId: tab,
        payeeId: farm,
        notes: null,
      },
      nextDay(),
      'Amount',
    );
    expect((await row(id)).payee_id).toBe(farm);
  });
});

describe('an older expense, from before payees', () => {
  it('is left as it is', async () => {
    const id = await olderExpense(rent);
    expect((await row(id)).payee_id).toBeNull();
    // Its correction form says nobody is chosen yet.
    const entry = await loadCorrectable(shopId, 'expense', id);
    expect(entry!.fields.find((field) => field.name === 'payeeId')!.value).toBe('');
  });

  it('gets one when it is corrected, which asks for it', async () => {
    const id = await olderExpense(rent);
    const correction = (payeeId: number | null) =>
      correctExpense(
        admin,
        shopId,
        { id, version: 1, amountCents: 40_00, categoryId: rent, payeeId, notes: null },
        nextDay(),
        'Recorded who was paid',
      );
    expect(await reason(correction(null))).toBe('payee_required');

    const landlord = await payee([rent]);
    await correction(landlord);
    expect((await row(id)).payee_id).toBe(landlord);
  });
});

describe('a payee’s categories', () => {
  it('are switched off and on, never deleted', async () => {
    const id = await payee([tab, rent]);
    await setPayeeCategories(admin, id, [rent]);
    expect((await listPayees()).find((p) => p.id === id)!.categoryIds).toEqual([rent]);
    await setPayeeCategories(admin, id, [tab, rent]);
    expect((await listPayees()).find((p) => p.id === id)!.categoryIds).toEqual(
      [tab, rent].sort((a, b) => a - b),
    );

    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM payee_categories WHERE payee_id = $1',
      [id],
    );
    expect(rows[0]!.n).toBe(2);
  });

  it('takes the same category twice as once', async () => {
    // A checkbox submits its value once, but a request can repeat it, and the
    // database refuses to update one row twice in a statement.
    const id = await payee([tab]);
    await setPayeeCategories(admin, id, [rent, rent, tab]);
    expect((await listPayees()).find((p) => p.id === id)!.categoryIds).toEqual(
      [tab, rent].sort((a, b) => a - b),
    );
  });

  it('must include one, and never Salary', async () => {
    const id = await payee([tab]);
    await expect(setPayeeCategories(admin, id, [])).rejects.toBeInstanceOf(PayeeCategoryError);
    await expect(setPayeeCategories(admin, id, [tab, salary])).rejects.toThrow(/staff/);
    await expect(addPayee(member, shopId, `New ${randomUUID()}`, [])).rejects.toBeInstanceOf(
      PayeeCategoryError,
    );
  });

  it('leave a retired payee out of what a new expense offers', async () => {
    const id = await payee([tab]);
    await owner.query('UPDATE payees SET is_active = false WHERE id = $1', [id]);
    expect((await listPayees()).some((p) => p.id === id)).toBe(false);
    expect((await listPayees({ active: false })).some((p) => p.id === id)).toBe(true);
  });
});

describe('merging', () => {
  it('moves a payee’s expenses onto the one kept, with its categories', async () => {
    const typo = await payee([tab]);
    const kept = await payee([rent]);
    const id = await expense(tab, typo);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM payees WHERE id = $1',
      [typo],
    );
    await mergeReferenceRows(admin, 'payee', shopId, typo, kept, rows[0]!.version);

    expect((await row(id)).payee_id).toBe(kept);
    expect((await listPayees()).find((p) => p.id === kept)!.categoryIds).toEqual(
      [tab, rent].sort((a, b) => a - b),
    );
  });

  it('moves a category’s expenses with their payees, tagging them for the one kept', async () => {
    const from = await category(`From ${randomUUID().slice(0, 6)}`);
    const into = await category(`Into ${randomUUID().slice(0, 6)}`);
    const farm = await payee([from]);
    const id = await expense(from, farm);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM expense_categories WHERE id = $1',
      [from],
    );
    await mergeReferenceRows(admin, 'category', shopId, from, into, rows[0]!.version);

    expect(await row(id)).toMatchObject({ category_id: into, payee_id: farm });
    expect((await listPayees()).find((p) => p.id === farm)!.categoryIds).toContain(into);
  });

  it('does not tag payees with Salary when a category is merged into it', async () => {
    // Its expenses here name nobody, so the merge itself is allowed. Salary is
    // paid to staff, and a payee tagged with it would be offered nowhere and
    // could not be saved from the list again.
    const from = await category(`Old ${randomUUID().slice(0, 6)}`);
    const farm = await payee([from]);
    await olderExpense(from);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM expense_categories WHERE id = $1',
      [from],
    );
    // The category's own row goes to Salary; restore it afterwards.
    const before = await owner.query<{ id: number }>(
      'SELECT id::int FROM expenses WHERE category_id = $1',
      [from],
    );
    await mergeReferenceRows(admin, 'category', shopId, from, salary, rows[0]!.version);
    try {
      const tags = await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM payee_categories
          WHERE payee_id = $1 AND category_id = $2 AND is_active`,
        [farm, salary],
      );
      expect(tags.rows[0]!.n).toBe(0);
    } finally {
      // Put the moved expense back where it was, so Salary's real figures stay
      // as they were. Bypasses the rules: this is test cleanup.
      await owner.query('ALTER TABLE expenses DISABLE TRIGGER USER');
      try {
        await owner.query('UPDATE expenses SET category_id = $1 WHERE id = ANY($2::bigint[])', [
          from,
          before.rows.map((r) => r.id),
        ]);
      } finally {
        await owner.query('ALTER TABLE expenses ENABLE TRIGGER USER');
      }
      await owner.query('DELETE FROM payee_categories WHERE category_id = $1', [salary]);
    }
  });

  it('refuses moving expenses that name payees into Salary', async () => {
    const from = await category(`Pay ${randomUUID().slice(0, 6)}`);
    await expense(from, await payee([from]));
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM expense_categories WHERE id = $1',
      [from],
    );
    await expect(
      mergeReferenceRows(admin, 'category', shopId, from, salary, rows[0]!.version),
    ).rejects.toMatchObject({ code: 'SC018' });
  });
});

describe('what each payee was paid', () => {
  it('adds up by payee, with expenses that name nobody as one line', async () => {
    const day = nextDay();
    const a = await payee([tab], `Aa ${randomUUID().slice(0, 6)}`);
    const b = await payee([tab, rent], `Ab ${randomUUID().slice(0, 6)}`);
    await expense(tab, a, 100_00, day);
    await expense(tab, a, 50_00, day);
    await expense(rent, b, 120_00, day);
    await olderExpense(rent, day);

    const paid = await getPaidByPayee(shopId, day, day);
    expect(
      paid.map(({ payeeId, payments, amountCents }) => ({ payeeId, payments, amountCents })),
    ).toEqual([
      { payeeId: a, payments: 2, amountCents: 150_00 },
      { payeeId: b, payments: 1, amountCents: 120_00 },
      { payeeId: null, payments: 1, amountCents: 40_00 },
    ]);
  });
});
