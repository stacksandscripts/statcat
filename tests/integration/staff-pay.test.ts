import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { addExpense, correctExpense, voidRow } from '@/lib/revenue/mutations';
import {
  createReferenceRow,
  mergeReferenceRows,
  renameReferenceRow,
} from '@/lib/revenue/reference-data';
import { getPayByPerson, listStaff } from '@/lib/revenue/staff';
import {
  CategoryPayFixedError,
  getCategoryPay,
  setCategoryPaysStaff,
} from '@/lib/revenue/pay-categories';
import { withActor } from '@/lib/db/tx';
import { loadCorrectable } from '@/lib/corrections/entries';
import { listCorrections } from '@/lib/corrections/log';
import { CorrectionRefusedError, LedgerRefusalError } from '@/lib/revenue/errors';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Salary names the person it paid (migration 0032), against a real database.
 *
 *  - a new salary expense must name someone, and no other expense may;
 *  - once named, the person stays while the expense is salary;
 *  - older salary expenses, with nobody, are left as they are until corrected;
 *  - correcting or voiding salary, and seeing who it paid, is the owner's.
 *
 * Its own shop, so every figure read back is this file's alone.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const FIXTURE = 'Staff Pay Fixture';

let owner: Pool;
let app: Pool;
let shopId: number;
let ownerUser: Principal;
let admin: Principal;
let member: Principal;
let salary: number;
let supplies: number;
const userIds: string[] = [];

const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dayCounter = 0;
function nextDay(): string {
  dayCounter += 1;
  return new Date(Date.UTC(2185, 0, 1) + (RUN_OFFSET * 7 + dayCounter) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

async function makeUser(role: 'member' | 'admin' | 'owner'): Promise<Principal> {
  const email = `staff-pay-${randomUUID()}@authtest.local`;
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
  if (!shopId) return;
  await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
  try {
    await owner.query('DELETE FROM expenses WHERE shop_id = $1', [shopId]);
  } finally {
    await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
       WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text`,
      [shopId],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
  await deleteUnreferencedLookups(owner);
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
  ownerUser = await makeUser('owner');
  admin = await makeUser('admin');
  member = await makeUser('member');
  const category = async (key: string) =>
    (
      await owner.query<{ id: number }>(
        'SELECT id::int FROM expense_categories WHERE normalized_key = $1',
        [key],
      )
    ).rows[0]!.id;
  salary = await category('salary');
  supplies = await category('sundries');
});

afterAll(async () => {
  await clearFixture();
  await owner.query('DELETE FROM payee_categories WHERE category_id = ANY($1::bigint[])', [
    madeCategories,
  ]);
  await owner.query('DELETE FROM expense_categories WHERE id = ANY($1::bigint[])', [
    madeCategories,
  ]);
  // The test owner may be the only active owner in a fresh database, which
  // the last-owner rule refuses to remove; lifted as corrections.test.ts does.
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
  await closeDatabase();
});

const madeCategories: number[] = [];

/** A new category nothing is filed under yet, with its version. */
async function freshCategory(): Promise<{ id: number; version: number }> {
  const { id } = await createReferenceRow(
    ownerUser,
    'category',
    shopId,
    `Pay Fixture ${randomUUID().slice(0, 8)}`,
  );
  madeCategories.push(id);
  return { id, version: await categoryVersion(id) };
}

async function categoryVersion(id: number): Promise<number> {
  const { rows } = await owner.query<{ version: number }>(
    'SELECT version FROM expense_categories WHERE id = $1',
    [id],
  );
  return rows[0]!.version;
}

async function person(name = `Staff ${randomUUID().slice(0, 8)}`): Promise<number> {
  return (await createReferenceRow(member, 'staff', shopId, name)).id;
}

async function expense(
  categoryId: number,
  staffId: number | null,
  amountCents = 300_00,
  businessDate = nextDay(),
): Promise<number> {
  return addExpense(member, shopId, {
    businessDate,
    amountCents,
    categoryId,
    staffId,
    // Anything other than salary names who it was paid to (migration 0033).
    payeeId: categoryId === salary ? null : await testPayee(owner, categoryId),
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

/** A salary expense from before people were recorded: nobody on it. */
async function olderSalary(amountCents = 200_00, businessDate = nextDay()): Promise<number> {
  // Nothing in the application writes one any more, so the owner sets the
  // rule aside for this one insert, inside the transaction that re-arms it.
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE expenses DISABLE TRIGGER expenses_staff');
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, notes)
       VALUES ($1, $2, $3, $4, 'name in the notes') RETURNING id::int`,
      [shopId, businessDate, amountCents, salary],
    );
    await client.query('ALTER TABLE expenses ENABLE TRIGGER expenses_staff');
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
    staff_id: number | null;
    category_id: number;
    version: number;
  }>('SELECT staff_id::int, category_id::int, version FROM expenses WHERE id = $1', [id]);
  return rows[0]!;
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a refusal.');
}

describe('recording salary', () => {
  it('records who it paid', async () => {
    const paid = await person();
    const id = await expense(salary, paid);
    expect((await row(id)).staff_id).toBe(paid);
  });

  it('refuses a new salary expense that names nobody', async () => {
    const error = await refusal(expense(salary, null));
    expect(error).toBeInstanceOf(LedgerRefusalError);
    expect((error as LedgerRefusalError).reason).toBe('staff_required');
  });

  it('refuses a person on an expense that is not salary', async () => {
    const error = await refusal(expense(supplies, await person()));
    expect((error as LedgerRefusalError).reason).toBe('staff_not_pay');
  });

  it('records anything else with no person, only its payee', async () => {
    const id = await expense(supplies, null);
    expect((await row(id)).staff_id).toBeNull();
  });

  it('keeps the rule when Salary is renamed', async () => {
    const { rows } = await owner.query<{ name: string; version: number }>(
      'SELECT name, version FROM expense_categories WHERE id = $1',
      [salary],
    );
    const { name, version } = rows[0]!;
    await renameReferenceRow(admin, 'category', shopId, salary, 'Wages test', version);
    try {
      const error = await refusal(expense(salary, null));
      expect((error as LedgerRefusalError).reason).toBe('staff_required');
    } finally {
      const now = await owner.query<{ version: number }>(
        'SELECT version FROM expense_categories WHERE id = $1',
        [salary],
      );
      await renameReferenceRow(admin, 'category', shopId, salary, name, now.rows[0]!.version);
    }
  });
});

describe('correcting salary', () => {
  it('is the owner’s alone, for an administrator would see who it paid', async () => {
    const id = await expense(salary, await person());
    const { version } = await row(id);
    const error = await refusal(
      correctExpense(
        admin,
        shopId,
        { id, version, amountCents: 1_00, categoryId: salary, notes: null },
        '2185-01-01',
        'Typo',
      ),
    );
    expect(error).toBeInstanceOf(CorrectionRefusedError);
    expect(
      await refusal(voidRow(admin, shopId, 'expenses', id, version, 'Mistake', '2185-01-01')),
    ).toBeInstanceOf(CorrectionRefusedError);
  });

  it('will not let an administrator file another expense as salary', async () => {
    const id = await expense(supplies, null);
    const { version } = await row(id);
    const error = await refusal(
      correctExpense(
        admin,
        shopId,
        { id, version, amountCents: 300_00, categoryId: salary, notes: null },
        '2185-01-01',
        'Was pay',
      ),
    );
    expect(error).toBeInstanceOf(CorrectionRefusedError);
  });

  it('lets the owner give an older salary expense its person', async () => {
    const id = await olderSalary();
    const paid = await person();
    await correctExpense(
      ownerUser,
      shopId,
      {
        id,
        version: (await row(id)).version,
        amountCents: 200_00,
        categoryId: salary,
        staffId: paid,
        notes: null,
      },
      '2185-01-01',
      'Paid to recorded',
    );
    expect((await row(id)).staff_id).toBe(paid);
  });

  it('asks the owner for a person when correcting an older salary expense', async () => {
    const id = await olderSalary();
    const error = await refusal(
      correctExpense(
        ownerUser,
        shopId,
        {
          id,
          version: (await row(id)).version,
          amountCents: 250_00,
          categoryId: salary,
          staffId: null,
          notes: null,
        },
        '2185-01-01',
        'Amount',
      ),
    );
    expect((error as LedgerRefusalError).reason).toBe('staff_required');
  });

  it('leaves an older salary expense as it is until then, and lets it be voided', async () => {
    const id = await olderSalary();
    await voidRow(
      ownerUser,
      shopId,
      'expenses',
      id,
      (await row(id)).version,
      'Duplicate',
      '2185-01-01',
    );
    const { rows } = await owner.query('SELECT voided_at FROM expenses WHERE id = $1', [id]);
    expect(rows[0]!.voided_at).not.toBeNull();
  });

  it('takes the person away only with the salary', async () => {
    const id = await expense(salary, await person());
    // Kept salary, with nobody: refused by the database, whoever asks.
    await expect(
      owner.query('UPDATE expenses SET staff_id = NULL WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC014' });
    // Moved to another category, the person goes with it.
    await correctExpense(
      ownerUser,
      shopId,
      {
        id,
        version: (await row(id)).version,
        amountCents: 300_00,
        categoryId: supplies,
        staffId: null,
        payeeId: await testPayee(owner, supplies),
        notes: null,
      },
      '2185-01-01',
      'Was supplies',
    );
    expect(await row(id)).toMatchObject({ staff_id: null, category_id: supplies });
  });

  it('lets the owner re-file salary without clearing the person first', async () => {
    // The owner's form carries both kinds of "Paid to". Moving a salary to
    // another category with the person still selected used to be refused
    // (SC015) until they set it back to Nobody; the payee is cleared the same
    // way in the other direction.
    const id = await expense(salary, await person());
    await correctExpense(
      ownerUser,
      shopId,
      {
        id,
        version: (await row(id)).version,
        amountCents: 300_00,
        categoryId: supplies,
        staffId: (await row(id)).staff_id,
        payeeId: await testPayee(owner, supplies),
        notes: null,
      },
      '2185-01-01',
      'Was supplies',
    );
    expect(await row(id)).toMatchObject({ staff_id: null, category_id: supplies });
  });
});

describe('correcting a payment recorded from the Pay page', () => {
  async function payment(detail: {
    payKind: 'regular' | 'advance';
    payUnits?: number;
  }): Promise<{ id: number; staffId: number; date: string }> {
    const staffId = await person();
    const date = nextDay();
    const id = await addExpense(ownerUser, shopId, {
      businessDate: date,
      amountCents: 500_00,
      categoryId: salary,
      staffId,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
      payKind: detail.payKind,
      payPeriodStart: detail.payKind === 'regular' ? date : null,
      payPeriodEnd: detail.payKind === 'regular' ? date : null,
      advanceSettledCents: null,
      payUnits: detail.payUnits ?? null,
      payUnit: detail.payUnits ? 'day' : null,
      payRateCents: detail.payUnits ? 100_00 : null,
    });
    return { id, staffId, date };
  }

  async function payFields(id: number) {
    const { rows } = await owner.query(
      `SELECT amount_cents::int AS amount, category_id::int AS category, staff_id::int AS staff,
              pay_kind AS kind, pay_period_start::text AS "from", pay_units::float8 AS units,
              pay_unit AS unit, pay_rate_cents::int AS rate
         FROM expenses WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  it('re-files it as another expense, and what made it pay goes with the person', async () => {
    const paid = await payment({ payKind: 'regular', payUnits: 5 });
    await correctExpense(
      ownerUser,
      shopId,
      {
        id: paid.id,
        version: 1,
        amountCents: 500_00,
        categoryId: supplies,
        staffId: paid.staffId,
        payeeId: await testPayee(owner, supplies),
        notes: null,
      },
      paid.date,
      'Was supplies',
    );
    expect(await payFields(paid.id)).toEqual({
      amount: 500_00,
      category: supplies,
      staff: null,
      kind: null,
      from: null,
      units: null,
      unit: null,
      rate: null,
    });
  });

  it('refuses re-filing an advance, which is part of what the person owes', async () => {
    const paid = await payment({ payKind: 'advance' });
    const error = await refusal(
      correctExpense(
        ownerUser,
        shopId,
        {
          id: paid.id,
          version: 1,
          amountCents: 500_00,
          categoryId: supplies,
          staffId: null,
          payeeId: await testPayee(owner, supplies),
          notes: null,
        },
        paid.date,
        'Was supplies',
      ),
    );
    expect(error).toBeInstanceOf(LedgerRefusalError);
    expect((error as LedgerRefusalError).reason).toBe('advance_stays_pay');
    expect(await payFields(paid.id)).toMatchObject({ category: salary, kind: 'advance' });
  });

  it('drops the days and rate when the amount no longer multiplies out', async () => {
    const paid = await payment({ payKind: 'regular', payUnits: 5 });
    const same = { id: paid.id, categoryId: salary, staffId: paid.staffId, payeeId: null };
    // A corrected note leaves them: the amount is still five days' pay.
    await correctExpense(
      ownerUser,
      shopId,
      { ...same, version: 1, amountCents: 500_00, notes: 'Paid in cash' },
      paid.date,
      'Note added',
    );
    expect(await payFields(paid.id)).toMatchObject({ units: 5, unit: 'day', rate: 100_00 });
    await correctExpense(
      ownerUser,
      shopId,
      { ...same, version: 2, amountCents: 700_00, notes: null },
      paid.date,
      'Wrong amount',
    );
    expect(await payFields(paid.id)).toMatchObject({
      amount: 700_00,
      kind: 'regular',
      from: paid.date,
      units: null,
      unit: null,
      rate: null,
    });
  });
});

describe('who sees who was paid', () => {
  it('offers the owner the person on the correction page, and nobody else the page', async () => {
    const paid = await person();
    const id = await expense(salary, paid);
    const forOwner = await loadCorrectable(shopId, 'expense', id, { seesPay: true });
    expect(forOwner?.fields.find((field) => field.name === 'staffId')?.value).toBe(String(paid));
    expect(forOwner?.closedBecause).toBeNull();

    const forAdmin = await loadCorrectable(shopId, 'expense', id, { seesPay: false });
    expect(forAdmin?.fields.some((field) => field.name === 'staffId')).toBe(false);
    expect(forAdmin?.closedBecause).toMatch(/only the owner/i);
  });

  it('names the person in the corrections log for the owner only', async () => {
    const id = await olderSalary();
    const name = `Logged ${randomUUID().slice(0, 8)}`;
    const paid = await person(name);
    await correctExpense(
      ownerUser,
      shopId,
      {
        id,
        version: (await row(id)).version,
        amountCents: 200_00,
        categoryId: salary,
        staffId: paid,
        notes: null,
      },
      '2185-01-01',
      'Recorded who',
    );
    const seen = (seesPay: boolean) =>
      listCorrections(shopId, 100, { seesPay }).then((entries) =>
        entries.flatMap((entry) => entry.changes).filter((change) => change.label === 'Paid to'),
      );
    expect(await seen(true)).toContainEqual({ label: 'Paid to', before: '—', after: name });
    // A payee is "Paid to" as well, and anyone may see it (migration 0033), so
    // what matters is that the person's name is not there.
    expect((await seen(false)).some((change) => change.after === name)).toBe(false);
  });

  it('adds pay up by person, with older salary as one line of its own', async () => {
    const day = nextDay();
    const a = await person(`Aa ${randomUUID().slice(0, 6)}`);
    const b = await person(`Ab ${randomUUID().slice(0, 6)}`);
    await expense(salary, a, 100_00, day);
    await expense(salary, a, 50_00, day);
    await expense(salary, b, 120_00, day);
    await olderSalary(30_00, day);
    await expense(supplies, null, 999_00, day);

    const pay = await getPayByPerson(shopId, day, day);
    expect(
      pay.map(({ staffId, payments, amountCents }) => ({ staffId, payments, amountCents })),
    ).toEqual([
      { staffId: a, payments: 2, amountCents: 150_00 },
      { staffId: b, payments: 1, amountCents: 120_00 },
      { staffId: null, payments: 1, amountCents: 30_00 },
    ]);
  });
});

describe('the staff list', () => {
  it('is shared by every shop and lists only those still in use', async () => {
    const name = `Listed ${randomUUID().slice(0, 8)}`;
    const id = await person(name);
    expect(await listStaff(shopId)).toContainEqual({ id, name });
  });

  it('follows a person’s pay when two names are merged', async () => {
    const from = await person();
    const into = await person();
    const id = await expense(salary, from);
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM staff WHERE id = $1',
      [from],
    );
    await mergeReferenceRows(admin, 'staff', shopId, from, into, rows[0]!.version);
    expect((await row(id)).staff_id).toBe(into);
  });

  it('refuses merging Salary into a category that does not pay staff', async () => {
    await expense(salary, await person());
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM expense_categories WHERE id = $1',
      [salary],
    );
    await expect(
      mergeReferenceRows(admin, 'category', shopId, salary, supplies, rows[0]!.version),
    ).rejects.toMatchObject({ code: 'SC015' });
    const still = await owner.query<{ is_active: boolean }>(
      'SELECT is_active FROM expense_categories WHERE id = $1',
      [salary],
    );
    expect(still.rows[0]!.is_active).toBe(true);
  });
});

describe('saying which categories pay staff (migration 0022)', () => {
  it('lets the owner switch a new category to staff pay, and salary is then recorded in it', async () => {
    const { id, version } = await freshCategory();
    expect(await getCategoryPay(id)).toEqual({ paysStaff: false, fixed: null });

    await setCategoryPaysStaff(ownerUser, id, version, true);
    expect(await getCategoryPay(id)).toEqual({ paysStaff: true, fixed: null });

    const who = await person();
    const paid = await addExpense(member, shopId, {
      businessDate: nextDay(),
      amountCents: 120_00,
      categoryId: id,
      staffId: who,
      payeeId: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect((await row(paid)).staff_id).toBe(who);
  });

  it('switches off the payee tags of a category that starts paying staff', async () => {
    const { id, version } = await freshCategory();
    await testPayee(owner, id);
    await setCategoryPaysStaff(ownerUser, id, version, true);
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM payee_categories WHERE category_id = $1 AND is_active',
      [id],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('refuses an administrator and a member (SC055)', async () => {
    const { id, version } = await freshCategory();
    for (const who of [admin, member]) {
      await expect(setCategoryPaysStaff(who, id, version, true)).rejects.toBeInstanceOf(
        CategoryPayFixedError,
      );
      // And the database itself, whatever the application allowed.
      await expect(
        withActor(who, (client) =>
          client.query('UPDATE expense_categories SET pays_staff = true WHERE id = $1', [id]),
        ),
      ).rejects.toMatchObject({ code: 'SC055' });
      await expect(
        withActor(who, (client) =>
          client.query(
            `INSERT INTO expense_categories (name, normalized_key, pays_staff)
             VALUES ('Pay Fixture Refused', 'pay fixture refused', true)`,
          ),
        ),
      ).rejects.toMatchObject({ code: 'SC055' });
    }
    expect(await getCategoryPay(id)).toEqual({ paysStaff: false, fixed: null });
  });

  it('fixes the answer once the category has an expense (SC056)', async () => {
    const { id } = await freshCategory();
    await addExpense(member, shopId, {
      businessDate: nextDay(),
      amountCents: 45_00,
      categoryId: id,
      staffId: null,
      payeeId: await testPayee(owner, id),
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await getCategoryPay(id)).toEqual({ paysStaff: false, fixed: 'in_use' });
    await expect(
      setCategoryPaysStaff(ownerUser, id, await categoryVersion(id), true),
    ).rejects.toBeInstanceOf(CategoryPayFixedError);
    await expect(
      withActor(ownerUser, (client) =>
        client.query('UPDATE expense_categories SET pays_staff = true WHERE id = $1', [id]),
      ),
    ).rejects.toMatchObject({ code: 'SC056' });

    // Salary, which has expenses, cannot stop paying staff either.
    await expense(salary, await person());
    await expect(
      withActor(ownerUser, (client) =>
        client.query('UPDATE expense_categories SET pays_staff = false WHERE id = $1', [salary]),
      ),
    ).rejects.toMatchObject({ code: 'SC056' });
  });

  it('never lets the bad-debt category pay staff (SC056)', async () => {
    await expect(
      withActor(ownerUser, (client) =>
        client.query(
          `UPDATE expense_categories SET pays_staff = true WHERE system_key = 'bad_debt'`,
        ),
      ),
    ).rejects.toMatchObject({ code: 'SC056' });
  });
});
