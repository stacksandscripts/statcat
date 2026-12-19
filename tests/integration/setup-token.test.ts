import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  issueSetupToken,
  redeemSetupToken,
  resolveSetupToken,
  setPassword,
} from '@/lib/auth/service';
import { createSetupToken, RESET_TTL_MS } from '@/lib/auth/setup-token';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * The setup-link lifecycle against the real database.
 *
 * The service connects as statcat_app, so these also confirm the runtime role
 * can still write the two token columns after migration 0015 revoked INSERT and
 * table-level UPDATE on app_users. Accounts are created through the owner
 * connection, because the application deliberately can no longer create one.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';

let owner: Pool;
const created: string[] = [];

async function createUser(status: 'active' | 'inactive' = 'active'): Promise<string> {
  const email = `setup-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'member', $2) RETURNING id`,
    [email, status],
  );
  const id = rows[0]!.id;
  created.push(id);
  return id;
}

async function tokenColumns(userId: string) {
  const { rows } = await owner.query<{
    setup_token_hash: string | null;
    setup_token_expires_at: Date | null;
  }>('SELECT setup_token_hash, setup_token_expires_at FROM app_users WHERE id = $1', [userId]);
  return rows[0]!;
}

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
});

afterEach(async () => {
  if (created.length === 0) return;
  await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [created]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [created]);
  created.length = 0;
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('issuing a setup link', () => {
  it('stores only the hash, never the token', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);

    const row = await tokenColumns(id);
    expect(row.setup_token_hash).toBeTruthy();
    expect(row.setup_token_hash).not.toBe(token);
    expect(row.setup_token_expires_at).toBeInstanceOf(Date);
  });

  it('records the issue in the authentication trail', async () => {
    const id = await createUser();
    await issueSetupToken(id, RESET_TTL_MS);

    const { rows } = await owner.query<{ event: string }>(
      `SELECT event FROM auth_events WHERE user_id = $1 ORDER BY id DESC LIMIT 1`,
      [id],
    );
    expect(rows[0]!.event).toBe('password_reset_issued');
  });

  it('refuses a suspended account', async () => {
    const id = await createUser('inactive');
    await expect(issueSetupToken(id, RESET_TTL_MS)).rejects.toThrow(/no active account/i);
  });

  it('invalidates the previous link when a new one is issued', async () => {
    // Otherwise every link ever handed out would keep working, and re-issuing
    // after a mistaken send would not undo it.
    const id = await createUser();
    const first = await issueSetupToken(id, RESET_TTL_MS);
    const second = await issueSetupToken(id, RESET_TTL_MS);

    expect(await resolveSetupToken(first.token)).toBeNull();
    expect(await resolveSetupToken(second.token)).not.toBeNull();
  });
});

describe('resolving a setup link', () => {
  it('returns the account the link belongs to', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);

    const resolved = await resolveSetupToken(token);
    expect(resolved?.userId).toBe(id);
  });

  it('returns null for a token that was never issued', async () => {
    expect(await resolveSetupToken(createSetupToken())).toBeNull();
  });

  it('returns null for an empty or missing token', async () => {
    expect(await resolveSetupToken('')).toBeNull();
    expect(await resolveSetupToken(null)).toBeNull();
    expect(await resolveSetupToken(undefined)).toBeNull();
  });

  it('returns null once the link has expired', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);
    await owner.query(
      `UPDATE app_users SET setup_token_expires_at = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    expect(await resolveSetupToken(token)).toBeNull();
  });

  it('returns null once the account is suspended, even with a live link', async () => {
    // A link issued before a suspension must not outlive it.
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);
    await owner.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [id]);
    expect(await resolveSetupToken(token)).toBeNull();
  });
});

describe('redeeming a setup link', () => {
  it('is single use: setting a password consumes the token', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);

    await setPassword(id, PASSWORD);

    const row = await tokenColumns(id);
    expect(row.setup_token_hash).toBeNull();
    expect(row.setup_token_expires_at).toBeNull();
    expect(await resolveSetupToken(token)).toBeNull();
  });

  it('clears the lockout, so a reset also answers being locked out', async () => {
    const id = await createUser();
    await owner.query(
      `UPDATE app_users SET failed_login_count = 5, locked_until = now() + interval '15 minutes'
       WHERE id = $1`,
      [id],
    );
    await issueSetupToken(id, RESET_TTL_MS);
    await setPassword(id, PASSWORD);

    const { rows } = await owner.query<{ failed_login_count: number; locked_until: Date | null }>(
      'SELECT failed_login_count, locked_until FROM app_users WHERE id = $1',
      [id],
    );
    expect(rows[0]!.failed_login_count).toBe(0);
    expect(rows[0]!.locked_until).toBeNull();
  });

  it('ends every existing session, so a reset is a real remediation', async () => {
    const id = await createUser();
    await owner.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at)
       VALUES ($1, $2, now() + interval '1 hour', now() + interval '7 days')`,
      [`hash-${randomUUID()}`, id],
    );
    await setPassword(id, PASSWORD);

    const { rows } = await owner.query<{ live: number }>(
      `SELECT count(*)::int AS live FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [id],
    );
    expect(rows[0]!.live).toBe(0);
  });
});

describe('redeeming a link in one step', () => {
  async function storedHash(id: string) {
    const { rows } = await owner.query<{ password_hash: string | null }>(
      'SELECT password_hash FROM app_users WHERE id = $1',
      [id],
    );
    return rows[0]!.password_hash;
  }

  it('sets the password and spends the link together', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);

    await expect(redeemSetupToken(token, PASSWORD)).resolves.toBe(true);
    expect(await storedHash(id)).toBeTruthy();
    expect(await resolveSetupToken(token)).toBeNull();
  });

  it('lets only one of two submissions of the same link set a password', async () => {
    // The page used to look the link up, then set the password by account id.
    // Two submissions in flight together both passed the lookup, and the
    // second password silently replaced the first.
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);

    const results = await Promise.all([
      redeemSetupToken(token, `${PASSWORD}-first`),
      redeemSetupToken(token, `${PASSWORD}-second`),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);

    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM auth_events WHERE user_id = $1 AND event = 'password_set'`,
      [id],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('refuses a link replaced after the page was opened', async () => {
    const id = await createUser();
    const { token: first } = await issueSetupToken(id, RESET_TTL_MS);
    await issueSetupToken(id, RESET_TTL_MS);

    await expect(redeemSetupToken(first, PASSWORD)).resolves.toBe(false);
    expect(await storedHash(id)).toBeNull();
  });

  it('refuses an expired link and a suspended account', async () => {
    const id = await createUser();
    const { token } = await issueSetupToken(id, RESET_TTL_MS);
    await owner.query(
      `UPDATE app_users SET setup_token_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    await expect(redeemSetupToken(token, PASSWORD)).resolves.toBe(false);

    const other = await createUser();
    const { token: live } = await issueSetupToken(other, RESET_TTL_MS);
    await owner.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [other]);
    await expect(redeemSetupToken(live, PASSWORD)).resolves.toBe(false);
    expect(await storedHash(other)).toBeNull();
  });

  it('refuses an empty token without touching anything', async () => {
    await expect(redeemSetupToken('', PASSWORD)).resolves.toBe(false);
  });
});
