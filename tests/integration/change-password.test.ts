import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { changeOwnPassword, login } from '@/lib/auth/service';
import { hashPassword } from '@/lib/auth/password';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Self-service password change against the real database.
 *
 * The rule worth proving is that knowing the current password is required. A
 * stolen session must not be enough to take an account over permanently, and
 * changing its password is exactly that.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const CURRENT = 'the-current-password-1';
const REPLACEMENT = 'the-replacement-password-2';

let owner: Pool;
const created: string[] = [];

async function createUser(
  options: { withPassword?: boolean; status?: 'active' | 'inactive' } = {},
) {
  const { withPassword = true, status = 'active' } = options;
  const email = `change-${randomUUID()}@authtest.local`;
  const hash = withPassword ? await hashPassword(CURRENT) : null;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash)
     VALUES ($1, 'member', $2, $3) RETURNING id`,
    [email, status, hash],
  );
  const id = rows[0]!.id;
  created.push(id);
  return { id, email };
}

async function storedHash(userId: string): Promise<string | null> {
  const { rows } = await owner.query<{ password_hash: string | null }>(
    'SELECT password_hash FROM app_users WHERE id = $1',
    [userId],
  );
  return rows[0]!.password_hash;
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
  await deleteAuthEvents(owner, `email_attempted LIKE '%@authtest.local'`);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('changeOwnPassword', () => {
  it('changes the password when the current one is given', async () => {
    const { id } = await createUser();
    const before = await storedHash(id);

    await expect(changeOwnPassword(id, CURRENT, REPLACEMENT)).resolves.toBe('changed');
    expect(await storedHash(id)).not.toBe(before);
  });

  it('refuses a wrong current password and leaves the stored hash alone', async () => {
    const { id } = await createUser();
    const before = await storedHash(id);

    await expect(changeOwnPassword(id, 'not-the-current-password', REPLACEMENT)).resolves.toBe(
      'incorrect',
    );
    expect(await storedHash(id)).toBe(before);
  });

  it('counts a wrong current password toward the lockout, as sign-in does', async () => {
    // Otherwise a stolen session could guess the password here without limit,
    // and a right guess is the account taken over for good.
    const { id, email } = await createUser();
    for (let i = 0; i < 4; i++) {
      await expect(changeOwnPassword(id, `wrong-guess-${i}`, REPLACEMENT)).resolves.toBe(
        'incorrect',
      );
    }
    await expect(changeOwnPassword(id, 'wrong-guess-5', REPLACEMENT)).resolves.toBe('locked');

    // Locked means locked: the right password changes nothing now, here or at
    // sign-in, until the lockout passes.
    const before = await storedHash(id);
    await expect(changeOwnPassword(id, CURRENT, REPLACEMENT)).resolves.toBe('locked');
    expect(await storedHash(id)).toBe(before);
    expect((await login(email, CURRENT)).ok).toBe(false);

    const { rows } = await owner.query<{ event: string }>(
      `SELECT event FROM auth_events WHERE user_id = $1 ORDER BY occurred_at, id`,
      [id],
    );
    expect(rows.map((r) => r.event)).toContain('locked_out');
  });

  it('starts the count again once the current password is proved', async () => {
    const { id } = await createUser();
    for (let i = 0; i < 4; i++) await changeOwnPassword(id, `wrong-guess-${i}`, REPLACEMENT);
    await expect(changeOwnPassword(id, CURRENT, REPLACEMENT)).resolves.toBe('changed');
    for (let i = 0; i < 4; i++) {
      await expect(changeOwnPassword(id, `again-${i}`, CURRENT)).resolves.toBe('incorrect');
    }
  });

  it('refuses an account that has no password yet', async () => {
    // Such an account is awaiting a setup link; there is no current password to
    // prove, and allowing the change would let anyone with a session claim it.
    const { id } = await createUser({ withPassword: false });
    await expect(changeOwnPassword(id, CURRENT, REPLACEMENT)).resolves.toBe('incorrect');
    expect(await storedHash(id)).toBeNull();
  });

  it('refuses a suspended account', async () => {
    const { id } = await createUser({ status: 'inactive' });
    await expect(changeOwnPassword(id, CURRENT, REPLACEMENT)).resolves.toBe('incorrect');
  });

  it('ends every existing session, so the change is a real remediation', async () => {
    const { id } = await createUser();
    await owner.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at)
       VALUES ($1, $2, now() + interval '1 hour', now() + interval '7 days')`,
      [`hash-${randomUUID()}`, id],
    );

    await changeOwnPassword(id, CURRENT, REPLACEMENT);

    const { rows } = await owner.query<{ live: number }>(
      `SELECT count(*)::int AS live FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [id],
    );
    expect(rows[0]!.live).toBe(0);
  });

  it('leaves the old password unusable and the new one working', async () => {
    const { id, email } = await createUser();
    await changeOwnPassword(id, CURRENT, REPLACEMENT);

    const withOld = await login(email, CURRENT);
    expect(withOld.ok).toBe(false);

    const withNew = await login(email, REPLACEMENT);
    expect(withNew.ok).toBe(true);
  });
});
