import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import {
  checkClaudeKey,
  ClaudeKeyError,
  hashClaudeKey,
  listClaudeKeys,
  makeClaudeKey,
  revokeClaudeKey,
} from '@/lib/claude/keys';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { deleteOrphanTestAudit } from './cleanup';

/**
 * Claude keys (migration 0036): the owner makes a key for Claude, which reads
 * the books through the MCP service. Shown once, kept as a hash the
 * application role cannot read, fixed in what it reads, revoked and never
 * deleted. Every name and key here is invented for this run.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let app: Pool;
const userIds: string[] = [];
const shopIds: number[] = [];
let boss: Principal;
let otherOwner: Principal;
let admin: Principal;
let harbour: number;
let mill: number;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `claude-${randomUUID()}@authtest.local`;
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

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id::int`,
    [name],
  );
  shopIds.push(rows[0]!.id);
  return rows[0]!.id;
}

async function sweep() {
  for (const table of ['claude_key_shops', 'claude_keys']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table}`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );
}

/** A key made in the app by the signed-in owner. */
function makeAs(principal: Principal, shops: 'all' | number[], scopes = ['books']) {
  return withActor(principal, (client) =>
    makeClaudeKey(client, { madeBy: principal.id, label: `Office laptop ${RUN}`, scopes, shops }),
  );
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
  await sweep();
  harbour = await makeShop(`Claude Harbour ${RUN}`);
  mill = await makeShop(`Claude Mill ${RUN}`);
  boss = await makeUser('owner');
  otherOwner = await makeUser('owner');
  admin = await makeUser('admin');
});

beforeEach(sweep);

afterAll(async () => {
  await sweep();
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit WHERE table_name IN ('claude_keys', 'claude_key_shops')`,
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shopIds]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
  await closeDatabase();
});

describe('making a key', () => {
  it('shows the key once and keeps only its hash', async () => {
    const made = await makeAs(boss, [harbour]);
    expect(made.token).toMatch(/^statcat_ck_[A-Za-z0-9_-]{43}$/);

    const { rows } = await owner.query<{ token_hash: string; token_hint: string }>(
      'SELECT token_hash, token_hint FROM claude_keys WHERE id = $1',
      [made.id],
    );
    expect(rows[0]!.token_hash).toBe(hashClaudeKey(made.token));
    expect(rows[0]!.token_hint).toBe(made.token.slice(-4));

    const [listed] = await listClaudeKeys(app);
    expect(listed).toMatchObject({
      id: made.id,
      status: 'active',
      shopIds: [harbour],
      scopes: ['books'],
    });
    expect(JSON.stringify(listed)).not.toContain(rows[0]!.token_hash);
  });

  it('keeps the hash from the application role', async () => {
    await makeAs(boss, 'all');
    expect(await code(app.query('SELECT token_hash FROM claude_keys'))).toBe('42501');
  });

  it('keeps the hash out of the audit trail', async () => {
    const made = await makeAs(boss, 'all');
    const { rows } = await owner.query<{ row_after: Record<string, unknown> }>(
      `SELECT row_after FROM revenue_audit WHERE table_name = 'claude_keys' AND row_id = $1`,
      [String(made.id)],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.row_after).not.toHaveProperty('token_hash');
    expect(rows[0]!.row_after).toHaveProperty('label');
  });

  it('is the owner’s alone (SC076)', async () => {
    expect(await code(makeAs(admin, 'all'))).toBe('SC076');
  });

  it('is made in the signed-in owner’s name only (SC076)', async () => {
    const attempt = withActor(boss, (client) =>
      makeClaudeKey(client, {
        madeBy: otherOwner.id,
        label: 'Not mine',
        scopes: ['books'],
        shops: 'all',
      }),
    );
    expect(await code(attempt)).toBe('SC076');
  });

  it('reads as an owner even from the command line (SC076)', async () => {
    const attempt = makeClaudeKey(owner, {
      madeBy: admin.id,
      label: 'Admin key',
      scopes: ['books'],
      shops: 'all',
    });
    await expect(attempt).rejects.toBeInstanceOf(ClaudeKeyError);
    await expect(attempt).rejects.toThrow(/active owner/);
  });

  it('reads every shop or names at least one (SC077)', async () => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO claude_keys (label, token_hash, token_hint, made_by, scopes, expires_at)
         VALUES ('No shops', $1, 'abcd', $2, '{books}', now() + interval '1 day')`,
        [hashClaudeKey(`statcat_ck_${'a'.repeat(43)}`), boss.id],
      );
      expect(await code(client.query('COMMIT'))).toBe('SC077');
    } finally {
      client.release();
    }
  });

  it('names its shops only when it is made (SC077)', async () => {
    const made = await makeAs(boss, [harbour]);
    const later = withActor(boss, (client) =>
      client.query('INSERT INTO claude_key_shops (key_id, shop_id) VALUES ($1, $2)', [
        made.id,
        mill,
      ]),
    );
    expect(await code(later)).toBe('SC077');

    const everyShop = await makeAs(boss, 'all');
    const extra = owner.query('INSERT INTO claude_key_shops (key_id, shop_id) VALUES ($1, $2)', [
      everyShop.id,
      mill,
    ]);
    expect(await code(extra)).toBe('SC077');
  });

  it('lasts at most 366 days', async () => {
    await expect(
      withActor(boss, (client) =>
        makeClaudeKey(client, {
          madeBy: boss.id,
          label: 'Long',
          scopes: ['books'],
          shops: 'all',
          days: 367,
        }),
      ),
    ).rejects.toThrow(/1 to 366 days/);
    const direct = owner.query(
      `INSERT INTO claude_keys (label, token_hash, token_hint, made_by, all_shops, scopes, expires_at)
       VALUES ('Long', $1, 'abcd', $2, true, '{books}', now() + interval '400 days')`,
      [hashClaudeKey(`statcat_ck_${'b'.repeat(43)}`), boss.id],
    );
    expect(await code(direct)).toBe('23514');
  });

  it('refuses a scope it does not know', async () => {
    await expect(makeAs(boss, 'all', ['everything'])).rejects.toBeInstanceOf(ClaudeKeyError);
  });
});

describe('a key once made', () => {
  it('never changes what it reads (SC077)', async () => {
    const made = await makeAs(boss, [harbour]);
    for (const change of [
      `scopes = '{books,pay}'`,
      `all_shops = true`,
      `expires_at = expires_at + interval '1 day'`,
    ]) {
      const attempt = withActor(boss, (client) =>
        client.query(`UPDATE claude_keys SET ${change} WHERE id = $1`, [made.id]),
      );
      expect(await code(attempt)).toBe('SC077');
    }
    const shops = owner.query('UPDATE claude_key_shops SET shop_id = $1 WHERE key_id = $2', [
      mill,
      made.id,
    ]);
    expect(await code(shops)).toBe('SC077');
  });

  it('may be renamed by the owner, not by an administrator', async () => {
    const made = await makeAs(boss, 'all');
    await withActor(boss, (client) =>
      client.query(`UPDATE claude_keys SET label = 'Till computer' WHERE id = $1`, [made.id]),
    );
    const byAdmin = withActor(admin, (client) =>
      client.query(`UPDATE claude_keys SET label = 'Mine now' WHERE id = $1`, [made.id]),
    );
    expect(await code(byAdmin)).toBe('SC076');
    expect((await listClaudeKeys(app))[0]!.label).toBe('Till computer');
  });

  it('is never deleted', async () => {
    const made = await makeAs(boss, [harbour]);
    expect(await code(app.query('DELETE FROM claude_keys WHERE id = $1', [made.id]))).toBe('42501');
    expect(await code(owner.query('DELETE FROM claude_keys WHERE id = $1', [made.id]))).toBe(
      '23001',
    );
  });
});

describe('checking a key', () => {
  it('grants its scopes and shops', async () => {
    const made = await makeAs(boss, [harbour], ['books', 'stock']);
    expect(await checkClaudeKey(app, made.token)).toEqual({
      keyId: made.id,
      madeBy: boss.id,
      scopes: ['books', 'stock'],
      allShops: false,
      shopIds: [harbour],
    });
  });

  it('gives a key for every shop the shops added later too', async () => {
    const made = await makeAs(boss, 'all');
    const later = await makeShop(`Claude Later ${RUN}`);
    const grant = await checkClaudeKey(app, made.token);
    expect(grant!.shopIds).toEqual(expect.arrayContaining([harbour, mill, later]));
  });

  it('refuses an unknown or malformed key', async () => {
    await makeAs(boss, 'all');
    expect(await checkClaudeKey(app, `statcat_ck_${'z'.repeat(43)}`)).toBeNull();
    expect(await checkClaudeKey(app, 'not a key')).toBeNull();
  });

  it('stops a revoked key, which stays revoked (SC077)', async () => {
    const made = await makeAs(boss, 'all');
    await withActor(boss, (client) =>
      revokeClaudeKey(client, { id: made.id, revokedBy: boss.id, reason: 'Laptop replaced' }),
    );
    expect(await checkClaudeKey(app, made.token)).toBeNull();
    expect((await listClaudeKeys(app))[0]).toMatchObject({
      status: 'revoked',
      revokeReason: 'Laptop replaced',
    });

    const undo = withActor(boss, (client) =>
      client.query(
        `UPDATE claude_keys SET revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL WHERE id = $1`,
        [made.id],
      ),
    );
    expect(await code(undo)).toBe('SC077');
  });

  it('is revoked in the signed-in owner’s name only (SC076)', async () => {
    const made = await makeAs(boss, 'all');
    const attempt = withActor(boss, (client) =>
      revokeClaudeKey(client, { id: made.id, revokedBy: otherOwner.id, reason: 'Someone else' }),
    );
    await expect(attempt).rejects.toThrow(/owner who is signed in/);
  });

  it('refuses a revoke of a key changed since it was shown', async () => {
    const made = await makeAs(boss, 'all');
    const attempt = withActor(boss, (client) =>
      revokeClaudeKey(client, { id: made.id, revokedBy: boss.id, reason: 'Stale', version: 99 }),
    );
    await expect(attempt).rejects.toThrow(/changed since/);
  });

  it('stops an expired key', async () => {
    const made = await makeAs(boss, 'all');
    await owner.query('ALTER TABLE claude_keys DISABLE TRIGGER claude_keys_rules');
    try {
      await owner.query(
        `UPDATE claude_keys SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'
          WHERE id = $1`,
        [made.id],
      );
    } finally {
      await owner.query('ALTER TABLE claude_keys ENABLE TRIGGER claude_keys_rules');
    }
    expect(await checkClaudeKey(app, made.token)).toBeNull();
    expect((await listClaudeKeys(app))[0]!.status).toBe('expired');
  });

  it('stops when its maker is no longer an active owner', async () => {
    const made = await makeAs(otherOwner, 'all');
    expect(await checkClaudeKey(app, made.token)).not.toBeNull();
    await owner.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [otherOwner.id]);
    try {
      expect(await checkClaudeKey(app, made.token)).toBeNull();
    } finally {
      await owner.query(`UPDATE app_users SET status = 'active' WHERE id = $1`, [otherOwner.id]);
    }
  });
});

describe('npm run claude-key', () => {
  function run(...args: string[]): Promise<{ code: number; out: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/manage-claude-key.ts', ...args],
        { env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL }, stdio: 'pipe' },
      );
      let out = '';
      child.stdout.on('data', (chunk) => (out += String(chunk)));
      child.stderr.on('data', (chunk) => (out += String(chunk)));
      child.on('error', reject);
      child.on('close', (exit) => resolve({ code: exit ?? 1, out }));
    });
  }

  it('makes a key for named shops, lists it without the key, and revokes it', async () => {
    const made = await run(
      'create',
      'Back office',
      '--owner',
      boss.email,
      '--shop',
      `Claude Mill ${RUN}`,
    );
    expect(made.code).toBe(0);
    const token = /statcat_ck_[A-Za-z0-9_-]{43}/.exec(made.out)![0];
    const grant = await checkClaudeKey(app, token);
    expect(grant).toMatchObject({ shopIds: [mill], scopes: ['books', 'stock', 'owed'] });

    const listed = await run('list');
    expect(listed.out).toContain('Back office');
    expect(listed.out).not.toContain(token);

    const revoked = await run('revoke', String(grant!.keyId), '--reason', 'Done testing');
    expect(revoked.code).toBe(0);
    expect(await checkClaudeKey(app, token)).toBeNull();
  });

  it('asks for shops when there is more than one', async () => {
    const result = await run('create', 'Back office', '--owner', boss.email);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/more than one shop/);
  });
});
