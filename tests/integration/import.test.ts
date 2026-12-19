import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { AuthorizationError, type Principal } from '@/lib/auth/authorize';
import { checkImport, type ImportKind } from '@/lib/import/check';
import {
  AlreadyImportedError,
  ImportRowRefusedError,
  loadImportContext,
  saveImport,
} from '@/lib/import/save';
import { closePeriod, recordCounterRevenue } from '@/lib/revenue/mutations';
import { createReferenceRow } from '@/lib/revenue/reference-data';
import { addPayee } from '@/lib/revenue/payees';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';

/**
 * Importing a CSV file of daily revenue or expenses (Phase 5), against a real
 * database: every row is written or none, as the person importing, audited
 * with the file's name, and the database's own rules still refuse a bad row.
 *
 * Its own two shops (one counting in lines), categories, payee and staff
 * member, all invented, so every figure read back is this file's alone.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PROBE = `Import Probe ${randomUUID().slice(0, 8)}`;

let owner: Pool;
let plain: number;
let counted: number;
let admin: Principal;
let member: Principal;
let supplies: string;
let wages: string;
let payeeName: string;
let staffName: string;
const users: string[] = [];

// Far-future dates of this run's own, so nothing real or from another run is near.
const RUN_OFFSET = Math.floor(Math.random() * 2000);
let dayCounter = 0;
function nextDay(): string {
  dayCounter += 1;
  return new Date(Date.UTC(2191, 0, 1) + (RUN_OFFSET * 20 + dayCounter) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

async function makeUser(role: 'member' | 'admin'): Promise<Principal> {
  const email = `import-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  users.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    'INSERT INTO shops (name) VALUES ($1) RETURNING id',
    [name],
  );
  return Number(rows[0]!.id);
}

async function check(kind: ImportKind, shopId: number, text: string) {
  return checkImport(kind, text, await loadImportContext(shopId));
}

async function importFile(kind: ImportKind, shopId: number, text: string, by = admin) {
  const checked = await check(kind, shopId, text);
  expect(checked.problems).toEqual([]);
  const importKey = randomUUID();
  const count = await saveImport(by, shopId, checked, { importKey, fileName: 'invented.csv' });
  return { checked, importKey, count };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a refusal');
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  plain = await makeShop(`${PROBE} Plain`);
  counted = await makeShop(`${PROBE} Counted`);
  for (const [name, order] of [
    ['Window', 10],
    ['Floor', 20],
  ] as const) {
    await owner.query(
      `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
       VALUES ($1, $2, lower($2), $3)`,
      [counted, name, order],
    );
  }
  admin = await makeUser('admin');
  member = await makeUser('member');
  supplies = `${PROBE} Supplies`;
  const suppliesId = (await createReferenceRow(admin, 'category', plain, supplies)).id;
  wages = `${PROBE} Wages`;
  const wagesId = (await createReferenceRow(admin, 'category', plain, wages)).id;
  await owner.query('UPDATE expense_categories SET pays_staff = true WHERE id = $1', [wagesId]);
  payeeName = `${PROBE} Wholesale`;
  await addPayee(admin, plain, payeeName, [suppliesId]);
  staffName = `${PROBE} Avery`;
  await createReferenceRow(admin, 'staff', plain, staffName);
});

afterAll(async () => {
  const shops = [plain, counted].filter(Boolean);
  for (const table of ['counter_revenue_lines', 'daily_revenue', 'expenses']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM revenue_lines WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query(
    `DELETE FROM payee_categories WHERE payee_id IN (SELECT id FROM payees WHERE name LIKE $1)`,
    [`${PROBE}%`],
  );
  await owner.query('DELETE FROM payees WHERE name LIKE $1', [`${PROBE}%`]);
  await owner.query('DELETE FROM staff WHERE name LIKE $1', [`${PROBE}%`]);
  await owner.query('DELETE FROM expense_categories WHERE name LIKE $1', [`${PROBE}%`]);
  await deleteUnreferencedLookups(owner);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
        WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
           OR (table_name = 'shops' AND row_id = ANY($1::text[]))
           OR coalesce(row_after ->> 'name', row_before ->> 'name') LIKE $2`,
      [shops.map(String), `${PROBE}%`],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [users]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('importing daily revenue', () => {
  it('writes every day, as the person importing, audited with the file it came from', async () => {
    const [a, b] = [nextDay(), nextDay()];
    const { count } = await importFile(
      'revenue',
      plain,
      `Date,Amount,Notes\n${a},120.50,first\n${b},80,`,
    );
    expect(count).toBe(2);

    const { rows } = await owner.query<{
      day: string;
      amount_cents: string;
      notes: string | null;
      created_by: string;
    }>(
      `SELECT to_char(business_date, 'YYYY-MM-DD') AS day, amount_cents, notes, created_by
         FROM daily_revenue WHERE shop_id = $1 AND business_date = ANY($2::date[]) ORDER BY business_date`,
      [plain, [a, b]],
    );
    expect(rows.map((r) => [r.day, Number(r.amount_cents), r.notes, r.created_by])).toEqual([
      [a, 12050, 'first', admin.id],
      [b, 8000, null, admin.id],
    ]);

    const audit = await owner.query<{ actor_id: string; reason: string }>(
      `SELECT actor_id, reason FROM revenue_audit
        WHERE table_name = 'daily_revenue' AND operation = 'INSERT'
          AND row_after ->> 'shop_id' = $1 AND row_after ->> 'business_date' = ANY($2::text[])`,
      [String(plain), [a, b]],
    );
    expect(audit.rows).toHaveLength(2);
    for (const row of audit.rows) {
      expect(row.actor_id).toBe(admin.id);
      expect(row.reason).toBe('Imported from invented.csv');
    }
  });

  it("writes each line's amount for a shop that counts in lines", async () => {
    const day = nextDay();
    await importFile('revenue', counted, `Date,Window,Floor\n${day},30,12.25`);
    const { rows } = await owner.query<{ name: string; amount_cents: string; total: string }>(
      `SELECT l.name, c.amount_cents, r.amount_cents AS total
         FROM counter_revenue_lines c
         JOIN revenue_lines l ON l.id = c.line_id
         JOIN daily_revenue r ON r.id = c.daily_revenue_id
        WHERE c.shop_id = $1 AND c.business_date = $2 ORDER BY l.sort_order`,
      [counted, day],
    );
    expect(rows.map((r) => [r.name, Number(r.amount_cents), Number(r.total)])).toEqual([
      ['Window', 3000, 4225],
      ['Floor', 1225, 4225],
    ]);
  });

  it('marks a day already recorded when the file is checked', async () => {
    const day = nextDay();
    await recordCounterRevenue(member, plain, {
      businessDate: day,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const checked = await check('revenue', plain, `Date,Amount\n${day},5`);
    expect(checked.problems).toEqual([
      {
        line: 2,
        message: `Date: ${day} already has counter revenue recorded. Correct it on the Corrections page instead.`,
      },
    ]);
  });

  it('saves nothing when the database refuses one row, and names that row', async () => {
    const [a, b, c] = [nextDay(), nextDay(), nextDay()];
    const checked = await check('revenue', plain, `Date,Amount\n${a},1\n${b},2\n${c},3`);
    expect(checked.problems).toEqual([]);
    // Recorded after the file was checked, as someone else might at the counter.
    await recordCounterRevenue(member, plain, {
      businessDate: b,
      amountCents: 999,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    const error = await refusal(
      saveImport(admin, plain, checked, { importKey: randomUUID(), fileName: 'invented.csv' }),
    );
    expect(error).toBeInstanceOf(ImportRowRefusedError);
    expect((error as ImportRowRefusedError).line).toBe(3);
    expect((error as Error).message).toMatch(/already has a revenue figure/);

    const { rows } = await owner.query(
      `SELECT 1 FROM daily_revenue WHERE shop_id = $1 AND business_date IN ($2, $3)`,
      [plain, a, c],
    );
    expect(rows).toEqual([]);
  });
});

describe('importing into a closed period', () => {
  it('is refused for an administrator too, with nothing saved and the row named', async () => {
    // An import is an administrator's, and administrators used to pass the
    // closed-period guard, so a file went straight into closed books.
    const [a, b] = [nextDay(), nextDay()];
    const checked = await check('revenue', plain, `Date,Amount\n${a},1\n${b},2`);
    expect(checked.problems).toEqual([]);
    await closePeriod(admin, plain, b, b, null);

    const error = await refusal(
      saveImport(admin, plain, checked, { importKey: randomUUID(), fileName: 'invented.csv' }),
    );
    expect(error).toBeInstanceOf(ImportRowRefusedError);
    expect((error as ImportRowRefusedError).line).toBe(3);
    expect((error as Error).message).toMatch(/closed period, so nothing was saved\. Reopen/);

    const { rows } = await owner.query(
      `SELECT 1 FROM daily_revenue WHERE shop_id = $1 AND business_date IN ($2, $3)`,
      [plain, a, b],
    );
    expect(rows).toEqual([]);
  });
});

describe('importing expenses', () => {
  it('writes payees, and staff for a category that pays staff', async () => {
    const day = nextDay();
    const { count } = await importFile(
      'expenses',
      plain,
      [
        'Date,Category,Paid to,Amount,Notes',
        `${day},${supplies},${payeeName},14.99,bags`,
        `${day},${wages},${staffName},250,`,
      ].join('\n'),
    );
    expect(count).toBe(2);
    const { rows } = await owner.query<{
      category: string;
      payee: string | null;
      person: string | null;
      amount_cents: string;
    }>(
      `SELECT c.name AS category, p.name AS payee, s.name AS person, e.amount_cents
         FROM expenses e
         JOIN expense_categories c ON c.id = e.category_id
         LEFT JOIN payees p ON p.id = e.payee_id
         LEFT JOIN staff s ON s.id = e.staff_id
        WHERE e.shop_id = $1 AND e.business_date = $2 ORDER BY e.amount_cents`,
      [plain, day],
    );
    expect(rows.map((r) => [r.category, r.payee, r.person, Number(r.amount_cents)])).toEqual([
      [supplies, payeeName, null, 1499],
      [wages, null, staffName, 25000],
    ]);
  });

  it('adds nothing a second time when the same import is sent again', async () => {
    const day = nextDay();
    const { checked, importKey } = await importFile(
      'expenses',
      plain,
      `Date,Category,Paid to,Amount\n${day},${supplies},${payeeName},5\n${day},${supplies},${payeeName},5`,
    );
    const again = await refusal(
      saveImport(admin, plain, checked, { importKey, fileName: 'invented.csv' }),
    );
    expect(again).toBeInstanceOf(AlreadyImportedError);
    const { rows } = await owner.query(
      'SELECT 1 FROM expenses WHERE shop_id = $1 AND business_date = $2',
      [plain, day],
    );
    expect(rows).toHaveLength(2);
  });
});

describe('who may import', () => {
  it('refuses a member, who records entries one at a time', async () => {
    const checked = await check('revenue', plain, `Date,Amount\n${nextDay()},1`);
    const error = await refusal(
      saveImport(member, plain, checked, { importKey: randomUUID(), fileName: 'invented.csv' }),
    );
    expect(error).toBeInstanceOf(AuthorizationError);
  });

  it('refuses a file that still has problems', async () => {
    const checked = await check('revenue', plain, 'Date,Amount\nnot-a-date,1');
    expect(checked.problems).not.toEqual([]);
    await expect(
      saveImport(admin, plain, checked, { importKey: randomUUID(), fileName: 'invented.csv' }),
    ).rejects.toThrow(/no problems/);
  });
});
