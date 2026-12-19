import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Pool } from 'pg';
import type { Principal, Role } from '@/lib/auth/authorize';
import { hashPassword } from '@/lib/auth/password';
import type { Shop } from '@/lib/shops/shops';
import { request } from '../../unit/actions/harness';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from '../cleanup';

/**
 * The setting for a server action run against the real database.
 *
 * The unit suites (tests/unit/actions) test each action's own rules with the
 * ledger stood in for. These run the same actions with only the request stood
 * in for — who is asking, which shop they are in, whether the post came from
 * this site, and what Next was asked to refresh — through the same harness, so
 * that what the database refuses is seen coming back as the sentence a person
 * reads, and what it accepts is read back from the rows.
 *
 * Accounts are real rows, so the audit trail has someone to point at. Shops are
 * this file's own, made with a name no other suite uses, and everything
 * recorded in them is removed afterwards. All names and figures are invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

export interface Scene {
  readonly owner: Pool;
  /** A real account, with a password if one is given. */
  account(role: Role, password?: string): Promise<Principal>;
  /** A trading shop of this file's own, by a name made unique to this run. */
  shop(label: string): Promise<Shop>;
  /** Takes a shop a form made into this file's, so the teardown removes it. */
  adopt(name: string): Promise<Shop>;
  /** Puts the request in a shop, with the account working in the shops given. */
  at(shop: Shop, shops?: Shop[]): void;
  /** Work for the teardown, once the shops' entries are gone and before the accounts go. */
  later(work: () => Promise<unknown>): void;
  /** Removes every row this file made. */
  teardown(): Promise<void>;
}

export function scene(prefix: string): Scene {
  const owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const shopIds: number[] = [];
  const afterShops: (() => Promise<unknown>)[] = [];

  return {
    owner,

    async account(role, password) {
      const email = `${prefix.toLowerCase().replace(/\W+/g, '-')}-${role}-${randomUUID()}@authtest.local`;
      const { rows } = await owner.query<{ id: string }>(
        `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
         VALUES ($1, $2, 'active', $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END)
         RETURNING id`,
        [email, role, password ? await hashPassword(password) : null],
      );
      userIds.push(rows[0]!.id);
      return {
        id: rows[0]!.id,
        email,
        displayName: null,
        role,
        status: 'active',
        mustChangePassword: false,
      };
    },

    async shop(label) {
      const name = `${prefix} ${label} ${run}`;
      const { rows } = await owner.query<{ id: number; tone: number }>(
        `INSERT INTO shops (name) VALUES ($1) RETURNING id::int, tone`,
        [name],
      );
      shopIds.push(rows[0]!.id);
      return { id: rows[0]!.id, name, tone: rows[0]!.tone, retired: false };
    },

    async adopt(name) {
      const { rows } = await owner.query<{ id: number; tone: number; retired: boolean }>(
        `SELECT id::int, tone, retired_at IS NOT NULL AS retired FROM shops
          WHERE lower(name) = lower($1)`,
        [name],
      );
      if (!rows[0]) throw new Error(`No shop named ${name}`);
      if (!shopIds.includes(rows[0].id)) shopIds.push(rows[0].id);
      return { id: rows[0].id, name, tone: rows[0].tone, retired: rows[0].retired };
    },

    at(shop, shops = [shop]) {
      request.shop = shop;
      request.shops = shops;
      request.everyShop = null;
    },

    later(work) {
      afterShops.push(work);
    },

    async teardown() {
      await purgeShops(owner, shopIds);
      for (const work of afterShops) await work();
      await deleteUnreferencedLookups(owner);
      await purgeAccounts(owner, userIds);
      await deleteOrphanTestAudit(owner);
      await owner.end();
    },
  };
}

/**
 * Removes the shops and everything recorded in them. Business tables refuse
 * deletes, so each table's own triggers are lifted while its rows go; the
 * constraints between tables stay, so rows are removed children first, by
 * retrying until nothing refers to what is left.
 */
export async function purgeShops(owner: Pool, shopIds: number[]): Promise<void> {
  if (shopIds.length === 0) return;
  const { rows: tables } = await owner.query<{ table_name: string }>(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'shop_id'
        AND t.table_type = 'BASE TABLE'`,
  );
  // Stock sent between shops names the shop it went to as well.
  await withoutTriggers(owner, 'stock_movements', () =>
    owner.query('DELETE FROM stock_movements WHERE to_shop_id = ANY($1::bigint[])', [shopIds]),
  );
  await deleteFromEach(
    owner,
    tables.map((row) => row.table_name),
    'shop_id = ANY($1::bigint[])',
    [shopIds],
  );

  await withoutTriggers(owner, 'revenue_audit', () =>
    owner.query(
      `DELETE FROM revenue_audit
        WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
           OR (table_name = 'shops' AND row_id = ANY($1::text[]))`,
      [shopIds.map(String)],
    ),
  );
  await withoutTriggers(owner, 'shops', () =>
    owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shopIds]),
  );
}

/**
 * Removes the accounts, and everything kept for them: sessions, sign-in
 * challenges, two-step secrets, reset links, their trail of sign-ins. As for
 * shops, each table's guards are lifted while its rows go.
 */
async function purgeAccounts(owner: Pool, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('UPDATE staff SET user_id = NULL WHERE user_id = ANY($1::uuid[])', [userIds]);
  const { rows: tables } = await owner.query<{ table_name: string }>(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'user_id'
        AND t.table_type = 'BASE TABLE'
        AND c.table_name NOT IN ('auth_events', 'staff')`,
  );
  await deleteFromEach(
    owner,
    tables.map((row) => row.table_name),
    'user_id = ANY($1::uuid[])',
    [userIds],
  );
  await withoutTriggers(owner, 'app_users', () =>
    owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]),
  );
}

/**
 * Deletes the matching rows of each table, its guards lifted. The constraints
 * between tables stay, so a table whose rows something still refers to is
 * tried again once the others have gone, until nothing is left.
 */
async function deleteFromEach(
  owner: Pool,
  tables: string[],
  where: string,
  params: unknown[],
): Promise<void> {
  let pending = tables;
  for (let round = 0; round < 10 && pending.length > 0; round += 1) {
    const failed: string[] = [];
    for (const table of pending) {
      try {
        await withoutTriggers(owner, table, () =>
          owner.query(`DELETE FROM ${table} WHERE ${where}`, params),
        );
      } catch {
        failed.push(table);
      }
    }
    pending = failed;
  }
  if (pending.length > 0) throw new Error(`Could not clear ${pending.join(', ')}`);
}

export async function withoutTriggers<T>(
  owner: Pool,
  table: string,
  work: () => Promise<T>,
): Promise<T> {
  await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    return await work();
  } finally {
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
}
