import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { login, logout, resolveSession, setPassword } from '@/lib/auth/service';
import { hashSessionToken, SESSION_ABSOLUTE_MS } from '@/lib/auth/session';
import { hashPassword } from '@/lib/auth/password';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Authentication against the real database.
 *
 * The service under test connects as statcat_app, the least-privilege role, so
 * these also prove the runtime role has exactly the access it needs — no more.
 * Cleanup uses the owner connection, because the application role deliberately
 * holds no DELETE privilege.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';

let owner: Pool;
const createdUsers: string[] = [];

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  // Sessions and events reference the user, so they go first.
  if (createdUsers.length > 0) {
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [createdUsers]);
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [createdUsers]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [createdUsers]);
    createdUsers.length = 0;
  }
  await deleteAuthEvents(owner, `email_attempted LIKE '%@authtest.local'`);
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

interface TestUserOptions {
  role?: 'member' | 'admin';
  status?: 'active' | 'inactive';
  withPassword?: boolean;
}

async function createUser(options: TestUserOptions = {}) {
  const { role = 'member', status = 'active', withPassword = true } = options;
  const email = `user-${randomUUID()}@authtest.local`;
  const hash = withPassword ? await hashPassword(PASSWORD) : null;
  const { rows } = await owner.query<{ id: string }>(
    // The hash column is nullable, so the parameter is cast explicitly;
    // otherwise PostgreSQL cannot infer a type for a bare NULL.
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
     VALUES ($1, $2, $3, $4::text, $5::timestamptz)
     RETURNING id`,
    [email, role, status, hash, hash ? new Date() : null],
  );
  const id = rows[0]!.id;
  createdUsers.push(id);
  return { id, email };
}

async function eventsFor(userId: string): Promise<string[]> {
  const { rows } = await owner.query<{ event: string }>(
    'SELECT event FROM auth_events WHERE user_id = $1 ORDER BY id',
    [userId],
  );
  return rows.map((r) => r.event);
}

describe('login', () => {
  it('accepts correct credentials and opens a session', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.principal.id).toBe(user.id);
    expect(result.principal.role).toBe('member');
    expect(result.token).toHaveLength(43); // 32 random bytes, base64url
    expect(await eventsFor(user.id)).toEqual(['login_success']);
  });

  it('is case-insensitive on the email address', async () => {
    const user = await createUser();
    const result = await login(user.email.toUpperCase(), PASSWORD);
    expect(result.ok).toBe(true);
  });

  it('rejects a wrong password and records it as one the limits count', async () => {
    const user = await createUser();
    const result = await login(user.email, 'not-the-right-password');

    expect(result).toEqual({ ok: false, reason: 'invalid_credentials' });
    const { rows } = await owner.query<{ event: string; detail: string }>(
      'SELECT event, detail FROM auth_events WHERE user_id = $1',
      [user.id],
    );
    expect(rows).toEqual([{ event: 'login_failure', detail: 'wrong password' }]);
  });

  it('gives an unknown address the same answer as a wrong password', async () => {
    const result = await login(`nobody-${randomUUID()}@authtest.local`, PASSWORD);
    expect(result).toEqual({ ok: false, reason: 'invalid_credentials' });
  });

  it('records an attempt against an address that has no account', async () => {
    const email = `ghost-${randomUUID()}@authtest.local`;
    await login(email, PASSWORD);
    const { rows } = await owner.query<{ user_id: string | null; event: string }>(
      'SELECT user_id, event FROM auth_events WHERE email_attempted = $1',
      [email],
    );
    // No foreign key to hang it on, but the attempt is still on the record.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: null, event: 'login_failure' });
  });

  it('locks the account after five consecutive failures', async () => {
    const user = await createUser();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(await login(user.email, 'wrong')).toEqual({
        ok: false,
        reason: 'invalid_credentials',
      });
    }

    const fifth = await login(user.email, 'wrong');
    expect(fifth.ok).toBe(false);
    if (fifth.ok) return;
    expect(fifth.reason).toBe('locked');
    expect(fifth.retryAfter).toBeInstanceOf(Date);

    // The correct password does not help while the lock stands.
    const locked = await login(user.email, PASSWORD);
    expect(locked.ok).toBe(false);
    if (locked.ok) return;
    expect(locked.reason).toBe('locked');

    // Five counted guesses, the lock, and the refused right password, which is
    // not counted (migration 0019).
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

  it('accepts the correct password once the lock has expired', async () => {
    const user = await createUser();
    for (let i = 0; i < 5; i += 1) {
      await owner.query(
        `INSERT INTO auth_events (user_id, event, detail, occurred_at)
         VALUES ($1, 'login_failure', 'wrong password', now() - interval '16 minutes')`,
        [user.id],
      );
    }
    const result = await login(user.email, PASSWORD);
    expect(result.ok).toBe(true);
  });

  it('starts the count again after a successful login', async () => {
    const user = await createUser();
    for (let i = 0; i < 4; i += 1) await login(user.email, 'wrong');
    expect((await login(user.email, PASSWORD)).ok).toBe(true);
    for (let i = 0; i < 4; i += 1) {
      expect(await login(user.email, 'wrong')).toEqual({
        ok: false,
        reason: 'invalid_credentials',
      });
    }
    const { rows } = await owner.query<{ last_login_at: Date | null }>(
      'SELECT last_login_at FROM app_users WHERE id = $1',
      [user.id],
    );
    expect(rows[0]!.last_login_at).toBeInstanceOf(Date);
  });

  it('refuses an inactive account even with the right password', async () => {
    const user = await createUser({ status: 'inactive' });
    expect(await login(user.email, PASSWORD)).toEqual({ ok: false, reason: 'inactive' });
  });

  it('reports when an account has no password yet', async () => {
    const user = await createUser({ withPassword: false });
    expect(await login(user.email, PASSWORD)).toEqual({ ok: false, reason: 'setup_required' });
  });

  it('stores only the hash of the session token', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const raw = await owner.query('SELECT 1 FROM sessions WHERE token_hash = $1', [result.token]);
    expect(raw.rowCount).toBe(0);

    const hashed = await owner.query('SELECT 1 FROM sessions WHERE token_hash = $1', [
      hashSessionToken(result.token),
    ]);
    expect(hashed.rowCount).toBe(1);
  });

  it('never lets the sliding expiry exceed the absolute ceiling', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { rows } = await owner.query<{ expires_at: Date; absolute_expires_at: Date }>(
      'SELECT expires_at, absolute_expires_at FROM sessions WHERE token_hash = $1',
      [hashSessionToken(result.token)],
    );
    const { expires_at, absolute_expires_at } = rows[0]!;
    expect(expires_at.getTime()).toBeLessThanOrEqual(absolute_expires_at.getTime());
    expect(absolute_expires_at.getTime() - Date.now()).toBeLessThanOrEqual(
      SESSION_ABSOLUTE_MS + 5000,
    );
  });
});

describe('resolveSession', () => {
  it('returns the principal for a live session', async () => {
    const user = await createUser({ role: 'admin' });
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    const principal = await resolveSession(result.token);
    expect(principal).toMatchObject({ id: user.id, role: 'admin', status: 'active' });
  });

  it('returns nothing for an absent, unknown, or malformed token', async () => {
    expect(await resolveSession(undefined)).toBeNull();
    expect(await resolveSession('')).toBeNull();
    expect(await resolveSession('not-a-real-token')).toBeNull();
  });

  it('reflects a role change immediately, without waiting for expiry', async () => {
    const user = await createUser({ role: 'member' });
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    await owner.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [user.id]);
    expect((await resolveSession(result.token))?.role).toBe('admin');
  });

  it('ends the session when the account is deactivated', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    await owner.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [user.id]);
    expect(await resolveSession(result.token)).toBeNull();

    // Not merely refused: the session row is revoked, so it cannot come back.
    const { rows } = await owner.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM sessions WHERE token_hash = $1',
      [hashSessionToken(result.token)],
    );
    expect(rows[0]!.revoked_at).toBeInstanceOf(Date);
  });

  it('rejects an expired session', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    await owner.query(
      `UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`,
      [hashSessionToken(result.token)],
    );
    expect(await resolveSession(result.token)).toBeNull();
  });

  it('clamps the sliding extension to the absolute ceiling', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    // A session near the end of its life, idle long enough to be touched.
    const ceiling = new Date(Date.now() + 60_000);
    await owner.query(
      `UPDATE sessions
       SET absolute_expires_at = $2,
           expires_at = LEAST(expires_at, $2),
           last_seen_at = now() - interval '1 hour'
       WHERE token_hash = $1`,
      [hashSessionToken(result.token), ceiling],
    );

    // Resolving touches the session, which would otherwise push the sliding
    // window twelve hours out and defeat the ceiling entirely.
    expect(await resolveSession(result.token)).not.toBeNull();

    const { rows } = await owner.query<{ expires_at: Date; absolute_expires_at: Date }>(
      'SELECT expires_at, absolute_expires_at FROM sessions WHERE token_hash = $1',
      [hashSessionToken(result.token)],
    );
    expect(rows[0]!.expires_at.getTime()).toBeLessThanOrEqual(
      rows[0]!.absolute_expires_at.getTime(),
    );
    expect(rows[0]!.expires_at.getTime()).toBeLessThanOrEqual(ceiling.getTime() + 1000);
  });

  it('cannot have its window pushed beyond the ceiling, even by direct SQL', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    await expect(
      owner.query(
        `UPDATE sessions SET expires_at = absolute_expires_at + interval '1 day'
         WHERE token_hash = $1`,
        [hashSessionToken(result.token)],
      ),
    ).rejects.toThrow(/sessions_expiry_ordering/);
  });
});

describe('logout and password changes', () => {
  it('revokes the session on sign out', async () => {
    const user = await createUser();
    const result = await login(user.email, PASSWORD);
    if (!result.ok) throw new Error('login failed');

    await logout(result.token);
    expect(await resolveSession(result.token)).toBeNull();
    expect(await eventsFor(user.id)).toEqual(['login_success', 'logout']);
  });

  it('ends every existing session when the password changes', async () => {
    const user = await createUser();
    const first = await login(user.email, PASSWORD);
    const second = await login(user.email, PASSWORD);
    if (!first.ok || !second.ok) throw new Error('login failed');

    await setPassword(user.id, 'a-brand-new-long-password');

    // A password change is a remediation, so anyone already holding a session
    // is signed out, not just future logins.
    expect(await resolveSession(first.token)).toBeNull();
    expect(await resolveSession(second.token)).toBeNull();
    expect(await login(user.email, PASSWORD)).toEqual({ ok: false, reason: 'invalid_credentials' });
    expect((await login(user.email, 'a-brand-new-long-password')).ok).toBe(true);
  });
});
