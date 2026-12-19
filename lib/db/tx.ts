import type { PoolClient } from 'pg';
import { getPool } from './client';
import type { Principal } from '@/lib/auth/authorize';

/**
 * Runs work in a transaction, telling the database who is acting.
 *
 * The audit and closed-period triggers read `app.actor_id` and `app.actor_role`
 * from transaction-local settings. Setting them here, in the one place that
 * opens a transaction, means application code cannot forget to identify itself
 * and quietly produce unattributed history.
 *
 * Passing no principal is legitimate for system work such as migrations or
 * scheduled jobs. Those changes are still audited, with a null actor, which is
 * the signal that they did not come from a signed-in user.
 *
 * A correction or void passes its reason, which the audit trigger records on
 * every row the transaction changes (migration 0029).
 */
export async function withActor<T>(
  principal: Principal | null,
  fn: (client: PoolClient) => Promise<T>,
  options: { readonly reason?: string | null } = {},
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // set_config with is_local = true scopes these to this transaction, so a
    // pooled connection never carries one user's identity into another request.
    await client.query(`SELECT set_config('app.actor_id', $1, true)`, [principal?.id ?? '']);
    await client.query(`SELECT set_config('app.actor_role', $1, true)`, [principal?.role ?? '']);
    await client.query(`SELECT set_config('app.reason', $1, true)`, [options.reason ?? '']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
