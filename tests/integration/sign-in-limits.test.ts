import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomInt, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { changeOwnPassword, login } from '@/lib/auth/service';
import { hashPassword } from '@/lib/auth/password';
import { listUsers } from '@/lib/auth/directory';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Sign-in limits (migration 0019), against the real database.
 *
 * The case that matters most is the owner's: someone else's wrong passwords,
 * from somewhere else, must not keep the owner out of their own dashboard.
 * Before this, five wrong passwords from anywhere locked the account for
 * everyone.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';

let owner: Pool;
const createdUsers: string[] = [];
const usedAddresses: string[] = [];

/** An invented address from the benchmarking range, unique to one test. */
function address(): string {
  const ip = `198.18.${randomInt(0, 255)}.${randomInt(1, 255)}`;
  usedAddresses.push(ip);
  return ip;
}

const at = (ipAddress: string) => ({ ipAddress, userAgent: 'vitest' });

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  await deleteAuthEvents(owner, 'ip_address = ANY($1::text[])', [usedAddresses]);
  usedAddresses.length = 0;
  if (createdUsers.length > 0) {
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [createdUsers]);
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [createdUsers]);
    // An owner made here may be the test database's only one, which the
    // last-owner rule refuses to remove; that rule is for real installs.
    await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
    try {
      await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [createdUsers]);
    } finally {
      await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    }
    createdUsers.length = 0;
  }
  await deleteAuthEvents(owner, `email_attempted LIKE '%@limits.authtest.local'`);
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function createUser(role: 'member' | 'admin' | 'owner' = 'member') {
  const email = `user-${randomUUID()}@limits.authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
     VALUES ($1, $2, 'active', $3, now()) RETURNING id`,
    [email, role, await hashPassword(PASSWORD)],
  );
  createdUsers.push(rows[0]!.id);
  return { id: rows[0]!.id, email };
}

async function eventsFor(userId: string): Promise<string[]> {
  const { rows } = await owner.query<{ event: string }>(
    'SELECT event FROM auth_events WHERE user_id = $1 ORDER BY id',
    [userId],
  );
  return rows.map((row) => row.event);
}

async function guess(email: string, ip: string, times: number) {
  const results = [];
  for (let i = 0; i < times; i += 1) results.push(await login(email, `wrong-${i}`, at(ip)));
  return results;
}

describe('an account at an address', () => {
  it("does not lock the owner out of their own device because of someone else's guesses", async () => {
    const theOwner = await createUser('owner');
    const stranger = address();
    const ownersDevice = address();

    const guesses = await guess(theOwner.email, stranger, 8);
    expect(guesses.at(-1)).toMatchObject({ ok: false, reason: 'locked' });

    const result = await login(theOwner.email, PASSWORD, at(ownersDevice));
    expect(result.ok).toBe(true);
  });

  it('locks after five wrong passwords, there only, and the right one waits too', async () => {
    const user = await createUser();
    const ip = address();

    const results = await guess(user.email, ip, 5);
    expect(results.slice(0, 4).every((r) => !r.ok && r.reason === 'invalid_credentials')).toBe(
      true,
    );
    const fifth = results[4]!;
    expect(fifth).toMatchObject({ ok: false, reason: 'locked' });
    if (fifth.ok) return;
    expect(fifth.retryAfter!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);

    expect(await login(user.email, PASSWORD, at(ip))).toMatchObject({
      ok: false,
      reason: 'locked',
    });
    expect(await eventsFor(user.id)).toEqual([
      'login_failure',
      'login_failure',
      'login_failure',
      'login_failure',
      'login_failure',
      'locked_out',
      'throttled',
    ]);
  });

  it('does not extend a lock for attempts refused while it stands', async () => {
    const user = await createUser();
    const ip = address();
    const [, , , , fifth] = await guess(user.email, ip, 5);
    const later = await guess(user.email, ip, 3);
    for (const result of later) {
      expect(result).toMatchObject({ ok: false, reason: 'locked' });
      if (!result.ok && fifth && !fifth.ok) {
        expect(result.retryAfter!.getTime()).toBe(fifth.retryAfter!.getTime());
      }
    }
  });

  it('lets the right password in once the counted attempts have aged out', async () => {
    const user = await createUser();
    const ip = address();
    for (let i = 0; i < 5; i += 1) {
      await owner.query(
        `INSERT INTO auth_events (user_id, event, detail, ip_address, occurred_at)
         VALUES ($1, 'login_failure', 'wrong password', $2, now() - interval '16 minutes')`,
        [user.id, ip],
      );
    }
    expect((await login(user.email, PASSWORD, at(ip))).ok).toBe(true);
  });

  it('starts counting again after a successful sign-in', async () => {
    const user = await createUser();
    const ip = address();
    await guess(user.email, ip, 4);
    expect((await login(user.email, PASSWORD, at(ip))).ok).toBe(true);
    const next = await guess(user.email, ip, 4);
    expect(next.every((r) => !r.ok && r.reason === 'invalid_credentials')).toBe(true);
  });

  it('counts each of a burst of simultaneous guesses, so a burst cannot outrun the limit', async () => {
    const user = await createUser();
    const ip = address();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => login(user.email, `burst-${i}`, at(ip))),
    );
    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM auth_events
        WHERE user_id = $1 AND event = 'login_failure'`,
      [user.id],
    );
    // Hashing runs before the lock, so a burst may all be hashed, but only
    // five are judged as guesses; the rest are refused as throttled.
    expect(rows[0]!.n).toBe(5);
    expect(await login(user.email, PASSWORD, at(ip))).toMatchObject({ reason: 'locked' });
  });

  it('counts wrong current passwords on the change-password form at the same address', async () => {
    const user = await createUser();
    const ip = address();
    for (let i = 0; i < 4; i += 1) {
      expect(await changeOwnPassword(user.id, `wrong-${i}`, 'replacement-password-1', at(ip))).toBe(
        'incorrect',
      );
    }
    expect(await changeOwnPassword(user.id, 'wrong-5', 'replacement-password-1', at(ip))).toBe(
      'locked',
    );
    expect(await login(user.email, PASSWORD, at(ip))).toMatchObject({ reason: 'locked' });
    expect((await login(user.email, PASSWORD, at(address()))).ok).toBe(true);
  });

  it('shows on the Accounts page while locked anywhere', async () => {
    const user = await createUser();
    await guess(user.email, address(), 5);
    const accounts = await listUsers();
    const row = accounts.find((account) => account.id === user.id);
    expect(row?.lockedUntil).toBeInstanceOf(Date);
  });

  it('is lifted at every address by `statcat user unlock`', async () => {
    const user = await createUser();
    const ip = address();
    await guess(user.email, ip, 5);
    const result = spawnSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        'scripts/manage-user.ts',
        'unlock',
        user.email,
      ],
      { env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL }, encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect((await login(user.email, PASSWORD, at(ip))).ok).toBe(true);
  });
});

describe('an address', () => {
  it('is locked out after twenty failures across accounts, and other addresses are not', async () => {
    const ip = address();
    const someone = await createUser();
    // Unknown addresses count too: that is how a guesser walks a list.
    for (let i = 0; i < 20; i += 1) {
      await login(`nobody-${i}-${randomUUID()}@limits.authtest.local`, PASSWORD, at(ip));
    }
    expect(await login(someone.email, PASSWORD, at(ip))).toMatchObject({
      ok: false,
      reason: 'locked',
    });
    expect((await login(someone.email, PASSWORD, at(address()))).ok).toBe(true);
  });

  it('records an attempt from a locked-out address as throttled, not as a guess', async () => {
    const ip = address();
    for (let i = 0; i < 20; i += 1) {
      await login(`nobody-${i}-${randomUUID()}@limits.authtest.local`, PASSWORD, at(ip));
    }
    await login(`late-${randomUUID()}@limits.authtest.local`, PASSWORD, at(ip));
    const { rows } = await owner.query<{ event: string }>(
      `SELECT event FROM auth_events WHERE ip_address = $1 ORDER BY id DESC LIMIT 1`,
      [ip],
    );
    expect(rows[0]!.event).toBe('throttled');
  });

  it('never applies when the address is unknown, so one guesser cannot lock out everyone', async () => {
    const user = await createUser();
    for (let i = 0; i < 20; i += 1) {
      await login(`nobody-${i}-${randomUUID()}@limits.authtest.local`, PASSWORD, {});
    }
    expect((await login(user.email, PASSWORD, {})).ok).toBe(true);
  });
});
