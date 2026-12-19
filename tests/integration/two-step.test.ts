import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomInt, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { answerChallenge, login, resolveSession } from '@/lib/auth/service';
import { beginTwoStep, confirmTwoStep, turnOffTwoStep, twoStepState } from '@/lib/auth/two-step';
import { stepAt, totpCode } from '@/lib/auth/totp';
import { hashPassword } from '@/lib/auth/password';
import { hashSessionToken } from '@/lib/auth/session';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Two-step sign-in (migration 0020), against the real database, as the
 * least-privilege application role. The password alone must open nothing for
 * an account with an authenticator, and the database must refuse a session
 * that skipped the code whatever the application does.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';

let owner: Pool;
let app: Pool;
const createdUsers: string[] = [];
const usedAddresses: string[] = [];

function address(): string {
  const ip = `198.19.${randomInt(0, 255)}.${randomInt(1, 255)}`;
  usedAddresses.push(ip);
  return ip;
}
const at = (ipAddress: string) => ({ ipAddress, userAgent: 'vitest' });

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
});

afterEach(async () => {
  await deleteAuthEvents(owner, 'ip_address = ANY($1::text[])', [usedAddresses]);
  usedAddresses.length = 0;
  if (createdUsers.length > 0) {
    const ids = [createdUsers];
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', ids);
    await owner.query(
      'ALTER TABLE sign_in_challenges DISABLE TRIGGER sign_in_challenges_no_delete',
    );
    await owner.query('ALTER TABLE recovery_codes DISABLE TRIGGER recovery_codes_no_delete');
    await owner.query('ALTER TABLE two_step_secrets DISABLE TRIGGER two_step_secrets_no_delete');
    try {
      await owner.query('DELETE FROM sign_in_challenges WHERE user_id = ANY($1::uuid[])', ids);
      await owner.query('DELETE FROM recovery_codes WHERE user_id = ANY($1::uuid[])', ids);
      await owner.query('DELETE FROM two_step_secrets WHERE user_id = ANY($1::uuid[])', ids);
    } finally {
      await owner.query(
        'ALTER TABLE sign_in_challenges ENABLE TRIGGER sign_in_challenges_no_delete',
      );
      await owner.query('ALTER TABLE recovery_codes ENABLE TRIGGER recovery_codes_no_delete');
      await owner.query('ALTER TABLE two_step_secrets ENABLE TRIGGER two_step_secrets_no_delete');
    }
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', ids);
    // An owner made here may be the test database's only one, which the
    // last-owner rule refuses to remove; that rule is for real installs.
    await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
    try {
      await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', ids);
    } finally {
      await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    }
    createdUsers.length = 0;
  }
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await app.end();
  await owner.end();
  await closeDatabase();
});

async function createUser(role: 'member' | 'admin' | 'owner' = 'member') {
  const email = `user-${randomUUID()}@twostep.authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
     VALUES ($1, $2, 'active', $3, now()) RETURNING id`,
    [email, role, await hashPassword(PASSWORD)],
  );
  createdUsers.push(rows[0]!.id);
  return { id: rows[0]!.id, email };
}

/** Signs in with the password alone, before two-step sign-in is on. */
async function passwordSession(email: string, ip = address()): Promise<string> {
  const result = await login(email, PASSWORD, at(ip));
  if (!result.ok) throw new Error(`could not sign in: ${result.reason}`);
  return result.token;
}

/** Turns two-step sign-in on, as the security page does, and answers the secret. */
async function enrol(user: { id: string; email: string }) {
  const token = await passwordSession(user.email);
  const secret = await beginTwoStep(user.id);
  const codes = await confirmTwoStep(user.id, totpCode(secret, stepAt(new Date())), token);
  if (!codes) throw new Error('confirming failed');
  return { secret, codes, token };
}

/** A code the authenticator would show next, which the account has not used yet. */
function nextCode(secret: string): string {
  return totpCode(secret, stepAt(new Date()) + 1);
}

async function challenge(email: string, ip: string): Promise<string> {
  const result = await login(email, PASSWORD, at(ip));
  if (result.ok || result.reason !== 'second_step') {
    throw new Error(`expected a second step, got ${result.ok ? 'a session' : result.reason}`);
  }
  return result.challenge;
}

describe('signing in with two steps', () => {
  it('opens no session on the password alone', async () => {
    const user = await createUser();
    const { token: before } = await enrol(user);
    const result = await login(user.email, PASSWORD, at(address()));
    expect(result).toMatchObject({ ok: false, reason: 'second_step' });
    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id],
    );
    // Only the session that set it up, which proved the code doing so.
    expect(rows[0]!.n).toBe(1);
    expect(await resolveSession(before)).not.toBeNull();
  });

  it('opens a session, marked as proved, for the right code', async () => {
    const user = await createUser();
    const { secret } = await enrol(user);
    const ip = address();
    const result = await answerChallenge(await challenge(user.email, ip), nextCode(secret), at(ip));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { rows } = await owner.query<{ second_step_at: Date | null }>(
      'SELECT second_step_at FROM sessions WHERE token_hash = $1',
      [hashSessionToken(result.token)],
    );
    expect(rows[0]!.second_step_at).toBeInstanceOf(Date);
    expect(await resolveSession(result.token)).toMatchObject({ id: user.id });
  });

  it('never takes the same code twice', async () => {
    const user = await createUser();
    const { secret } = await enrol(user);
    const ip = address();
    const code = nextCode(secret);
    expect((await answerChallenge(await challenge(user.email, ip), code, at(ip))).ok).toBe(true);
    expect(await answerChallenge(await challenge(user.email, ip), code, at(ip))).toMatchObject({
      ok: false,
      reason: 'wrong_code',
    });
  });

  it('counts wrong codes toward the sign-in limit, so a password holder cannot work through them', async () => {
    const user = await createUser();
    await enrol(user);
    const ip = address();
    const token = await challenge(user.email, ip);
    for (let i = 0; i < 4; i += 1) {
      expect(await answerChallenge(token, '000000', at(ip))).toMatchObject({
        reason: 'wrong_code',
      });
    }
    expect(await answerChallenge(token, '000000', at(ip))).toMatchObject({ reason: 'locked' });
    // And signing in again from there does not start a fresh five.
    expect(await login(user.email, PASSWORD, at(ip))).toMatchObject({ reason: 'locked' });
  });

  it('ends a challenge after five wrong codes', async () => {
    const user = await createUser();
    const { secret } = await enrol(user);
    // Each wrong code from a different address, so only the challenge's own
    // count is reached.
    const token = await challenge(user.email, address());
    for (let i = 0; i < 4; i += 1) await answerChallenge(token, '000000', at(address()));
    expect(await answerChallenge(token, '000000', at(address()))).toMatchObject({
      reason: 'challenge_ended',
    });
    expect(await answerChallenge(token, nextCode(secret), at(address()))).toMatchObject({
      reason: 'challenge_ended',
    });
  });

  it('takes a recovery code once', async () => {
    const user = await createUser();
    const { codes } = await enrol(user);
    const ip = address();
    expect((await answerChallenge(await challenge(user.email, ip), codes[0]!, at(ip))).ok).toBe(
      true,
    );
    expect(
      await answerChallenge(await challenge(user.email, ip), codes[0]!.toUpperCase(), at(ip)),
    ).toMatchObject({ reason: 'wrong_code' });
    expect((await twoStepState(user.id)).recoveryCodesLeft).toBe(9);
  });

  it('refuses a challenge that has expired, or that does not exist', async () => {
    const user = await createUser();
    const { secret } = await enrol(user);
    const ip = address();
    const token = await challenge(user.email, ip);
    await owner.query(
      `ALTER TABLE sign_in_challenges DISABLE TRIGGER sign_in_challenges_rules;
       UPDATE sign_in_challenges SET expires_at = now() - interval '1 second' WHERE user_id = '${user.id}';
       ALTER TABLE sign_in_challenges ENABLE TRIGGER sign_in_challenges_rules;`,
    );
    expect(await answerChallenge(token, nextCode(secret), at(ip))).toMatchObject({
      reason: 'challenge_ended',
    });
    expect(await answerChallenge('no-such-token', nextCode(secret), at(ip))).toMatchObject({
      reason: 'challenge_ended',
    });
  });

  it('skips the code only for the account whose session already proved it, to change shop', async () => {
    const user = await createUser();
    const other = await createUser();
    await enrol(user);
    const result = await login(user.email, PASSWORD, at(address()), null, {
      secondStepProvedFor: user.id,
    });
    expect(result.ok).toBe(true);
    expect(
      await login(user.email, PASSWORD, at(address()), null, { secondStepProvedFor: other.id }),
    ).toMatchObject({ reason: 'second_step' });
  });
});

describe('setting it up and turning it off', () => {
  it('ends every other session, which never proved a code', async () => {
    const user = await createUser();
    const elsewhere = await passwordSession(user.email);
    await enrol(user);
    expect(await resolveSession(elsewhere)).toBeNull();
  });

  it('refuses a wrong first code, and leaves the account as it was', async () => {
    const user = await createUser();
    const token = await passwordSession(user.email);
    await beginTwoStep(user.id);
    expect(await confirmTwoStep(user.id, '000000', token)).toBeNull();
    expect((await twoStepState(user.id)).enabled).toBe(false);
    expect((await login(user.email, PASSWORD, at(address()))).ok).toBe(true);
  });

  it('is turned off only with a code, and then signs everyone out', async () => {
    const user = await createUser();
    const { secret, token } = await enrol(user);
    expect(await turnOffTwoStep(user.id, '000000', at(address()))).toBe('wrong');
    expect(await turnOffTwoStep(user.id, nextCode(secret), at(address()))).toBe('off');
    expect(await resolveSession(token)).toBeNull();
    expect((await login(user.email, PASSWORD, at(address()))).ok).toBe(true);
  });

  it('counts wrong codes when turning it off, and locks like a wrong sign-in', async () => {
    // A session left open used to be as many guesses as anyone cared to make.
    const user = await createUser();
    const { secret, token } = await enrol(user);
    const ip = address();
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 12 && outcomes.at(-1) !== 'locked'; attempt++) {
      outcomes.push(await turnOffTwoStep(user.id, '000000', at(ip)));
    }
    expect(outcomes.at(-1)).toBe('locked');
    // The right code is refused too while the lock stands, and nothing ended.
    expect(await turnOffTwoStep(user.id, nextCode(secret), at(ip))).toBe('locked');
    expect(await resolveSession(token)).not.toBeNull();
    expect(await twoStepState(user.id)).toMatchObject({ enabled: true });
  });

  it('asks an owner without it to set it up, and not a member', async () => {
    const theOwner = await createUser('owner');
    const member = await createUser('member');
    expect(await resolveSession(await passwordSession(theOwner.email))).toMatchObject({
      mustSetUpTwoStep: true,
    });
    expect(await resolveSession(await passwordSession(member.email))).toMatchObject({
      mustSetUpTwoStep: false,
    });
    await enrol(theOwner);
    const ip = address();
    const result = await login(theOwner.email, PASSWORD, at(ip));
    expect(result).toMatchObject({ reason: 'second_step' });
  });

  it('is reset by `npm run user -- reset-two-step`', async () => {
    const user = await createUser();
    const { token } = await enrol(user);
    const run = spawnSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        'scripts/manage-user.ts',
        'reset-two-step',
        user.email,
      ],
      { env: { ...process.env, MIGRATION_DATABASE_URL: OWNER_URL }, encoding: 'utf8' },
    );
    expect(run.status).toBe(0);
    expect(await resolveSession(token)).toBeNull();
    expect((await login(user.email, PASSWORD, at(address()))).ok).toBe(true);
  });
});

describe('what the database holds', () => {
  async function errorCode(query: Promise<unknown>): Promise<string | undefined> {
    try {
      await query;
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  }

  it('refuses a session that skipped the second step (SC053)', async () => {
    const user = await createUser();
    await enrol(user);
    expect(
      await errorCode(
        app.query(
          `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at)
           VALUES ($1, $2, now() + interval '1 hour', now() + interval '1 day')`,
          [randomUUID(), user.id],
        ),
      ),
    ).toBe('SC053');
  });

  it('never changes a secret, a confirmation or a used code back (SC054)', async () => {
    const user = await createUser();
    const { codes } = await enrol(user);
    const ip = address();
    await answerChallenge(await challenge(user.email, ip), codes[1]!, at(ip));
    expect(
      await errorCode(
        app.query(`UPDATE two_step_secrets SET secret = $2 WHERE user_id = $1`, [
          user.id,
          'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        ]),
      ),
    ).toBe('SC054');
    expect(
      await errorCode(
        app.query(`UPDATE two_step_secrets SET confirmed_at = NULL WHERE user_id = $1`, [user.id]),
      ),
    ).toBe('SC054');
    expect(
      await errorCode(
        app.query(
          `UPDATE recovery_codes SET used_at = NULL WHERE user_id = $1 AND used_at IS NOT NULL`,
          [user.id],
        ),
      ),
    ).toBe('SC054');
  });

  it('gives the application no way to delete two-step records', async () => {
    for (const table of ['two_step_secrets', 'recovery_codes', 'sign_in_challenges']) {
      const { rows } = await app.query<{ can: boolean }>(
        `SELECT has_table_privilege('statcat_app', $1, 'DELETE') AS can`,
        [table],
      );
      expect(rows[0]!.can).toBe(false);
    }
  });

  it('keeps the secret out of the audit trail', async () => {
    const user = await createUser();
    const { secret } = await enrol(user);
    const { rows } = await owner.query<{ row: string }>(
      `SELECT coalesce(row_after, row_before)::text AS row FROM revenue_audit
        WHERE table_name = 'two_step_secrets' AND coalesce(row_after, row_before)->>'user_id' = $1`,
      [user.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.row).not.toContain(secret);
  });
});
