import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { deleteOrphanTestAudit } from './cleanup';

/**
 * Account administration against the real database.
 *
 * These cannot pass by accident of application code: they issue SQL directly as
 * statcat_app, the role the running application actually connects as. If the
 * privilege were granted back, authorize.ts would still say the right thing and
 * these would fail.
 *
 * The owner connection stands in for the CLI, which connects as the schema owner
 * and is how the first account is created.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL;

let owner: Pool;
let app: Pool;
const created: string[] = [];

async function createUser(role: 'member' | 'admin' | 'owner', status = 'active'): Promise<string> {
  const email = `user-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, $3) RETURNING id`,
    [email, role, status],
  );
  const id = rows[0]!.id;
  created.push(id);
  return id;
}

/**
 * Runs work in a transaction that is always rolled back.
 *
 * The last-owner guard depends on how many active owners exist, which is state
 * this suite does not control — a real owner gets promoted the first time the
 * shop sets one up. Isolating each assertion inside a transaction lets a test
 * establish "this is the only owner" as a fact and leave no trace of having
 * done so.
 */
async function inRollback<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** Leaves `keep` as the only active owner. Safe: each row still sees `keep`. */
async function isolateOwner(client: PoolClient, keep: string): Promise<void> {
  await client.query(
    `UPDATE app_users SET status = 'inactive'
     WHERE role = 'owner' AND status = 'active' AND id <> $1`,
    [keep],
  );
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  app = new Pool({ connectionString: APP_URL ?? OWNER_URL, max: 2 });
});

afterEach(async () => {
  if (created.length === 0) return;
  // The guard refuses to demote or delete the last active owner, and these rows
  // are deliberately owners. Tests lift it explicitly, exactly as they do for
  // auth_events — that it takes this much effort is the point.
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [created]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    created.length = 0;
  }
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
});

// Without a runtime connection string these would run as the owner and prove
// nothing, so they are skipped rather than passing vacuously.
describe.skipIf(!APP_URL)('the runtime role cannot administer accounts', () => {
  it('cannot create an account', async () => {
    await expect(
      app.query(`INSERT INTO app_users (email, role) VALUES ($1, 'admin')`, [
        `denied-${randomUUID()}@authtest.local`,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot promote an existing account', async () => {
    const id = await createUser('member');
    await expect(
      app.query(`UPDATE app_users SET role = 'owner' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '42501' });

    const { rows } = await owner.query('SELECT role FROM app_users WHERE id = $1', [id]);
    expect(rows[0].role).toBe('member');
  });

  it('cannot reactivate a deactivated account', async () => {
    const id = await createUser('member', 'inactive');
    await expect(
      app.query(`UPDATE app_users SET status = 'active' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('can still write the columns signing in depends on', async () => {
    // The revoke has to be surgical: withhold role and status without breaking
    // throttling, lockout, or password management.
    const id = await createUser('member');
    await expect(
      app.query(
        `UPDATE app_users
         SET failed_login_count = 1, locked_until = now(), last_login_at = now(),
             password_hash = 'x', password_updated_at = now(),
             must_change_password = true,
             setup_token_hash = NULL, setup_token_expires_at = NULL
         WHERE id = $1`,
        [id],
      ),
    ).resolves.toBeDefined();
  });
});

describe('the shop cannot be left without an owner', () => {
  it('refuses to demote the only active owner', async () => {
    const id = await createUser('owner');
    await inRollback(async (client) => {
      await isolateOwner(client, id);
      await expect(
        client.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [id]),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('refuses to deactivate the only active owner', async () => {
    const id = await createUser('owner');
    await inRollback(async (client) => {
      await isolateOwner(client, id);
      await expect(
        client.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [id]),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('refuses to delete the only active owner', async () => {
    const id = await createUser('owner');
    await inRollback(async (client) => {
      await isolateOwner(client, id);
      await expect(client.query('DELETE FROM app_users WHERE id = $1', [id])).rejects.toMatchObject(
        { code: '23514' },
      );
    });
  });

  // A BEFORE trigger that returns NULL cancels the row, and NEW is NULL on a
  // delete, so the guard once skipped every delete without saying so.
  it('lets an account that is not an owner be deleted', async () => {
    const id = await createUser('member');
    await inRollback(async (client) => {
      const result = await client.query('DELETE FROM app_users WHERE id = $1', [id]);
      expect(result.rowCount).toBe(1);
    });
  });

  it('lets an owner be deleted while another active owner remains', async () => {
    const first = await createUser('owner');
    const second = await createUser('owner');
    await inRollback(async (client) => {
      await isolateOwner(client, first);
      await client.query(`UPDATE app_users SET status = 'active' WHERE id = $1`, [second]);
      const result = await client.query('DELETE FROM app_users WHERE id = $1', [first]);
      expect(result.rowCount).toBe(1);
      const { rows } = await client.query('SELECT 1 FROM app_users WHERE id = $1', [first]);
      expect(rows).toHaveLength(0);
    });
  });

  it('allows the handover when a replacement is promoted first', async () => {
    const first = await createUser('owner');
    const second = await createUser('admin');

    await inRollback(async (client) => {
      await isolateOwner(client, first);
      await client.query(`UPDATE app_users SET role = 'owner' WHERE id = $1`, [second]);
      await expect(
        client.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [first]),
      ).resolves.toBeDefined();

      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM app_users WHERE role = 'owner' AND status = 'active'`,
      );
      expect(rows[0].n).toBe(1);
    });
  });

  it('leaves an owner alone when the change keeps them an active owner', async () => {
    const id = await createUser('owner');
    await inRollback(async (client) => {
      await isolateOwner(client, id);
      await expect(
        client.query(`UPDATE app_users SET display_name = 'Renamed' WHERE id = $1`, [id]),
      ).resolves.toBeDefined();
    });
  });

  it('does not obstruct an account that was never an owner', async () => {
    const id = await createUser('member');
    await expect(
      owner.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [id]),
    ).resolves.toBeDefined();
  });
});
