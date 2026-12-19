import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import type { Principal } from '@/lib/auth/authorize';

/**
 * Which shops an account works in (migration 0018).
 *
 * The owner works in every shop. Anyone else, administrators included, works
 * in the shops the owner gives them, or in every shop, including ones added
 * later, when the owner says so. The database is the enforcement: it refuses
 * an entry, correction or void in any other shop (SC050) and a session sitting
 * in one (SC051). What is here lets the app offer only the shops someone may
 * choose, and lets the owner change them.
 */

export interface ShopAccess {
  /** Every shop, now and later. Always true for the owner. */
  readonly allShops: boolean;
  /** The shops given one by one, in id order; empty when allShops. */
  readonly shopIds: readonly number[];
}

/** The shops an account works in, read fresh. Null for an unknown account. */
export async function shopAccessFor(
  userId: string,
  client: Pick<PoolClient, 'query'> = getPool(),
): Promise<ShopAccess | null> {
  const { rows } = await client.query<{ all_shops: boolean; shop_ids: number[] }>(
    `SELECT (u.role = 'owner' OR u.all_shops) AS all_shops,
            coalesce(array_agg(us.shop_id::int ORDER BY us.shop_id)
                       FILTER (WHERE us.shop_id IS NOT NULL AND NOT (u.role = 'owner' OR u.all_shops)),
                     '{}') AS shop_ids
       FROM app_users u
       LEFT JOIN user_shops us ON us.user_id = u.id AND us.ended_at IS NULL
      WHERE u.id = $1
      GROUP BY u.id`,
    [userId],
  );
  const row = rows[0];
  return row ? { allShops: row.all_shops, shopIds: row.shop_ids } : null;
}

/** Whether these rights include a shop. */
export function worksIn(access: ShopAccess | null, shopId: number): boolean {
  return access !== null && (access.allShops || access.shopIds.includes(shopId));
}

/**
 * Sets the shops an account works in: every shop, or exactly these.
 *
 * The owner's alone, and the database refuses anyone else. Shops taken away
 * are ended rather than deleted, and the account's sessions in them are asked
 * to choose a shop again. Pass a client to make it part of a wider change, as
 * adding an account does.
 */
export async function setUserShops(
  principal: Principal,
  userId: string,
  access: ShopAccess,
  client?: PoolClient,
): Promise<void> {
  const run = async (c: PoolClient) => {
    await c.query('SELECT admin_set_user_shops($1, $2, $3::bigint[])', [
      userId,
      access.allShops,
      access.allShops ? [] : [...new Set(access.shopIds)],
    ]);
  };
  if (client) return run(client);
  return withActor(principal, run);
}
