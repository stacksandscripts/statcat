import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Principal } from '@/lib/auth/authorize';

/**
 * An active account of a test's own, as the app would hand it to an action.
 *
 * Most integration suites carried these lines themselves. The address is
 * `<prefix>-<random>@authtest.local`, so a suite can find and clear what it
 * added; `created`, when given, collects the ids for the suite's own cleanup.
 * A suite that needs something else of its account (a password, a setup code,
 * a fixed address) still adds it itself.
 */
export async function addUser(
  pool: Pool,
  prefix: string,
  role: Principal['role'],
  created?: string[],
): Promise<Principal> {
  const email = `${prefix}-${randomUUID()}@authtest.local`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  created?.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}
