import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import type { Role } from './authorize';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  verifyTotp,
} from './totp';
import { createSessionToken, hashSessionToken } from './session';
import {
  countWrongSignedInCode,
  recordAuthEvent,
  revokeAllSessions,
  signedInCodeLocked,
  type RequestMeta,
} from './service';

/**
 * Two-step sign-in (migration 0020): an authenticator app's six-digit code, or
 * a one-time recovery code, after the password.
 *
 * What holds whatever this module does is in the database: a live session for
 * an account with an authenticator must have proved its second step (SC053),
 * and secrets, confirmations and used codes never change back (SC054).
 */

const ROLES: readonly Role[] = ['owner', 'admin', 'member'];

/**
 * Which roles must set up two-step sign-in before anything else opens.
 * TWO_STEP_REQUIRED_ROLES, a comma-separated list; owner and admin unless set.
 * An empty value requires it of nobody, and anyone may still turn it on.
 */
export function twoStepRequiredRoles(
  env: Record<string, string | undefined> = process.env,
): ReadonlySet<Role> {
  const raw = env.TWO_STEP_REQUIRED_ROLES;
  if (raw === undefined) return new Set<Role>(['owner', 'admin']);
  const roles = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  for (const role of roles) {
    if (!ROLES.includes(role as Role)) {
      throw new Error(`TWO_STEP_REQUIRED_ROLES names "${role}", which is not a role.`);
    }
  }
  return new Set(roles as Role[]);
}

export function twoStepRequiredFor(role: Role): boolean {
  return twoStepRequiredRoles().has(role);
}

/** How long a sign-in may wait for its second step. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Wrong codes one sign-in may try before the password is asked for again. */
export const CHALLENGE_MAX_FAILURES = 5;

export interface TwoStepState {
  /** An authenticator is set up and in use. */
  readonly enabled: boolean;
  /** Unused recovery codes, when enabled. */
  readonly recoveryCodesLeft: number;
}

export async function twoStepState(userId: string): Promise<TwoStepState> {
  const { rows } = await getPool().query<{ enabled: boolean; left: number }>(
    `SELECT has_two_step($1) AS enabled,
            (SELECT count(*)::int FROM recovery_codes c
               JOIN two_step_secrets s ON s.id = c.secret_id
              WHERE c.user_id = $1 AND c.used_at IS NULL
                AND s.ended_at IS NULL AND s.confirmed_at IS NOT NULL) AS left`,
    [userId],
  );
  return { enabled: rows[0]?.enabled ?? false, recoveryCodesLeft: rows[0]?.left ?? 0 };
}

/**
 * Starts setting up an authenticator: a new secret, not yet in use. Any
 * earlier set-up left unfinished is ended first. Refused while one is in use;
 * that one is turned off, with a code, before another is added.
 */
export async function beginTwoStep(userId: string): Promise<string> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const open = await client.query<{ id: number; confirmed: boolean }>(
      `SELECT id, confirmed_at IS NOT NULL AS confirmed FROM two_step_secrets
        WHERE user_id = $1 AND ended_at IS NULL FOR UPDATE`,
      [userId],
    );
    if (open.rows[0]?.confirmed) {
      throw new Error('Two-step sign-in is already on for this account.');
    }
    if (open.rows[0]) {
      await client.query(
        `UPDATE two_step_secrets SET ended_at = now(), ended_reason = 'set-up replaced'
          WHERE id = $1`,
        [open.rows[0].id],
      );
    }
    const secret = generateTotpSecret();
    await client.query(`INSERT INTO two_step_secrets (user_id, secret) VALUES ($1, $2)`, [
      userId,
      secret,
    ]);
    await client.query('COMMIT');
    return secret;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The secret of a set-up in progress, for showing again, or null. */
export async function pendingTwoStepSecret(userId: string): Promise<string | null> {
  const { rows } = await getPool().query<{ secret: string }>(
    `SELECT secret FROM two_step_secrets
      WHERE user_id = $1 AND ended_at IS NULL AND confirmed_at IS NULL`,
    [userId],
  );
  return rows[0]?.secret ?? null;
}

/**
 * Finishes setting up: the first code from the app proves it holds the
 * secret. Answers the recovery codes, shown once and stored only as hashes,
 * or null for a wrong code.
 *
 * Every other session of the account ends, since none of them proved a
 * second step, and the session that did this is marked as having proved it.
 */
export async function confirmTwoStep(
  userId: string,
  typed: string,
  sessionToken: string,
  meta: RequestMeta = {},
): Promise<string[] | null> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: number; secret: string }>(
      `SELECT id, secret FROM two_step_secrets
        WHERE user_id = $1 AND ended_at IS NULL AND confirmed_at IS NULL FOR UPDATE`,
      [userId],
    );
    const pending = rows[0];
    const step = pending ? verifyTotp(pending.secret, typed, new Date(), null) : null;
    if (!pending || step === null) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query(
      `UPDATE two_step_secrets SET confirmed_at = now(), last_used_step = $2 WHERE id = $1`,
      [pending.id, step],
    );
    const codes = generateRecoveryCodes();
    for (const code of codes) {
      await client.query(
        `INSERT INTO recovery_codes (user_id, secret_id, code_hash) VALUES ($1, $2, $3)`,
        [userId, pending.id, hashRecoveryCode(code)],
      );
    }
    const current = await client.query(
      `UPDATE sessions SET second_step_at = now()
        WHERE token_hash = $1 AND user_id = $2 AND revoked_at IS NULL AND second_step_at IS NULL`,
      [hashSessionToken(sessionToken), userId],
    );
    await client.query(
      `UPDATE sessions SET revoked_at = now(), revoked_reason = 'two-step sign-in turned on'
        WHERE user_id = $1 AND revoked_at IS NULL AND second_step_at IS NULL`,
      [userId],
    );
    await recordAuthEvent(client, 'two_step_enabled', {
      userId,
      detail: current.rowCount ? 'set up from a session' : 'set up',
      meta,
    });
    await client.query('COMMIT');
    return codes;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type SecondStepOutcome = 'code' | 'recovery_code' | 'wrong';

/**
 * Checks a typed second step against the account's authenticator, inside the
 * caller's transaction, and spends it: a code's step is recorded so it is never
 * accepted again, and a recovery code is marked used.
 */
export async function proveSecondStep(
  client: PoolClient,
  userId: string,
  typed: string,
): Promise<SecondStepOutcome> {
  const { rows } = await client.query<{
    id: number;
    secret: string;
    last_used_step: string | null;
  }>(
    `SELECT id, secret, last_used_step FROM two_step_secrets
      WHERE user_id = $1 AND ended_at IS NULL AND confirmed_at IS NOT NULL FOR UPDATE`,
    [userId],
  );
  const secret = rows[0];
  if (!secret) return 'wrong';

  if (looksLikeRecoveryCode(typed)) {
    const used = await client.query(
      `UPDATE recovery_codes SET used_at = now()
        WHERE code_hash = $1 AND user_id = $2 AND secret_id = $3 AND used_at IS NULL`,
      [hashRecoveryCode(typed), userId, secret.id],
    );
    return used.rowCount ? 'recovery_code' : 'wrong';
  }

  const last = secret.last_used_step === null ? null : Number(secret.last_used_step);
  const step = verifyTotp(secret.secret, typed, new Date(), last);
  if (step === null) return 'wrong';
  await client.query(`UPDATE two_step_secrets SET last_used_step = $2 WHERE id = $1`, [
    secret.id,
    step,
  ]);
  return 'code';
}

/**
 * Turns two-step sign-in off, proved with a current code or a recovery code,
 * so a session left open on someone else's screen cannot. Every session of the
 * account ends; signing in again takes the password alone, or, for a role that
 * must have it, sets up a new authenticator first.
 */
export async function turnOffTwoStep(
  userId: string,
  typed: string,
  meta: RequestMeta = {},
): Promise<'off' | 'wrong' | 'locked'> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // The same limits as signing in: a wrong code here used to count toward
    // nothing, so an open session could try every code there is.
    if (await signedInCodeLocked(client, userId, meta)) {
      await client.query('COMMIT');
      return 'locked';
    }
    const outcome = await proveSecondStep(client, userId, typed);
    if (outcome === 'wrong') {
      await recordAuthEvent(client, 'two_step_failure', {
        userId,
        detail: 'wrong code turning two-step sign-in off',
        meta,
      });
      const locked = await countWrongSignedInCode(client, userId, meta);
      await client.query('COMMIT');
      return locked ? 'locked' : 'wrong';
    }
    await endTwoStep(client, userId, 'turned off by the account holder');
    await revokeAllSessions(client, userId, 'two-step sign-in turned off');
    await recordAuthEvent(client, 'two_step_disabled', {
      userId,
      detail: `proved with a ${outcome === 'code' ? 'code' : 'recovery code'}`,
      meta,
    });
    await client.query('COMMIT');
    return 'off';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Ends whatever authenticator an account has, set up or in progress. */
export async function endTwoStep(
  client: PoolClient,
  userId: string,
  reason: string,
): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE two_step_secrets SET ended_at = now(), ended_reason = $2
      WHERE user_id = $1 AND ended_at IS NULL`,
    [userId, reason],
  );
  return rowCount ?? 0;
}

/**
 * Starts the wait for a second step, inside the sign-in's transaction, and
 * answers the token for its cookie. Only the hash is stored.
 */
export async function openChallenge(
  client: PoolClient,
  userId: string,
  shopId: number | null,
  meta: RequestMeta,
): Promise<string> {
  const token = createSessionToken();
  await client.query(
    `INSERT INTO sign_in_challenges (token_hash, user_id, shop_id, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      hashSessionToken(token),
      userId,
      shopId,
      new Date(Date.now() + CHALLENGE_TTL_MS),
      meta.ipAddress ?? null,
      meta.userAgent?.slice(0, 512) ?? null,
    ],
  );
  return token;
}

/** The account a live challenge is for, for the page that asks for the code. */
export async function challengeAccount(
  token: string | undefined,
): Promise<{ email: string } | null> {
  if (!token) return null;
  const { rows } = await getPool().query<{ email: string }>(
    `SELECT u.email FROM sign_in_challenges c JOIN app_users u ON u.id = c.user_id
      WHERE c.token_hash = $1 AND c.completed_at IS NULL AND c.ended_at IS NULL
        AND c.expires_at > now() AND u.status = 'active'`,
    [hashSessionToken(token)],
  );
  return rows[0] ?? null;
}
