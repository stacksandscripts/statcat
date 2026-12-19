import { getPool } from '@/lib/db/client';
import type { Role, UserStatus } from './authorize';

/**
 * The read model behind the administration screen.
 *
 * Kept apart from service.ts, which authenticates. This only answers "who has
 * an account and what state is it in", and it is the half an administrator is
 * allowed to see without being allowed to change anything.
 *
 * No credential material crosses this boundary. password_hash and
 * setup_token_hash are never selected — only booleans derived from them inside
 * the query — so a leak through a page prop or a serialised payload has nothing
 * to leak. That is the same narrowing resolveSession got when it stopped
 * returning the hash it no longer needed.
 */

export interface DirectoryUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: Role;
  readonly status: UserStatus;
  /** False for an account that has never been set up, or whose password was cleared. */
  readonly hasPassword: boolean;
  readonly mustChangePassword: boolean;
  /** A setup or reset link that has been issued and has not yet expired or been used. */
  readonly invitePending: boolean;
  readonly lockedUntil: Date | null;
  readonly lastLoginAt: Date | null;
  readonly activeSessions: number;
  /** Works in every shop: always for an owner (migration 0018). */
  readonly allShops: boolean;
  /** The shops given one by one, in id order; empty with allShops. */
  readonly shopIds: number[];
}

export async function listUsers(): Promise<DirectoryUser[]> {
  const { rows } = await getPool().query<{
    id: string;
    email: string;
    displayName: string | null;
    role: Role;
    status: UserStatus;
    hasPassword: boolean;
    mustChangePassword: boolean;
    invitePending: boolean;
    lockedUntil: Date | null;
    lastLoginAt: Date | null;
    activeSessions: number;
    allShops: boolean;
    shopIds: number[];
  }>(
    `SELECT u.id,
            u.email,
            u.display_name AS "displayName",
            u.role,
            u.status,
            (u.password_hash IS NOT NULL) AS "hasPassword",
            u.must_change_password AS "mustChangePassword",
            (u.setup_token_hash IS NOT NULL
               AND u.setup_token_expires_at IS NOT NULL
               AND u.setup_token_expires_at > now()) AS "invitePending",
            -- Locked at any address by the sign-in limits (migration 0019).
            account_locked_anywhere_until(u.id) AS "lockedUntil",
            u.last_login_at AS "lastLoginAt",
            (SELECT count(*)::int
               FROM sessions s
              WHERE s.user_id = u.id
                AND s.revoked_at IS NULL
                AND s.expires_at > now()) AS "activeSessions",
            (u.role = 'owner' OR u.all_shops) AS "allShops",
            CASE WHEN u.role = 'owner' OR u.all_shops THEN '{}'::int[]
                 ELSE coalesce((SELECT array_agg(us.shop_id::int ORDER BY us.shop_id)
                                  FROM user_shops us
                                 WHERE us.user_id = u.id AND us.ended_at IS NULL), '{}')
            END AS "shopIds"
       FROM app_users u
      -- Owners first, then administrators, so the people who can change things
      -- are at the top rather than wherever the alphabet put them.
      ORDER BY CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
               lower(u.email)`,
  );
  return rows;
}

export interface DirectorySession {
  readonly id: number;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly revokedReason: string | null;
  readonly userAgent: string | null;
  readonly ipAddress: string | null;
}

/**
 * Sessions for one account, most recently used first.
 *
 * Revoked and expired ones are included: "this device signed in last Tuesday
 * and was cut off on Thursday" is exactly the question someone asks after a
 * phone goes missing, and hiding the answer would leave only the absence.
 *
 * token_hash is never selected. It is the only thing in the row that could be
 * used to impersonate the session.
 */
export async function listSessions(userId: string, limit = 20): Promise<DirectorySession[]> {
  const { rows } = await getPool().query<DirectorySession>(
    `SELECT id,
            created_at AS "createdAt",
            last_seen_at AS "lastSeenAt",
            expires_at AS "expiresAt",
            revoked_at AS "revokedAt",
            revoked_reason AS "revokedReason",
            user_agent AS "userAgent",
            ip_address AS "ipAddress"
       FROM sessions
      WHERE user_id = $1
      ORDER BY last_seen_at DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}
