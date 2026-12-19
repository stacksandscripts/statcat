import { withActor } from '@/lib/db/tx';
import { setUserShops, type ShopAccess } from '@/lib/shops/access';
import type { Principal, Role, UserStatus } from './authorize';
import { recordAuthEvent, revokeAllSessions, type RequestMeta } from './service';
import { createSetupToken, hashSetupToken, setupTokenExpiry } from './setup-token';
import { NotPermittedError, translateAccountError } from './errors';

/**
 * Changing who has an account.
 *
 * Every write here goes through a SECURITY DEFINER function added in migration
 * 0016, because migration 0015 revoked INSERT on app_users and UPDATE on its
 * role and status columns from the runtime role. That revoke is what makes
 * "only the owner adds users" a property of the grant rather than a promise the
 * application makes about itself; these functions are the one narrow way back
 * in, and each re-checks the acting role for itself.
 *
 * withActor is what puts that role within the database's reach. It sets
 * app.actor_role transaction-locally, which is what the functions read — so a
 * call made without a principal is refused rather than quietly privileged.
 *
 * The capability checks in app/users/actions.ts are the polite half: they keep
 * the interface from offering work that will fail. The database is the half
 * that holds when the application is *mistaken* — a bug that tries to insert a
 * user directly is refused.
 *
 * It is not a boundary against a *compromised* application. The acting role
 * these functions check is set by the caller with set_config, and the runtime
 * role still holds what authentication needs: it reads password hashes, writes
 * sessions and sets setup tokens. Anything able to run SQL as statcat_app can
 * therefore become the owner without touching these functions. That is
 * inherent while passwords are verified in the application, and it is written
 * down in ops/SECURITY.md rather than implied away here.
 */

export interface NewAccount {
  readonly email: string;
  readonly role: Role;
  readonly displayName: string | null;
  /**
   * The shops they work in (migration 0018). Ignored for an owner, who works
   * in every shop. A new account given none works nowhere.
   */
  readonly shops: ShopAccess;
}

export interface CreatedAccount {
  readonly userId: string;
  readonly token: string;
  readonly expiresAt: Date;
}

/**
 * Creates an account and the link that lets its owner in, in one transaction.
 *
 * Deliberately not two calls. An account created without a live link is one
 * nobody can sign into and nobody can see is broken, and the repair — issue a
 * link — looks identical to the ordinary case, so the mistake would be
 * invisible. Either both happen or neither does.
 *
 * No password is set. The invited person chooses their own through the link, so
 * the owner never types and never learns anyone else's credential. The token is
 * returned in plaintext exactly once, to the caller who asked for it; only its
 * hash is stored.
 */
export async function createAccount(
  principal: Principal,
  account: NewAccount,
  inviteTtlMs: number,
  meta: RequestMeta = {},
): Promise<CreatedAccount> {
  const token = createSetupToken();
  const expiresAt = setupTokenExpiry(inviteTtlMs);

  try {
    return await withActor(principal, async (client) => {
      const { rows } = await client.query<{ admin_create_user: string }>(
        `SELECT admin_create_user($1, $2, $3)`,
        [account.email.trim(), account.role, account.displayName],
      );
      const userId = rows[0]!.admin_create_user;
      if (account.role !== 'owner') {
        await setUserShops(principal, userId, account.shops, client);
      }

      await client.query(
        `UPDATE app_users
         SET setup_token_hash = $2, setup_token_expires_at = $3
         WHERE id = $1`,
        [userId, hashSetupToken(token), expiresAt],
      );
      await recordAuthEvent(client, 'password_reset_issued', {
        userId,
        detail: `account created by ${principal.email}; link expires ${expiresAt.toISOString()}`,
        meta,
      });

      return { userId, token, expiresAt };
    });
  } catch (error) {
    translateAccountError(error);
  }
}

export async function setUserRole(principal: Principal, userId: string, role: Role): Promise<void> {
  try {
    await withActor(principal, async (client) => {
      await client.query(`SELECT admin_set_user_role($1, $2)`, [userId, role]);
    });
  } catch (error) {
    translateAccountError(error);
  }
}

/**
 * Sets the shops an account works in: every shop, or exactly these. The
 * owner's alone, like every change to an account; the database refuses anyone
 * else and refuses changing an owner's (SC052).
 */
export async function setAccountShops(
  principal: Principal,
  userId: string,
  shops: ShopAccess,
): Promise<void> {
  try {
    await setUserShops(principal, userId, shops);
  } catch (error) {
    translateAccountError(error);
  }
}

/**
 * Suspends or restores an account.
 *
 * Suspending revokes its sessions in the same transaction. Deactivation has to
 * end access that already exists, not merely block the next sign-in — otherwise
 * someone cut off on Thursday keeps working until their session lapses, which
 * is the opposite of what the person doing the cutting believes happened. The
 * CLI has always done this; so does the screen.
 */
export async function setUserStatus(
  principal: Principal,
  userId: string,
  status: UserStatus,
  meta: RequestMeta = {},
): Promise<number> {
  try {
    return await withActor(principal, async (client) => {
      await client.query(`SELECT admin_set_user_status($1, $2)`, [userId, status]);
      if (status !== 'inactive') return 0;

      const revoked = await revokeAllSessions(client, userId, 'account deactivated');
      await recordAuthEvent(client, 'session_revoked', {
        userId,
        detail: `deactivated by ${principal.email}; revoked ${revoked} session(s)`,
        meta,
      });
      return revoked;
    });
  } catch (error) {
    translateAccountError(error);
  }
}

/**
 * Ends one session without disturbing the others.
 *
 * Scoped by user as well as by id, so an identifier from a stale page cannot
 * revoke a session belonging to somebody else. Already-revoked sessions are
 * left alone rather than re-stamped, which keeps the original reason and time.
 */
export async function revokeSession(
  principal: Principal,
  userId: string,
  sessionId: number,
  meta: RequestMeta = {},
): Promise<boolean> {
  return withActor(principal, async (client) => {
    // The same line admin_set_user_status draws: an administrator may not act
    // on an owner. Without it, an administrator refused permission to suspend
    // the owner could end every one of the owner's sessions instead, as often
    // as they liked.
    const { rows: target } = await client.query<{ role: Role }>(
      'SELECT role FROM app_users WHERE id = $1',
      [userId],
    );
    if (target[0]?.role === 'owner' && principal.role !== 'owner') {
      throw new NotPermittedError("An administrator may not end an owner's sessions.");
    }

    const { rowCount } = await client.query(
      `UPDATE sessions
       SET revoked_at = now(), revoked_reason = 'revoked by an administrator'
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [sessionId, userId],
    );
    if (!rowCount) return false;

    await recordAuthEvent(client, 'session_revoked', {
      userId,
      detail: `session ${sessionId} revoked by ${principal.email}`,
      meta,
    });
    return true;
  });
}
