import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import { login } from '@/lib/auth/service';
import { pendingTwoStepSecret } from '@/lib/auth/two-step';
import { stepAt, totpCode } from '@/lib/auth/totp';
import { CHALLENGE_COOKIE, hashSessionToken, SESSION_COOKIE } from '@/lib/auth/session';
import { closeDatabase } from '@/lib/db/client';
import { form, redirectOf, request, reset, signIn } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('next/headers', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));

const security = await import('@/app/account/security/actions');
const signInStep = await import('@/app/login/two-step/actions');

/**
 * Two-step sign-in, from both ends, against the real database: setting it up
 * and turning it off on the account's security page
 * (app/account/security/actions.ts), and answering it when signing in
 * (app/login/two-step/actions.ts). The authenticator is played by the same
 * TOTP code the app checks; the password is made for the run.
 */

const here = scene('Two Step Actions');
const PASSWORD = `${randomBytes(12).toString('base64url')}-Qz7`;
const META = { ipAddress: '100.64.0.9', userAgent: 'test' };

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

/** The secret waiting to be confirmed, as the set-up page shows it in its QR code. */
async function secretOf(user: Principal): Promise<string> {
  const secret = await pendingTwoStepSecret(user.id);
  if (!secret) throw new Error('no secret waiting');
  return secret;
}

/** A code the app would show `ahead` steps from now. */
const code = (secret: string, ahead = 0) => totpCode(secret, stepAt(new Date()) + ahead);

/** Signs in with the password, as the sign-in page does, and keeps the session cookie. */
async function passwordSession(user: Principal): Promise<string> {
  const result = await login(user.email, PASSWORD, META);
  if (!result.ok) throw new Error(`could not sign in: ${result.reason}`);
  request.cookies.set(SESSION_COOKIE, result.token);
  return result.token;
}

/** Sets two-step sign-in up through the security page's actions. */
async function enrol(user: Principal): Promise<string> {
  as(user);
  await passwordSession(user);
  await security.beginTwoStepAction();
  const secret = await secretOf(user);
  const result = await security.confirmTwoStepAction({}, form({ code: code(secret) }));
  if (!result.recoveryCodes) throw new Error(`confirming failed: ${result.error}`);
  return secret;
}

async function liveSessions(user: Principal): Promise<number> {
  const { rows } = await here.owner.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL',
    [user.id],
  );
  return rows[0]!.n;
}

async function enabled(user: Principal): Promise<boolean> {
  const { rows } = await here.owner.query<{ on: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM two_step_secrets
                     WHERE user_id = $1 AND confirmed_at IS NOT NULL AND ended_at IS NULL) AS on`,
    [user.id],
  );
  return rows[0]!.on;
}

beforeAll(async () => {
  here.later(() =>
    withoutTriggers(here.owner, 'auth_events', () =>
      here.owner.query(`DELETE FROM auth_events WHERE ip_address = $1`, [META.ipAddress]),
    ),
  );
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => reset());

describe('the security page', () => {
  it('sets two-step sign-in up and shows the recovery codes once', async () => {
    const user = await here.account('member', PASSWORD);
    as(user);
    await passwordSession(user);
    await security.beginTwoStepAction();
    expect(request.revalidated).toEqual(['/account/security']);
    expect(await enabled(user)).toBe(false);

    const result = await security.confirmTwoStepAction(
      {},
      form({ code: code(await secretOf(user)) }),
    );
    expect(result.recoveryCodes?.length).toBeGreaterThan(0);
    expect(await enabled(user)).toBe(true);
  });

  it('refuses a code the app is not showing, and asks for one at all', async () => {
    const user = await here.account('member', PASSWORD);
    as(user);
    await passwordSession(user);
    await security.beginTwoStepAction();
    expect((await security.confirmTwoStepAction({}, form({ code: '000000' }))).error).toMatch(
      /^That code is not right/,
    );
    expect(await security.confirmTwoStepAction({}, form({ code: ' ' }))).toEqual({
      error: 'Enter the six-digit code your app shows.',
    });
    expect(await enabled(user)).toBe(false);
  });

  it('sends someone signed out to sign in, and back here after', async () => {
    expect(await redirectOf(security.beginTwoStepAction())).toBe('/login?next=/account/security');
  });

  it('turns it off with a code, ending every session, this one too', async () => {
    const user = await here.account('admin', PASSWORD);
    const secret = await enrol(user);
    expect(await liveSessions(user)).toBeGreaterThan(0);

    expect(
      await redirectOf(security.turnOffTwoStepAction({}, form({ code: code(secret, 1) }))),
    ).toBe('/login?two-step-off=1');
    expect(await enabled(user)).toBe(false);
    expect(await liveSessions(user)).toBe(0);
    expect(request.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('keeps it on for a wrong code', async () => {
    const user = await here.account('member', PASSWORD);
    await enrol(user);
    expect(await security.turnOffTwoStepAction({}, form({ code: '123456' }))).toEqual({
      error: 'That code is not right.',
    });
    expect(await security.turnOffTwoStepAction({}, form({ code: '' }))).toEqual({
      error: 'Enter a code from your app, or a recovery code.',
    });
    expect(await enabled(user)).toBe(true);
  });
});

describe('signing in with the second step', () => {
  /** The password step, as the sign-in page answers it: a challenge cookie, no session. */
  async function challenge(user: Principal): Promise<void> {
    const result = await login(user.email, PASSWORD, META);
    if (result.ok || result.reason !== 'second_step') throw new Error('expected a second step');
    request.cookies = new Map([[CHALLENGE_COOKIE, result.challenge]]);
  }

  it('finishes the sign-in the challenge began, and opens a session for it', async () => {
    const user = await here.account('member', PASSWORD);
    const secret = await enrol(user);
    reset();
    await challenge(user);

    const target = await redirectOf(
      signInStep.twoStepAction({}, form({ code: code(secret, 1), next: '/expenses' })),
    );
    expect(target).toMatch(/expenses/);
    expect(request.cookies.has(CHALLENGE_COOKIE)).toBe(false);
    const token = request.cookies.get(SESSION_COOKIE)!;
    const { rows } = await here.owner.query<{ user_id: string }>(
      'SELECT user_id::text FROM sessions WHERE token_hash = $1',
      [hashSessionToken(token)],
    );
    expect(rows).toEqual([{ user_id: user.id }]);
  });

  it('counts down the tries left for a wrong code, and opens nothing', async () => {
    const user = await here.account('member', PASSWORD);
    await enrol(user);
    reset();
    await challenge(user);
    const result = await signInStep.twoStepAction({}, form({ code: '000000' }));
    expect(result.error).toMatch(/^That code is not right\. \d+ tr(y|ies) left/);
    expect(request.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('sends back to sign in when there is no challenge to answer', async () => {
    expect(await redirectOf(signInStep.twoStepAction({}, form({ code: '123456' })))).toBe(
      '/login?again=1',
    );
  });

  it('asks for a code, and turns away one too long to be one', async () => {
    expect(await signInStep.twoStepAction({}, form({ code: '  ' }))).toEqual({
      error: 'Enter the code from your authenticator app.',
    });
    expect(await signInStep.twoStepAction({}, form({ code: '9'.repeat(33) }))).toEqual({
      error: 'That code is not right.',
    });
  });
});
