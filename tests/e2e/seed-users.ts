/**
 * The accounts the end-to-end suite signs in with.
 *
 * Called from the global setup, against a test database only — that setup
 * refuses anything else before it gets here.
 *
 * The password is no longer a string in this repository. It was, and the same
 * accounts existed as an active owner, administrator and member in the install machine's
 * development database, so anyone who had read the repo could sign in there as
 * the owner. It is now generated for each run and handed to the specs through
 * the environment, and every run resets it, so nothing that ever existed in the
 * repository can open anything.
 */
import type { Pool } from 'pg';
import { hashPassword } from '../../lib/auth/password.ts';

export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@authtest.local';
export const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
export const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? 'e2e-owner@authtest.local';

async function upsert(
  pool: Pool,
  password: string,
  email: string,
  role: 'member' | 'admin' | 'owner',
): Promise<void> {
  const hash = await hashPassword(password);
  // Uniqueness is enforced by an expression index on lower(email), so the
  // conflict target is that expression rather than a named constraint.
  await pool.query(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at, display_name)
     VALUES ($1, $2, 'active', $3, now(), $4)
     ON CONFLICT (lower(email)) DO NOTHING`,
    [
      email,
      role,
      hash,
      role === 'owner' ? 'E2E Owner' : role === 'admin' ? 'E2E Admin' : 'E2E Member',
    ],
  );
  // Reset state in case a previous run locked the account out, and set this
  // run's password. must_change_password is cleared too: it gates every page
  // behind the change-password form, so an account left flagged would make
  // every later run fail with a redirect that looks nothing like its cause.
  // Any stale setup link goes with it.
  await pool.query(
    `UPDATE app_users
     SET role = $2, status = 'active', password_hash = $3, password_updated_at = now(),
         failed_login_count = 0, locked_until = NULL, must_change_password = false,
         all_shops = true,
         setup_token_hash = NULL, setup_token_expires_at = NULL
     WHERE lower(email) = lower($1)`,
    [email, role, hash],
  );
}

export async function seedE2eUsers(pool: Pool, password: string): Promise<void> {
  await upsert(pool, password, ADMIN_EMAIL, 'admin');
  await upsert(pool, password, MEMBER_EMAIL, 'member');
  // The owner role exists as of migration 0014, and most of the accounts screen
  // is owner-only. Without this fixture the suite could not reach it at all.
  await upsert(pool, password, OWNER_EMAIL, 'owner');
}
