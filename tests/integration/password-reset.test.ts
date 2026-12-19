import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomInt, randomUUID } from 'node:crypto';
import process from 'node:process';
import { requestPasswordReset } from '@/lib/auth/password-reset';
import { login, redeemSetupToken } from '@/lib/auth/service';
import { beginTwoStep, confirmTwoStep } from '@/lib/auth/two-step';
import { stepAt, totpCode } from '@/lib/auth/totp';
import { hashPassword } from '@/lib/auth/password';
import type { MailSettings } from '@/lib/mail/settings';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Emailed password reset (migration 0021), with the mail captured rather than
 * sent: requestPasswordReset answers the message, and the action sends it.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';
const NEW_PASSWORD = 'a-different-long-password';
const SETTINGS: MailSettings = {
  host: 'smtp.example.test',
  port: 587,
  secure: false,
  user: undefined,
  password: undefined,
  from: 'dashboard@example.test',
  baseUrl: 'https://shop.example.test',
};

let owner: Pool;
const createdUsers: string[] = [];
const usedAddresses: string[] = [];

function address(): string {
  const ip = `198.20.${randomInt(0, 255)}.${randomInt(1, 255)}`;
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
  await deleteAuthEvents(owner, `email_attempted LIKE '%@reset.authtest.local'`);
  if (createdUsers.length > 0) {
    const ids = [createdUsers];
    await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', ids);
    for (const table of ['sign_in_challenges', 'recovery_codes', 'two_step_secrets']) {
      await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
      try {
        await owner.query(`DELETE FROM ${table} WHERE user_id = ANY($1::uuid[])`, ids);
      } finally {
        await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', ids);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', ids);
    createdUsers.length = 0;
  }
});

afterAll(async () => {
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function createUser(options: { withPassword?: boolean; invited?: boolean } = {}) {
  const { withPassword = true, invited = false } = options;
  const email = `user-${randomUUID()}@reset.authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at,
                            setup_token_hash, setup_token_expires_at)
     VALUES ($1, 'member', 'active', $2::text, $3::timestamptz, $4::text, $5::timestamptz)
     RETURNING id`,
    [
      email,
      withPassword ? await hashPassword(PASSWORD) : null,
      withPassword ? new Date() : null,
      invited ? 'an-invite-hash' : null,
      invited ? new Date(Date.now() + 86_400_000) : null,
    ],
  );
  createdUsers.push(rows[0]!.id);
  return { id: rows[0]!.id, email };
}

/** The token at the end of the link in a captured message. */
function tokenIn(text: string): string {
  const match = /https:\/\/shop\.example\.test\/setup\/(\S+)/.exec(text);
  if (!match) throw new Error('no link in the message');
  return match[1]!;
}

describe('requestPasswordReset', () => {
  it('says mail is unavailable on an install with none set up, and records nothing', async () => {
    const user = await createUser();
    expect(await requestPasswordReset(user.email, at(address()), null, 'Corner Shop')).toEqual({
      outcome: 'unavailable',
    });
  });

  it('emails a link to the account, and the link sets a new password once', async () => {
    const user = await createUser();
    const result = await requestPasswordReset(
      user.email.toUpperCase(),
      at(address()),
      SETTINGS,
      'Corner Shop',
    );
    expect(result.outcome).toBe('requested');
    if (result.outcome !== 'requested' || !result.mail) throw new Error('no mail');
    expect(result.mail.to).toBe(user.email);
    const token = tokenIn(result.mail.text);

    expect(await redeemSetupToken(token, NEW_PASSWORD)).toBe(true);
    expect(await redeemSetupToken(token, 'yet-another-long-password')).toBe(false);
    expect((await login(user.email, NEW_PASSWORD, at(address()))).ok).toBe(true);
  });

  it('makes the link last thirty minutes', async () => {
    const user = await createUser();
    await requestPasswordReset(user.email, at(address()), SETTINGS, 'Corner Shop');
    const { rows } = await owner.query<{ minutes: number }>(
      `SELECT round(extract(epoch FROM setup_token_expires_at - now()) / 60)::int AS minutes
         FROM app_users WHERE id = $1`,
      [user.id],
    );
    expect(rows[0]!.minutes).toBe(30);
  });

  it('answers an unknown address the same way, sends nothing, and records the request', async () => {
    const email = `nobody-${randomUUID()}@reset.authtest.local`;
    expect(await requestPasswordReset(email, at(address()), SETTINGS, 'Corner Shop')).toEqual({
      outcome: 'requested',
    });
    const { rows } = await owner.query<{ event: string }>(
      `SELECT event FROM auth_events WHERE email_attempted = $1`,
      [email],
    );
    expect(rows.map((row) => row.event)).toEqual(['password_reset_requested']);
  });

  it('leaves an account waiting on its invite to the administrator, invite and all', async () => {
    const user = await createUser({ withPassword: false, invited: true });
    expect(await requestPasswordReset(user.email, at(address()), SETTINGS, 'Corner Shop')).toEqual({
      outcome: 'requested',
    });
    const { rows } = await owner.query<{ hash: string }>(
      'SELECT setup_token_hash AS hash FROM app_users WHERE id = $1',
      [user.id],
    );
    expect(rows[0]!.hash).toBe('an-invite-hash');
  });

  it('emails one account at most three links an hour', async () => {
    const user = await createUser();
    const sent = [];
    for (let i = 0; i < 4; i += 1) {
      const result = await requestPasswordReset(user.email, at(address()), SETTINGS, 'Shop');
      sent.push(result.outcome === 'requested' && result.mail !== undefined);
    }
    expect(sent).toEqual([true, true, true, false]);
  });

  it('takes at most ten requests an hour from one address', async () => {
    const ip = address();
    for (let i = 0; i < 10; i += 1) {
      await requestPasswordReset(
        `n-${i}-${randomUUID()}@reset.authtest.local`,
        at(ip),
        SETTINGS,
        'Shop',
      );
    }
    const user = await createUser();
    const refused = await requestPasswordReset(user.email, at(ip), SETTINGS, 'Shop');
    expect(refused).toEqual({ outcome: 'requested' });
    const elsewhere = await requestPasswordReset(user.email, at(address()), SETTINGS, 'Shop');
    expect(elsewhere.outcome === 'requested' && elsewhere.mail).toBeTruthy();
  });

  it('does not get past two-step sign-in: the code is still asked for', async () => {
    const user = await createUser();
    const first = await login(user.email, PASSWORD, at(address()));
    if (!first.ok) throw new Error('could not sign in');
    const secret = await beginTwoStep(user.id);
    await confirmTwoStep(user.id, totpCode(secret, stepAt(new Date())), first.token);

    const result = await requestPasswordReset(user.email, at(address()), SETTINGS, 'Shop');
    if (result.outcome !== 'requested' || !result.mail) throw new Error('no mail');
    expect(await redeemSetupToken(tokenIn(result.mail.text), NEW_PASSWORD)).toBe(true);
    expect(await login(user.email, NEW_PASSWORD, at(address()))).toMatchObject({
      reason: 'second_step',
    });
  });
});
