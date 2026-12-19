import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { testPayee } from './payees';

/**
 * The foundations merging and renaming reference data will stand on.
 *
 * Two of these guard rules that were true only by omission before: reference
 * tables had no audit coverage at all, so a merge would have repointed every
 * row a buyer owned while recording nothing about who did it; and
 * enforce_closed_period was written before the owner role existed, so it
 * refused the one person whose capability set says they may edit closed books.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
const createdBuyers: number[] = [];

/** Acts as a role inside a transaction that is always rolled back. */
async function asRole<T>(role: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.actor_role', $1, true)`, [role]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

async function makeBuyer(): Promise<{ id: number; name: string }> {
  const name = `Ref ${randomUUID().slice(0, 8)}`;
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ((SELECT min(id) FROM shops), $1, lower($1)) RETURNING id`,
    [name],
  );
  createdBuyers.push(rows[0]!.id);
  return { id: rows[0]!.id, name };
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  if (createdBuyers.length === 0) return;
  await owner.query(
    `DELETE FROM buyers b WHERE b.id = ANY($1::bigint[])
       AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.buyer_id = b.id)`,
    [createdBuyers],
  );
  // The audit rows those buyers produced would otherwise accumulate for rows
  // that no longer exist.
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit
        WHERE table_name = 'buyers' AND row_id = ANY($1::text[])`,
      [createdBuyers.map(String)],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
    createdBuyers.length = 0;
  }
});

afterAll(async () => {
  await owner.end();
});

describe('reference data is audited', () => {
  it.each(['buyers', 'brands', 'varieties', 'expense_categories', 'shops'])(
    '%s has an audit trigger',
    async (table) => {
      const { rows } = await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                             JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE NOT t.tgisinternal AND c.relname = $1 AND p.proname = 'record_audit'`,
        [table],
      );
      expect(rows[0]!.n).toBe(1);
    },
  );

  it('records who changed a buyer, and what it looked like before', async () => {
    // Without this, a merge repoints every debt a buyer owns and leaves no
    // trace of who decided the two were one person.
    const { id, name } = await makeBuyer();
    const actor = randomUUID();

    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await client.query('UPDATE buyers SET name = $2 WHERE id = $1', [id, `${name} renamed`]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { rows } = await owner.query<{
      operation: string;
      actor_id: string | null;
      row_before: { name: string };
      row_after: { name: string };
    }>(
      `SELECT operation, actor_id, row_before, row_after
         FROM revenue_audit
        WHERE table_name = 'buyers' AND row_id = $1 AND operation = 'UPDATE'
        ORDER BY id DESC LIMIT 1`,
      [String(id)],
    );
    expect(rows[0]!.actor_id).toBe(actor);
    expect(rows[0]!.row_before.name).toBe(name);
    expect(rows[0]!.row_after.name).toBe(`${name} renamed`);
  });
});

describe('renaming reference data is version-checked', () => {
  it('bumps the version on update', async () => {
    const { id } = await makeBuyer();
    const before = await owner.query<{ version: number }>(
      'SELECT version FROM buyers WHERE id = $1',
      [id],
    );
    expect(before.rows[0]!.version).toBe(1);

    await owner.query('UPDATE buyers SET name = name || $2 WHERE id = $1', [id, ' x']);
    const after = await owner.query<{ version: number }>(
      'SELECT version FROM buyers WHERE id = $1',
      [id],
    );
    expect(after.rows[0]!.version).toBe(2);
  });

  it('lets a stale write be refused by matching on version', async () => {
    // What the column is for: two people renaming from a list one of them has
    // had open. The second write matches no row rather than silently winning.
    const { id } = await makeBuyer();
    await owner.query('UPDATE buyers SET name = $2 WHERE id = $1', [id, 'First rename']);

    const stale = await owner.query('UPDATE buyers SET name = $2 WHERE id = $1 AND version = 1', [
      id,
      'Second rename',
    ]);
    expect(stale.rowCount).toBe(0);
  });
});

describe('closed periods and the owner', () => {
  it('refuses the owner as it refuses everyone, until the period is reopened', async () => {
    // The owner and administrators could once edit a closed period. Since
    // migration 0003 nobody can: it is reopened first.
    await asRole('owner', async (client) => {
      const shop = await client.query<{ id: number }>('SELECT id FROM shops ORDER BY id LIMIT 1');
      const shopId = shop.rows[0]!.id;
      const date = '2099-03-01';

      const category = await client.query<{ id: number }>(
        'SELECT id FROM expense_categories WHERE NOT pays_staff ORDER BY id LIMIT 1',
      );
      const payee = await testPayee(client, category.rows[0]!.id);
      const expense = await client.query<{ id: number }>(
        `INSERT INTO expenses
           (shop_id, business_date, amount_cents, category_id, created_by, updated_by, payee_id)
         VALUES ($1, $2, 1000, $3, NULL, NULL, $4) RETURNING id`,
        [shopId, date, category.rows[0]!.id, payee],
      );
      await client.query(
        `INSERT INTO closed_periods (shop_id, period_start, period_end, closed_by)
         VALUES ($1, $2, $2, NULL)`,
        [shopId, date],
      );

      await client.query('SAVEPOINT closed');
      await expect(
        client.query('UPDATE expenses SET amount_cents = 2000 WHERE id = $1', [
          expense.rows[0]!.id,
        ]),
      ).rejects.toMatchObject({ code: 'SC001' });
      await client.query('ROLLBACK TO SAVEPOINT closed');

      await client.query('UPDATE closed_periods SET reopened_at = now() WHERE shop_id = $1', [
        shopId,
      ]);
      await expect(
        client.query('UPDATE expenses SET amount_cents = 2000 WHERE id = $1', [
          expense.rows[0]!.id,
        ]),
      ).resolves.toBeDefined();
    });
  });

  it('still refuses a member', async () => {
    await asRole('member', async (client) => {
      const shop = await client.query<{ id: number }>('SELECT id FROM shops ORDER BY id LIMIT 1');
      const shopId = shop.rows[0]!.id;
      const date = '2099-03-02';

      const category = await client.query<{ id: number }>(
        'SELECT id FROM expense_categories WHERE NOT pays_staff ORDER BY id LIMIT 1',
      );
      const payee = await testPayee(client, category.rows[0]!.id);
      // Written before the period closes, then frozen.
      await client.query(`SELECT set_config('app.actor_role', 'admin', true)`);
      const expense = await client.query<{ id: number }>(
        `INSERT INTO expenses
           (shop_id, business_date, amount_cents, category_id, created_by, updated_by, payee_id)
         VALUES ($1, $2, 1000, $3, NULL, NULL, $4) RETURNING id`,
        [shopId, date, category.rows[0]!.id, payee],
      );
      await client.query(
        `INSERT INTO closed_periods (shop_id, period_start, period_end, closed_by)
         VALUES ($1, $2, $2, NULL)`,
        [shopId, date],
      );
      await client.query(`SELECT set_config('app.actor_role', 'member', true)`);

      await expect(
        client.query('UPDATE expenses SET amount_cents = 2000 WHERE id = $1', [
          expense.rows[0]!.id,
        ]),
        // SC001 since migration 0020, and nothing else in this schema raises
        // it. It used to be 23001, which five separate guards share — so a
        // hard-delete refusal or an append-only refusal reaching the revenue
        // translator was reported as a closed period, which was usually false.
      ).rejects.toMatchObject({ code: 'SC001' });
    });
  });
});
