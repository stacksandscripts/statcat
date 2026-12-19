import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';

/**
 * Every audited write names who made it.
 *
 * Twice now, a table gained an audit trigger and a path written afterwards
 * wrote to it on a plain pool connection, recording a null actor. A null actor
 * is this schema's signal that a change did not come through the dashboard at
 * all, so an unattributed write does not merely lose a name — it misreports a
 * screen action as a hand-written one. Both were caught by noticing. This
 * catches the next one.
 *
 * Deliberately a representative sample rather than all fourteen audited
 * tables: the business tables need shops, categories and dates to insert at
 * all, and the fixture weight would buy little. The four reference tables are
 * where the mistake happened both times.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterAll(async () => {
  await owner.end();
});

const CASES: { table: string; column: string }[] = [
  { table: 'buyers', column: 'name' },
  { table: 'brands', column: 'name' },
  { table: 'varieties', column: 'canonical_name' },
  { table: 'expense_categories', column: 'name' },
];

describe('audited writes record an actor', () => {
  it.each(CASES)('$table names who inserted the row', async ({ table, column }) => {
    const actor = randomUUID();
    const name = `Actor ${randomUUID().slice(0, 8)}`;
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      // Exactly what withActor does, and what a plain pool query does not.
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      // Buyers belong to a shop; the other lists are shared.
      const inserted = await client.query<{ id: number }>(
        table === 'buyers'
          ? `INSERT INTO buyers (shop_id, name, normalized_key)
             VALUES ((SELECT min(id) FROM shops), $1, lower($1)) RETURNING id`
          : `INSERT INTO ${table} (${column}, normalized_key) VALUES ($1, lower($1)) RETURNING id`,
        [name],
      );
      const { rows } = await client.query<{ actor_id: string | null }>(
        `SELECT actor_id FROM revenue_audit
          WHERE table_name = $1 AND row_id = $2 AND operation = 'INSERT'
          ORDER BY id DESC LIMIT 1`,
        [table, String(inserted.rows[0]!.id)],
      );
      expect(rows[0]?.actor_id).toBe(actor);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('records a null actor when nothing set one, which is the out-of-band signal', async () => {
    // The behaviour the tests above depend on meaning something: null is not a
    // default, it is a statement that the change did not come from the app.
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query<{ id: number }>(
        `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ((SELECT min(id) FROM shops), $1, lower($1)) RETURNING id`,
        [`Unattributed ${randomUUID().slice(0, 8)}`],
      );
      const { rows } = await client.query<{ actor_id: string | null }>(
        `SELECT actor_id FROM revenue_audit
          WHERE table_name = 'buyers' AND row_id = $1 ORDER BY id DESC LIMIT 1`,
        [String(inserted.rows[0]!.id)],
      );
      expect(rows[0]!.actor_id).toBeNull();
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
