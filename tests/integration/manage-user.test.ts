import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { deleteAuthEvents } from './cleanup';

/**
 * `npm run user -- set-password`, run as the operator runs it.
 *
 * must_change_password gated every page but nothing ever set it, so a password
 * typed on the install machine for someone else stayed that person's password
 * for good, known to whoever typed it.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
const created: string[] = [];

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
});

afterAll(async () => {
  await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [created]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [created]);
  await owner.end();
});

async function makeUser(): Promise<{ id: string; email: string }> {
  const email = `cli-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role) VALUES ($1, 'member') RETURNING id`,
    [email],
  );
  created.push(rows[0]!.id);
  return { id: rows[0]!.id, email };
}

/** Runs the script with a password typed on stdin, generated for this run. */
function setPassword(email: string, ...flags: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        'scripts/manage-user.ts',
        'set-password',
        email,
        ...flags,
      ],
      { env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL }, stdio: 'pipe' },
    );
    let out = '';
    child.stdout.on('data', (chunk) => (out += String(chunk)));
    child.stderr.on('data', (chunk) => (out += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
    child.stdin.end(`${randomBytes(18).toString('base64url')}\n`);
  });
}

async function mustChange(id: string): Promise<boolean> {
  const { rows } = await owner.query<{ flag: boolean }>(
    'SELECT must_change_password AS flag FROM app_users WHERE id = $1',
    [id],
  );
  return rows[0]!.flag;
}

describe('a password set from the command line', () => {
  it('must be changed at the next sign-in, since whoever typed it knows it', async () => {
    const { id, email } = await makeUser();
    const result = await setPassword(email);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/asked to choose their own/);
    expect(await mustChange(id)).toBe(true);
  }, 30_000);

  it('is kept with --keep, for an account holder setting their own', async () => {
    const { id, email } = await makeUser();
    await owner.query('UPDATE app_users SET must_change_password = true WHERE id = $1', [id]);
    const result = await setPassword(email, '--keep');
    expect(result.code).toBe(0);
    expect(await mustChange(id)).toBe(false);
  }, 30_000);
});

/** Runs the script with these arguments and nothing typed. */
function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/manage-user.ts', ...args],
      { env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL }, stdio: 'pipe' },
    );
    let out = '';
    child.stdout.on('data', (chunk) => (out += String(chunk)));
    child.stderr.on('data', (chunk) => (out += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
    child.stdin.end();
  });
}

describe('shops set from the command line (migration 0018)', () => {
  it('keeps someone to the shops named, by name, and gives every shop back with all', async () => {
    const name = `CLI shop, ${randomUUID().slice(0, 6)}`;
    const shop = await owner.query<{ id: number }>(
      'INSERT INTO shops (name) VALUES ($1) RETURNING id::int',
      [name],
    );
    const shopId = shop.rows[0]!.id;
    const { id, email } = await makeUser();
    try {
      const kept = await run('set-shops', email, '--shop', name.toUpperCase());
      expect(kept.code).toBe(0);
      expect(kept.out).toContain(`now works at ${name.toUpperCase()}`);
      const access = await owner.query(
        `SELECT u.all_shops, array_agg(us.shop_id::int) AS shops
           FROM app_users u JOIN user_shops us ON us.user_id = u.id AND us.ended_at IS NULL
          WHERE u.id = $1 GROUP BY u.all_shops`,
        [id],
      );
      expect(access.rows[0]).toEqual({ all_shops: false, shops: [shopId] });

      expect((await run('set-shops', email, '--shop', 'No such shop here')).code).not.toBe(0);
      expect((await run('set-shops', email)).code).not.toBe(0);

      const every = await run('set-shops', email, 'all');
      expect(every.out).toContain('now works at every shop');
      const back = await owner.query(
        `SELECT all_shops,
                (SELECT count(*)::int FROM user_shops WHERE user_id = $1 AND ended_at IS NULL) AS open
           FROM app_users WHERE id = $1`,
        [id],
      );
      expect(back.rows[0]).toEqual({ all_shops: true, open: 0 });
    } finally {
      await owner.query('ALTER TABLE user_shops DISABLE TRIGGER user_shops_no_delete');
      await owner.query('DELETE FROM user_shops WHERE user_id = $1', [id]);
      await owner.query('ALTER TABLE user_shops ENABLE TRIGGER user_shops_no_delete');
      await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
    }
  }, 30_000);
});
