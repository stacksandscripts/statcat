import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import {
  NotOrderableError,
  createReferenceRow,
  listReferenceRows,
  moveReferenceRow,
} from '@/lib/revenue/reference-data';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { ConcurrentEditError } from '@/lib/revenue/errors';
import { closeDatabase } from '@/lib/db/client';
import { deleteOrphanTestAudit } from './cleanup';
import { listShops } from '@/lib/shops/shops';

/**
 * The order the expense categories are offered in.
 *
 * `sort_order` existed and was read from the day the categories were seeded,
 * and nothing could write it, so the order was whatever the seed established.
 *
 * These tests run against the shared, seeded category list rather than a
 * fixture of their own, because that list is what the application actually
 * reads and it is not scoped to a shop. So the order is snapshotted and put
 * back afterwards: `schema.test.ts` asserts both the exact categories and their
 * seeded order, and a suite that left the list rearranged would break it
 * depending on which ran first.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
/** The shop the migrations seed. Buyers are per shop; the other lists are shared. */
let shopId: number;
let admin: Principal;
let original: { id: number; sort_order: number }[] = [];

async function names(): Promise<string[]> {
  return (await listReferenceRows('category', shopId)).map((row) => row.name);
}

beforeAll(async () => {
  shopId = (await listShops())[0]!.id;
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });

  const { rows } = await owner.query<{ id: number; sort_order: number }>(
    'SELECT id, sort_order FROM expense_categories ORDER BY id',
  );
  original = rows;

  const email = `orderer-${randomUUID()}@authtest.local`;
  const user = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'admin', 'active') RETURNING id`,
    [email],
  );
  admin = {
    id: user.rows[0]!.id,
    email,
    displayName: 'Orderer',
    role: 'admin',
    status: 'active',
    mustChangePassword: false,
  };
});

afterAll(async () => {
  // Only what this suite created, matched by name. Deleting "everything not in
  // my snapshot" would take rows another suite had created in the meantime.
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Ordering Probe %'`);

  // And the order goes back exactly as it was found.
  for (const row of original) {
    await owner.query('UPDATE expense_categories SET sort_order = $2 WHERE id = $1', [
      row.id,
      row.sort_order,
    ]);
  }

  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(`DELETE FROM revenue_audit WHERE table_name = 'expense_categories'`);
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');

  await owner.query('DELETE FROM app_users WHERE id = $1', [admin.id]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('moving a category', () => {
  it('moves one up, and the list says so', async () => {
    const before = await names();
    const rows = await listReferenceRows('category', shopId);
    const second = rows[1]!;

    const moved = await moveReferenceRow(admin, 'category', second.id, second.version, 'up');
    expect(moved).toBe(true);

    const after = await names();
    expect(after[0]).toBe(before[1]);
    expect(after[1]).toBe(before[0]);
    // Nothing else shifted.
    expect(after.slice(2)).toEqual(before.slice(2));
  });

  it('moves one down again, returning the list to where it started', async () => {
    const before = await names();
    const rows = await listReferenceRows('category', shopId);
    const first = rows[0]!;

    expect(await moveReferenceRow(admin, 'category', first.id, first.version, 'down')).toBe(true);

    const after = await names();
    expect(after[0]).toBe(before[1]);
    expect(after[1]).toBe(before[0]);
  });

  it('changes the order the entry form offers, not merely the admin list', async () => {
    // The point of the feature: /expenses and the day screen read this order.
    const rows = await listReferenceRows('category', shopId);
    const target = rows[2]!;
    await moveReferenceRow(admin, 'category', target.id, target.version, 'up');

    const offered = (await listExpenseCategories()).map((category) => category.name);
    const listed = (await listReferenceRows('category', shopId))
      .filter((row) => row.isActive)
      .map((row) => row.name);
    expect(offered).toEqual(listed);
  });

  it('reports the ends of the list rather than pretending to move', async () => {
    const rows = await listReferenceRows('category', shopId);
    const first = rows[0]!;
    const last = rows[rows.length - 1]!;

    expect(await moveReferenceRow(admin, 'category', first.id, first.version, 'up')).toBe(false);
    expect(await moveReferenceRow(admin, 'category', last.id, last.version, 'down')).toBe(false);

    // And nothing moved as a side effect of asking.
    const after = await listReferenceRows('category', shopId);
    expect(after.map((row) => row.name)).toEqual(rows.map((row) => row.name));
  });

  it('refuses a move made against a stale version', async () => {
    const rows = await listReferenceRows('category', shopId);
    const target = rows[1]!;
    await expect(
      moveReferenceRow(admin, 'category', target.id, target.version + 5, 'up'),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it('refuses to reorder a list that has no order', async () => {
    // Buyers, brands and strains are read alphabetically. Offering a move there
    // would be a control that cannot do anything.
    await expect(moveReferenceRow(admin, 'buyer', 1, 1, 'up')).rejects.toBeInstanceOf(
      NotOrderableError,
    );
  });

  it('records who moved it', async () => {
    const rows = await listReferenceRows('category', shopId);
    const target = rows[1]!;
    await moveReferenceRow(admin, 'category', target.id, target.version, 'up');

    const { rows: audit } = await owner.query<{ actor_id: string | null }>(
      `SELECT actor_id FROM revenue_audit
        WHERE table_name = 'expense_categories' AND row_id = $1 AND operation = 'UPDATE'
        ORDER BY id DESC LIMIT 1`,
      [String(target.id)],
    );
    expect(audit[0]?.actor_id).toBe(admin.id);
  });
});

describe('a newly added category', () => {
  it('goes to the end of the list rather than the top', async () => {
    // It used to take the column default of zero, which put it ahead of every
    // category that had been deliberately ordered.
    const name = `Ordering Probe ${randomUUID().slice(0, 8)}`;
    const { id, created } = await createReferenceRow(admin, 'category', shopId, name);
    expect(created).toBe(true);

    const rows = await listReferenceRows('category', shopId);
    expect(rows[rows.length - 1]).toMatchObject({ id, name });

    // It can then be moved like any other.
    const added = rows[rows.length - 1]!;
    expect(await moveReferenceRow(admin, 'category', added.id, added.version, 'up')).toBe(true);
    const after = await listReferenceRows('category', shopId);
    expect(after[after.length - 2]!.id).toBe(id);
  });
});

describe('a list whose numbering has gone wrong', () => {
  it('repairs duplicate positions rather than refusing to move', async () => {
    // Every row set to the same value, which is what the column default would
    // have produced for anything created before this feature existed.
    await owner.query('UPDATE expense_categories SET sort_order = 0');

    const rows = await listReferenceRows('category', shopId);
    const target = rows[1]!;
    expect(await moveReferenceRow(admin, 'category', target.id, target.version, 'up')).toBe(true);

    const { rows: after } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM (SELECT sort_order FROM expense_categories GROUP BY sort_order HAVING count(*) > 1) d',
    );
    expect(after[0]!.n).toBe(0);

    // And the requested move happened, not merely a renumbering.
    expect((await listReferenceRows('category', shopId))[0]!.id).toBe(target.id);
  });
});
