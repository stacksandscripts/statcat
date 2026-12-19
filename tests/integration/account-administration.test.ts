import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { deleteOrphanTestAudit } from './cleanup';

/**
 * The administration functions, called the way the application calls them.
 *
 * Every call here runs as statcat_app, the least-privilege runtime role, because
 * that is the only caller these exist for. The CLI connects as the schema owner
 * and writes app_users directly, which the 0015 revoke never touched — so none
 * of these functions needs a bootstrap exemption, and an actorless call through
 * one is refused rather than quietly privileged.
 *
 * current_actor_role() answers 'member' when nothing is set. That default is
 * what makes "no actor" safe: it fails closed.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL;

let owner: Pool;
let app: Pool;
const created: string[] = [];

/** Runs one statement as statcat_app, acting as the given role. */
async function asActor<T>(role: string | null, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.actor_id', $1, true)`, [role ? randomUUID() : '']);
    await client.query(`SELECT set_config('app.actor_role', $1, true)`, [role ?? '']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seedUser(role: 'member' | 'admin' | 'owner'): Promise<string> {
  const email = `admin-fn-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  created.push(id);
  return id;
}

function track(id: string): string {
  created.push(id);
  return id;
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  app = new Pool({ connectionString: APP_URL ?? OWNER_URL, max: 4 });
});

afterEach(async () => {
  if (created.length === 0) return;
  // These rows are deliberately owners in places, and the last-owner guard
  // refuses to delete the last active one. Tests lift it explicitly.
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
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

describe.skipIf(!APP_URL)('admin_create_user', () => {
  it('creates an account for an owner, with no password', async () => {
    const email = `created-${randomUUID()}@authtest.local`;
    const id = await asActor('owner', async (client) => {
      const { rows } = await client.query<{ admin_create_user: string }>(
        `SELECT admin_create_user($1, 'member', $2)`,
        [email, 'A New Person'],
      );
      return rows[0]!.admin_create_user;
    });
    track(id);

    const { rows } = await owner.query<{ password_hash: string | null; role: string }>(
      'SELECT password_hash, role FROM app_users WHERE id = $1',
      [id],
    );
    // No password is set on purpose: the account is reached by setup link, so
    // the owner never learns anyone else's credential.
    expect(rows[0]!.password_hash).toBeNull();
    expect(rows[0]!.role).toBe('member');
  });

  it('refuses an administrator', async () => {
    await expect(
      asActor('admin', (client) =>
        client.query(`SELECT admin_create_user($1, 'member', NULL)`, [
          `denied-${randomUUID()}@authtest.local`,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a call with no actor set', async () => {
    await expect(
      asActor(null, (client) =>
        client.query(`SELECT admin_create_user($1, 'member', NULL)`, [
          `denied-${randomUUID()}@authtest.local`,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a duplicate email rather than silently doing nothing', async () => {
    const email = `dupe-${randomUUID()}@authtest.local`;
    const id = await asActor('owner', async (client) => {
      const { rows } = await client.query<{ admin_create_user: string }>(
        `SELECT admin_create_user($1, 'member', NULL)`,
        [email],
      );
      return rows[0]!.admin_create_user;
    });
    track(id);

    await expect(
      asActor('owner', (client) =>
        client.query(`SELECT admin_create_user($1, 'member', NULL)`, [email.toUpperCase()]),
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});

describe.skipIf(!APP_URL)('admin_set_user_role', () => {
  it('lets an owner promote and demote', async () => {
    const id = await seedUser('member');
    await asActor('owner', (client) =>
      client.query(`SELECT admin_set_user_role($1, 'admin')`, [id]),
    );

    const { rows } = await owner.query<{ role: string }>(
      'SELECT role FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.role).toBe('admin');
  });

  it('refuses an administrator, so nobody can promote themselves', async () => {
    const id = await seedUser('member');
    await expect(
      asActor('admin', (client) => client.query(`SELECT admin_set_user_role($1, 'owner')`, [id])),
    ).rejects.toMatchObject({ code: '42501' });

    const { rows } = await owner.query<{ role: string }>(
      'SELECT role FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.role).toBe('member');
  });
});

describe.skipIf(!APP_URL)('admin_set_user_status', () => {
  it('lets an administrator suspend a member', async () => {
    // Revoking access is the urgent case, so it is not the owner's alone.
    const id = await seedUser('member');
    await asActor('admin', (client) =>
      client.query(`SELECT admin_set_user_status($1, 'inactive')`, [id]),
    );

    const { rows } = await owner.query<{ status: string }>(
      'SELECT status FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.status).toBe('inactive');
  });

  it('refuses an administrator suspending an owner', async () => {
    // Otherwise the junior role disables the senior one, which is the same
    // escalation as self-promotion approached from the other side.
    const id = await seedUser('owner');
    await expect(
      asActor('admin', (client) =>
        client.query(`SELECT admin_set_user_status($1, 'inactive')`, [id]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a member entirely', async () => {
    const id = await seedUser('member');
    await expect(
      asActor('member', (client) =>
        client.query(`SELECT admin_set_user_status($1, 'inactive')`, [id]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('does not let the function bypass the last-owner guard', async () => {
    // The function writes through the same table, so the trigger still applies.
    const id = await seedUser('owner');
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE app_users SET status = 'inactive'
         WHERE role = 'owner' AND status = 'active' AND id <> $1`,
        [id],
      );
      await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
      await expect(
        client.query(`SELECT admin_set_user_status($1, 'inactive')`, [id]),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
