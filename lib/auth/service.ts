import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import type { Principal, Role, UserStatus } from './authorize';
import { fakeVerify, hashPassword, needsRehash, verifyPassword } from './password';
import {
  createSessionToken,
  hashSessionToken,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_TOUCH_INTERVAL_MS,
} from './session';
import {
  openChallenge,
  proveSecondStep,
  twoStepRequiredFor,
  CHALLENGE_MAX_FAILURES,
} from './two-step';
import {
  createSetupToken,
  hashSetupToken,
  isSetupTokenExpired,
  setupTokenExpiry,
} from './setup-token';

/**
 * Authentication against the local database.
 *
 * No external service is involved, so an internet outage cannot prevent anyone
 * signing in. The only remaining external dependency is Tailscale, which
 * controls whether the login page is reachable at all.
 */

/**
 * Sign-in limits live in the database (migration 0019): five wrong passwords
 * for one account from one address, or twenty from one address across every
 * account, within fifteen minutes. Both are read from auth_events, so the
 * details written below for a wrong password ('wrong password…') and an unknown
 * address ('no such user') are what the limits count. Change them only with
 * sign_in_counted.
 */
const WRONG_PASSWORD = 'wrong password';
const NO_SUCH_USER = 'no such user';
/** A wrong second-step code, counted like a wrong password (migration 0020). */
const WRONG_CODE = 'wrong code';

export type AuthEvent =
  | 'login_success'
  | 'login_failure'
  | 'logout'
  | 'locked_out'
  | 'password_set'
  | 'password_reset_issued'
  | 'session_revoked'
  | 'setup_code_issued'
  | 'setup_code_failure'
  | 'setup_locked'
  | 'setup_completed'
  | 'throttled'
  | 'lock_cleared'
  | 'two_step_enabled'
  | 'two_step_disabled'
  | 'two_step_failure'
  | 'recovery_code_used'
  | 'password_reset_requested';

export interface RequestMeta {
  readonly ipAddress?: string | undefined;
  readonly userAgent?: string | undefined;
}

export type LoginResult =
  | { readonly ok: true; readonly principal: Principal; readonly token: string }
  | {
      readonly ok: false;
      readonly reason:
        'invalid_credentials' | 'locked' | 'inactive' | 'setup_required' | 'shop_not_assigned';
      readonly retryAfter?: Date;
    }
  // The password was right and the account signs in with two steps: no
  // session yet, only a challenge whose token goes in a short-lived cookie.
  | {
      readonly ok: false;
      readonly reason: 'second_step';
      readonly challenge: string;
      readonly retryAfter?: never;
    };

export interface LoginOptions {
  /**
   * The account the caller's own session already proved a second step for.
   * Changing shop signs in again with the password; it does not ask for the
   * code again for the same account.
   */
  readonly secondStepProvedFor?: string;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  role: Role;
  status: UserStatus;
  password_hash: string | null;
  must_change_password: boolean;
  failed_login_count: number;
  locked_until: Date | null;
}

function toPrincipal(row: Omit<UserRow, 'password_hash'>): Principal {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    mustChangePassword: row.must_change_password,
  };
}

export async function recordAuthEvent(
  client: Pick<PoolClient, 'query'>,
  event: AuthEvent,
  options: {
    userId?: string | null;
    emailAttempted?: string | null;
    detail?: string | null;
    meta?: RequestMeta;
  } = {},
): Promise<void> {
  await client.query(
    `INSERT INTO auth_events (user_id, email_attempted, event, detail, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    // Every text field bounded. auth_events is append-only and the application
    // can never delete from it, so an unbounded value is permanent disk; the
    // database refuses anything longer (migration 0022), and trimming here
    // means an odd caller is recorded rather than failing the whole action.
    [
      options.userId ?? null,
      options.emailAttempted?.slice(0, 320) ?? null,
      event,
      options.detail?.slice(0, 1000) ?? null,
      options.meta?.ipAddress?.slice(0, 100) ?? null,
      options.meta?.userAgent?.slice(0, 512) ?? null,
    ],
  );
}

/**
 * Verifies credentials and, on success, opens a session.
 *
 * A missing account still performs a comparable amount of hashing work, so the
 * response time does not reveal which addresses exist. Lockout state is
 * reported explicitly: with four known staff accounts on a private tailnet,
 * telling someone why they cannot get in is worth more than concealing that the
 * account exists.
 */
export async function login(
  email: string,
  password: string,
  meta: RequestMeta = {},
  shopId: number | null = null,
  options: LoginOptions = {},
): Promise<LoginResult> {
  // Read first, on a connection held only for the read.
  //
  // The password hash is deliberately verified between the read and the write,
  // with no connection and no row lock held. Hashing is ~100ms and 64MB by
  // design, and the pool holds ten connections: doing it inside the
  // transaction meant ten concurrent login attempts — needing no account, since
  // an unknown address burns the same effort on purpose — could hold every
  // connection and take the whole dashboard down.
  const snapshot = await readUserForLogin(email);

  // Refused before any hashing while a limit stands, so a locked-out guesser
  // costs a query, not a scrypt. Decided again under the lock below, which is
  // the answer that counts.
  const early = await currentLock(getPool(), snapshot?.id ?? null, meta.ipAddress ?? null);
  if (early) {
    await recordAuthEvent(getPool(), 'throttled', {
      userId: snapshot?.id ?? null,
      emailAttempted: email,
      detail: early.scope,
      meta,
    });
    return { ok: false, reason: 'locked', retryAfter: early.until };
  }

  const storedHash = snapshot?.password_hash ?? null;
  const passwordOk = storedHash
    ? await verifyPassword(password, storedHash)
    : (await fakeVerify(password), false);

  // Raising the work factor is itself a hash, so it happens out here too.
  const upgradedHash =
    passwordOk && storedHash && needsRehash(storedHash) ? await hashPassword(password) : null;

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    // One attempt per address at a time from here, so a burst of concurrent
    // guesses cannot all pass the limit check together: each sees the
    // failures recorded by the ones before it.
    await lockAddress(client, meta.ipAddress ?? null);

    // Re-read under the lock. The state that decides the outcome — the stored
    // hash, the limits — is whatever it is now, not whatever it was before
    // hashing.
    const { rows } = await client.query<UserRow>(
      `SELECT id, email, display_name, role, status, password_hash,
              must_change_password, failed_login_count, locked_until
       FROM app_users WHERE lower(email) = lower($1) FOR UPDATE`,
      [email],
    );
    const user = rows[0];

    const lock = await currentLock(client, user?.id ?? null, meta.ipAddress ?? null);
    if (lock) {
      await recordAuthEvent(client, 'throttled', {
        userId: user?.id ?? null,
        emailAttempted: email,
        detail: lock.scope,
        meta,
      });
      await client.query('COMMIT');
      return { ok: false, reason: 'locked', retryAfter: lock.until };
    }

    if (!user) {
      await recordAuthEvent(client, 'login_failure', {
        emailAttempted: email,
        detail: NO_SUCH_USER,
        meta,
      });
      await client.query('COMMIT');
      return { ok: false, reason: 'invalid_credentials' };
    }

    if (!user.password_hash) {
      await recordAuthEvent(client, 'login_failure', {
        userId: user.id,
        emailAttempted: email,
        detail: 'password not set',
        meta,
      });
      await client.query('COMMIT');
      return { ok: false, reason: 'setup_required' };
    }

    // The hash that was verified must still be the stored one. Without this a
    // password changed while we were hashing would let the old one in.
    const verifiedCurrentPassword = passwordOk && storedHash === user.password_hash;

    if (!verifiedCurrentPassword) {
      const lockedUntil = await recordWrongPassword(client, user.id, email, WRONG_PASSWORD, meta);
      await client.query('COMMIT');
      return lockedUntil
        ? { ok: false, reason: 'locked', retryAfter: lockedUntil }
        : { ok: false, reason: 'invalid_credentials' };
    }

    // The password was right; an inactive account is still refused entry.
    if (user.status !== 'active') {
      await recordAuthEvent(client, 'login_failure', {
        userId: user.id,
        emailAttempted: email,
        detail: 'account inactive',
        meta,
      });
      await client.query('COMMIT');
      return { ok: false, reason: 'inactive' };
    }

    // The password was right, but this account does not work at the shop
    // chosen (migration 0018). Asked only now, so the answer says nothing to
    // someone who does not know the password, and not counted as a failed
    // attempt: the person is who they say they are.
    if (shopId !== null) {
      const access = await client.query<{ ok: boolean }>('SELECT user_may_work_in($1, $2) AS ok', [
        user.id,
        shopId,
      ]);
      if (!access.rows[0]?.ok) {
        await recordAuthEvent(client, 'login_failure', {
          userId: user.id,
          emailAttempted: email,
          detail: `does not work at shop ${shopId}`,
          meta,
        });
        await client.query('COMMIT');
        return { ok: false, reason: 'shop_not_assigned' };
      }
    }

    if (upgradedHash) {
      await client.query(`UPDATE app_users SET password_hash = $2 WHERE id = $1`, [
        user.id,
        upgradedHash,
      ]);
    }

    // Two-step sign-in (migration 0020): the password alone opens no session.
    const twoStep = await client.query<{ on: boolean }>('SELECT has_two_step($1) AS on', [user.id]);
    const secondStepProved = options.secondStepProvedFor === user.id;
    if (twoStep.rows[0]?.on && !secondStepProved) {
      const challenge = await openChallenge(client, user.id, shopId, meta);
      await client.query('COMMIT');
      return { ok: false, reason: 'second_step', challenge };
    }

    await client.query(
      `UPDATE app_users SET failed_login_count = 0, locked_until = NULL, last_login_at = now()
       WHERE id = $1`,
      [user.id],
    );

    // The shop chosen on the sign-in form, so the session is in it from its
    // first request (see lib/shops/shops.ts).
    const token = await openSession(client, user.id, meta, shopId, secondStepProved);

    await recordAuthEvent(client, 'login_success', {
      userId: user.id,
      emailAttempted: email,
      meta,
    });
    await client.query('COMMIT');

    return { ok: true, principal: toPrincipal(user), token };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Opens a session for an account inside the caller's transaction, and answers
 * the token for its cookie. Only the token's hash is stored. Sign-in uses it,
 * and so does first-run setup, which signs the new owner straight in.
 */
export async function openSession(
  client: PoolClient,
  userId: string,
  meta: RequestMeta,
  shopId: number | null,
  secondStepProved = false,
): Promise<string> {
  const token = createSessionToken();
  const now = Date.now();
  await client.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at, user_agent, ip_address, shop_id, second_step_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8::boolean THEN now() END)`,
    [
      hashSessionToken(token),
      userId,
      new Date(now + SESSION_IDLE_MS),
      new Date(now + SESSION_ABSOLUTE_MS),
      meta.userAgent ?? null,
      meta.ipAddress ?? null,
      shopId,
      secondStepProved,
    ],
  );
  return token;
}

type Queryable = Pick<PoolClient, 'query'>;

/** A sign-in limit that stands, and which one, for the audit trail. */
interface SignInLock {
  readonly until: Date;
  readonly scope: string;
}

/**
 * The limit that refuses an attempt now, if any: the address's own, or the
 * account's at this address (migration 0019). Null when neither stands.
 */
async function currentLock(
  client: Queryable,
  userId: string | null,
  ipAddress: string | null,
): Promise<SignInLock | null> {
  const { rows } = await client.query<{ address: Date | null; account: Date | null }>(
    `SELECT address_locked_until($2) AS address,
            CASE WHEN $1::uuid IS NULL THEN NULL ELSE account_locked_until($1::uuid, $2) END AS account`,
    [userId, ipAddress],
  );
  const { address, account } = rows[0] ?? { address: null, account: null };
  if (address && (!account || address >= account)) {
    return { until: address, scope: 'too many failed attempts from this address' };
  }
  if (account) return { until: account, scope: 'account locked at this address' };
  return null;
}

/** Serialises attempts from one address for the rest of the transaction. */
async function lockAddress(client: Queryable, ipAddress: string | null): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `statcat:sign-in:${ipAddress ?? ''}`,
  ]);
}

/**
 * Records a wrong password where the limits count it, and answers until when
 * it has now locked the account or the address, if it has. The attempt that
 * reaches a limit is followed by a 'locked_out' row, so the trail says when.
 */
async function recordWrongPassword(
  client: Queryable,
  userId: string,
  email: string | null,
  detail: string,
  meta: RequestMeta,
): Promise<Date | null> {
  await recordAuthEvent(client, 'login_failure', { userId, emailAttempted: email, detail, meta });
  const lock = await currentLock(client, userId, meta.ipAddress ?? null);
  if (!lock) return null;
  await recordAuthEvent(client, 'locked_out', {
    userId,
    emailAttempted: email,
    detail: `${lock.scope}, until ${lock.until.toISOString()}`,
    meta,
  });
  return lock.until;
}

/**
 * The sign-in limits for a code typed by someone already signed in, as when
 * turning two-step sign-in off. Without them a session left open was an
 * unlimited number of guesses at the code that removes the second step.
 *
 * Call inside a transaction, before the code is checked: answers whether the
 * account or the address is locked now, and holds the address so two guesses
 * cannot both pass against the same count.
 */
export async function signedInCodeLocked(
  client: Queryable,
  userId: string,
  meta: RequestMeta,
): Promise<boolean> {
  await lockAddress(client, meta.ipAddress ?? null);
  return (await currentLock(client, userId, meta.ipAddress ?? null)) !== null;
}

/** Counts a wrong code from someone signed in, and answers whether it locked them. */
export async function countWrongSignedInCode(
  client: Queryable,
  userId: string,
  meta: RequestMeta,
): Promise<boolean> {
  // The detail is the one sign_in_counted counts; what the code was for is
  // on the two_step_failure row recorded beside it.
  return (await recordWrongPassword(client, userId, null, WRONG_CODE, meta)) !== null;
}

/** Reads the account for a login attempt, holding a connection only to read. */
async function readUserForLogin(email: string): Promise<UserRow | undefined> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT id, email, display_name, role, status, password_hash,
            must_change_password, failed_login_count, locked_until
     FROM app_users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0];
}

/**
 * Resolves a session cookie to the current principal.
 *
 * Role and status are read fresh on every request, so a demotion or
 * deactivation applies immediately instead of waiting for a session to expire.
 */
export async function resolveSession(token: string | undefined): Promise<Principal | null> {
  if (!token) return null;

  const client = await getPool().connect();
  try {
    const { rows } = await client.query<
      Omit<UserRow, 'password_hash'> & {
        session_id: number;
        last_seen_at: Date;
        absolute_expires_at: Date;
        has_two_step: boolean;
      }
    >(
      // Deliberately no password_hash: resolving a session never needs it, and
      // loading it on every request widens the blast radius of any future log
      // or serialisation of this row.
      `SELECT u.id, u.email, u.display_name, u.role, u.status,
              u.must_change_password, u.failed_login_count, u.locked_until,
              s.id AS session_id, s.last_seen_at, s.absolute_expires_at,
              has_two_step(u.id) AS has_two_step
       FROM sessions s
       JOIN app_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > now()
         AND s.absolute_expires_at > now()
         -- A session that never proved a second step is no session for an
         -- account that has one (migration 0020).
         AND (s.second_step_at IS NOT NULL OR NOT has_two_step(u.id))`,
      [hashSessionToken(token)],
    );

    const row = rows[0];
    if (!row) return null;

    if (row.status !== 'active') {
      // Deactivation should end existing sessions, not merely block new ones.
      await client.query(
        `UPDATE sessions SET revoked_at = now(), revoked_reason = 'account inactive' WHERE id = $1`,
        [row.session_id],
      );
      return null;
    }

    // Extend the sliding window, but never past the absolute ceiling, and only
    // occasionally so a busy session does not rewrite its row on every request.
    if (Date.now() - row.last_seen_at.getTime() > SESSION_TOUCH_INTERVAL_MS) {
      await client.query(
        `UPDATE sessions
         SET last_seen_at = now(),
             expires_at = LEAST($2::timestamptz, absolute_expires_at)
         WHERE id = $1`,
        [row.session_id, new Date(Date.now() + SESSION_IDLE_MS)],
      );
    }

    return {
      ...toPrincipal(row),
      mustSetUpTwoStep: !row.has_two_step && twoStepRequiredFor(row.role),
    };
  } finally {
    client.release();
  }
}

export type ChallengeResult =
  | LoginResult
  | { readonly ok: false; readonly reason: 'wrong_code'; readonly attemptsLeft: number }
  | { readonly ok: false; readonly reason: 'challenge_ended' };

/**
 * Answers a sign-in's second step: a code from the authenticator app, or a
 * recovery code. Right, and the challenge becomes a session; wrong, and it is
 * counted, both on the challenge (five end it, and the password is asked for
 * again) and toward the account's limit at this address, so a guesser who has
 * the password cannot work through codes by signing in over and over.
 */
export async function answerChallenge(
  token: string | undefined,
  typed: string,
  meta: RequestMeta = {},
): Promise<ChallengeResult> {
  if (!token) return { ok: false, reason: 'challenge_ended' };
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await lockAddress(client, meta.ipAddress ?? null);
    const { rows } = await client.query<{
      id: number;
      user_id: string;
      shop_id: string | null;
      failures: number;
    }>(
      `SELECT id, user_id, shop_id, failures FROM sign_in_challenges
        WHERE token_hash = $1 AND completed_at IS NULL AND ended_at IS NULL
          AND expires_at > now()
        FOR UPDATE`,
      [hashSessionToken(token)],
    );
    const challenge = rows[0];
    if (!challenge) {
      await client.query('COMMIT');
      return { ok: false, reason: 'challenge_ended' };
    }
    const users = await client.query<UserRow>(
      `SELECT id, email, display_name, role, status, password_hash,
              must_change_password, failed_login_count, locked_until
         FROM app_users WHERE id = $1 FOR UPDATE`,
      [challenge.user_id],
    );
    const user = users.rows[0]!;
    if (user.status !== 'active') {
      await client.query(`UPDATE sign_in_challenges SET ended_at = now() WHERE id = $1`, [
        challenge.id,
      ]);
      await client.query('COMMIT');
      return { ok: false, reason: 'inactive' };
    }

    const lock = await currentLock(client, user.id, meta.ipAddress ?? null);
    if (lock) {
      await recordAuthEvent(client, 'throttled', {
        userId: user.id,
        emailAttempted: user.email,
        detail: `second step: ${lock.scope}`,
        meta,
      });
      await client.query('COMMIT');
      return { ok: false, reason: 'locked', retryAfter: lock.until };
    }

    const outcome = await proveSecondStep(client, user.id, typed);
    if (outcome === 'wrong') {
      const failures = challenge.failures + 1;
      await client.query(
        `UPDATE sign_in_challenges SET failures = $2::int,
                ended_at = CASE WHEN $2::int >= $3::int THEN now() END
          WHERE id = $1`,
        [challenge.id, failures, CHALLENGE_MAX_FAILURES],
      );
      const lockedUntil = await recordWrongPassword(client, user.id, user.email, WRONG_CODE, meta);
      await client.query('COMMIT');
      if (lockedUntil) return { ok: false, reason: 'locked', retryAfter: lockedUntil };
      if (failures >= CHALLENGE_MAX_FAILURES) return { ok: false, reason: 'challenge_ended' };
      return { ok: false, reason: 'wrong_code', attemptsLeft: CHALLENGE_MAX_FAILURES - failures };
    }

    await client.query(`UPDATE sign_in_challenges SET completed_at = now() WHERE id = $1`, [
      challenge.id,
    ]);
    await client.query(
      `UPDATE app_users SET failed_login_count = 0, locked_until = NULL, last_login_at = now()
       WHERE id = $1`,
      [user.id],
    );
    const shopId = challenge.shop_id === null ? null : Number(challenge.shop_id);
    const sessionToken = await openSession(client, user.id, meta, shopId, true);
    if (outcome === 'recovery_code') {
      await recordAuthEvent(client, 'recovery_code_used', { userId: user.id, meta });
    }
    await recordAuthEvent(client, 'login_success', {
      userId: user.id,
      emailAttempted: user.email,
      detail: outcome === 'code' ? 'with a two-step code' : 'with a recovery code',
      meta,
    });
    await client.query('COMMIT');
    return {
      ok: true,
      principal: { ...toPrincipal(user), mustSetUpTwoStep: false },
      token: sessionToken,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function logout(token: string | undefined, meta: RequestMeta = {}): Promise<void> {
  if (!token) return;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ user_id: string }>(
      `UPDATE sessions SET revoked_at = now(), revoked_reason = 'signed out'
       WHERE token_hash = $1 AND revoked_at IS NULL
       RETURNING user_id`,
      [hashSessionToken(token)],
    );
    if (rows[0]) {
      await recordAuthEvent(client, 'logout', { userId: rows[0].user_id, meta });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Ends one session, with the reason recorded on its row. Used when a session is
 * replaced by a new one, as changing shop does, rather than signed out.
 */
export async function endSession(token: string | undefined, reason: string): Promise<void> {
  if (!token) return;
  await getPool().query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = $2
     WHERE token_hash = $1 AND revoked_at IS NULL`,
    [hashSessionToken(token), reason],
  );
}

/** Revokes every session for a user. Used when a password changes. */
export async function revokeAllSessions(
  client: PoolClient,
  userId: string,
  reason: string,
): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
  return rowCount ?? 0;
}

/**
 * Sets a password and ends every existing session for that user.
 *
 * Changing a password should log out anyone already holding one, including an
 * attacker, so the change is a real remediation rather than a formality.
 */
export async function setPassword(
  userId: string,
  password: string,
  meta: RequestMeta = {},
): Promise<void> {
  const hash = await hashPassword(password);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE app_users
       SET password_hash = $2,
           password_updated_at = now(),
           must_change_password = false,
           failed_login_count = 0,
           locked_until = NULL,
           setup_token_hash = NULL,
           setup_token_expires_at = NULL
       WHERE id = $1`,
      [userId, hash],
    );
    const revoked = await revokeAllSessions(client, userId, 'password changed');
    await recordAuthEvent(client, 'password_set', {
      userId,
      detail: `revoked ${revoked} session(s)`,
      meta,
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export interface SetupTokenIssue {
  readonly token: string;
  readonly expiresAt: Date;
}

/**
 * Issues a single-use link for setting a password.
 *
 * Serves both cases: an account that has never had a password, and one whose
 * owner has forgotten it. Issuing replaces any previous token, so an account
 * has at most one live link and re-issuing invalidates whatever was handed out
 * before.
 *
 * The plaintext token is returned exactly once, to the caller who asked for it.
 * Only its hash is stored, so it cannot be recovered from the database, from a
 * backup, or from the audit trail — `redact_sensitive` strips the column before
 * an audit row is written.
 *
 * Inactive accounts are refused. Re-activating is a separate, deliberate act,
 * and a suspended account should not be reachable through a link that predates
 * the suspension.
 */
export async function issueSetupToken(
  userId: string,
  ttlMs: number,
  meta: RequestMeta = {},
): Promise<SetupTokenIssue> {
  const token = createSetupToken();
  const expiresAt = setupTokenExpiry(ttlMs);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE app_users
       SET setup_token_hash = $2, setup_token_expires_at = $3
       WHERE id = $1 AND status = 'active'`,
      [userId, hashSetupToken(token), expiresAt],
    );
    if (!rowCount) {
      throw new Error('No active account to issue a setup link for.');
    }
    await recordAuthEvent(client, 'password_reset_issued', {
      userId,
      detail: `link expires ${expiresAt.toISOString()}`,
      meta,
    });
    await client.query('COMMIT');
    return { token, expiresAt };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Resolves a setup link to the account it belongs to, or null.
 *
 * Every failure — unknown, expired, or belonging to a suspended account —
 * returns null rather than saying which, so the page cannot be used to learn
 * whether a token or an account exists. The lookup is by hash, so a stolen
 * database gives no usable link and a guessed token costs one indexed equality.
 */
export async function resolveSetupToken(
  token: string | null | undefined,
): Promise<{ userId: string; email: string } | null> {
  if (!token) return null;
  const { rows } = await getPool().query<{
    id: string;
    email: string;
    setup_token_expires_at: Date | null;
  }>(
    `SELECT id, email, setup_token_expires_at
     FROM app_users
     WHERE setup_token_hash = $1 AND status = 'active'`,
    [hashSetupToken(token)],
  );
  const row = rows[0];
  if (!row) return null;
  if (isSetupTokenExpired(row.setup_token_expires_at)) return null;
  return { userId: row.id, email: row.email };
}

/**
 * Sets a password through a setup link, spending the link in the same step.
 *
 * The page used to resolve the link to an account and then set that account's
 * password by id. Between the two, a second submission of the same link could
 * pass the lookup too, and its password silently replaced the first; a link
 * replaced or expired in that gap was honoured all the same. Here the link is
 * matched by the UPDATE that writes the password, so exactly one submission
 * can win, and only while the link is live and the account active.
 *
 * Returns false, with nothing changed, for any link that is not live, without
 * saying why, as resolveSetupToken does.
 */
export async function redeemSetupToken(
  token: string,
  password: string,
  meta: RequestMeta = {},
): Promise<boolean> {
  if (!token) return false;
  const hash = await hashPassword(password);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `UPDATE app_users
       SET password_hash = $2,
           password_updated_at = now(),
           must_change_password = false,
           failed_login_count = 0,
           locked_until = NULL,
           setup_token_hash = NULL,
           setup_token_expires_at = NULL
       WHERE setup_token_hash = $1
         AND status = 'active'
         AND setup_token_expires_at > now()
       RETURNING id`,
      [hashSetupToken(token), hash],
    );
    const userId = rows[0]?.id;
    if (!userId) {
      await client.query('ROLLBACK');
      return false;
    }
    const revoked = await revokeAllSessions(client, userId, 'password changed');
    await recordAuthEvent(client, 'password_set', {
      userId,
      detail: `set through a setup link; revoked ${revoked} session(s)`,
      meta,
    });
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Changes a password for someone who knows their current one.
 *
 * Distinct from setPassword, which is the privileged path used by a setup link
 * and by the CLI. This one is the self-service path and therefore has to prove
 * the current password first: a stolen session must not be enough to take an
 * account over permanently, which is exactly what changing its password would
 * do.
 *
 * The hash is verified outside any transaction, as login does, so a slow scrypt
 * comparison never holds a pooled connection open. An account with no password
 * still burns comparable work before refusing, so the form cannot be used to
 * learn which accounts are still awaiting setup.
 */
export type ChangeOwnPasswordResult = 'changed' | 'incorrect' | 'locked';

export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  meta: RequestMeta = {},
): Promise<ChangeOwnPasswordResult> {
  // A locked account proves nothing here until the lock passes, exactly as at
  // sign-in, and the same limits apply: without them a stolen session could
  // guess the current password here without limit.
  if (await currentLock(getPool(), userId, meta.ipAddress ?? null)) return 'locked';

  const { rows } = await getPool().query<{ password_hash: string | null }>(
    `SELECT password_hash FROM app_users WHERE id = $1 AND status = 'active'`,
    [userId],
  );
  const stored = rows[0]?.password_hash ?? null;
  if (!stored) {
    await fakeVerify(currentPassword);
    return 'incorrect';
  }
  if (!(await verifyPassword(currentPassword, stored))) {
    return recordChangeFailure(userId, meta);
  }
  await setPassword(userId, newPassword, meta);
  return 'changed';
}

/** A wrong current password counts toward the same limits as sign-in. */
async function recordChangeFailure(
  userId: string,
  meta: RequestMeta,
): Promise<ChangeOwnPasswordResult> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await lockAddress(client, meta.ipAddress ?? null);
    if (await currentLock(client, userId, meta.ipAddress ?? null)) {
      await client.query('COMMIT');
      return 'locked';
    }
    const lockedUntil = await recordWrongPassword(
      client,
      userId,
      null,
      `${WRONG_PASSWORD} (password change)`,
      meta,
    );
    await client.query('COMMIT');
    return lockedUntil ? 'locked' : 'incorrect';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
