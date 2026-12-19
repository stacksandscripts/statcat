import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { endSession, login, logout } from '@/lib/auth/service';
import { hashPassword } from '@/lib/auth/password';
import { closeDatabase } from '@/lib/db/client';
import { chosenShopId, listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Which shop a session works in, kept on the session row and written by the
 * least-privilege application role.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'a-sufficiently-long-password';

let owner: Pool;
let userId: string;
let email: string;
let shopId: number;

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  email = `user-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
     VALUES ($1, 'member', 'active', $2, now()) RETURNING id`,
    [email, await hashPassword(PASSWORD)],
  );
  userId = rows[0]!.id;
  const shop = await owner.query<{ id: number }>(
    `INSERT INTO shops (name)
     VALUES ('Session shop test') RETURNING id`,
  );
  shopId = Number(shop.rows[0]!.id);
});

afterAll(async () => {
  await owner.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  await deleteAuthEvents(owner, 'user_id = $1', [userId]);
  await owner.query('DELETE FROM app_users WHERE id = $1', [userId]);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function signIn(shop: number | null = null): Promise<string> {
  const result = await login(email, PASSWORD, {}, shop);
  if (!result.ok) throw new Error('sign-in failed');
  return result.token;
}

describe('the shop a session works in', () => {
  it('lists the shops in the order they were added', async () => {
    const ids = (await listShops()).map((shop) => shop.id);
    expect(ids).toContain(shopId);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it('is unchosen for a session signed in without one', async () => {
    expect(await chosenShopId(await signIn())).toBeNull();
  });

  it('is the shop chosen when signing in, kept per session', async () => {
    const phone = await signIn(shopId);
    const counter = await signIn();
    expect(Number(await chosenShopId(phone))).toBe(shopId);
    expect(await chosenShopId(counter)).toBeNull();
  });

  it('cannot be a shop that does not exist', async () => {
    await expect(signIn(2_000_000_000)).rejects.toThrow(/foreign key/);
  });

  it('goes with the session when it is replaced, as changing shop does', async () => {
    const token = await signIn(shopId);
    await endSession(token, 'changed shop');
    expect(await chosenShopId(token)).toBeNull();
    const { rows } = await owner.query<{ revoked_reason: string }>(
      `SELECT revoked_reason FROM sessions WHERE user_id = $1 AND revoked_reason = 'changed shop'`,
      [userId],
    );
    expect(rows).toHaveLength(1);
  });

  it('is gone once the session has been signed out', async () => {
    const token = await signIn(shopId);
    await logout(token);
    expect(await chosenShopId(token)).toBeNull();
  });

  it('is nothing without a session', async () => {
    expect(await chosenShopId(undefined)).toBeNull();
    await expect(endSession(undefined, 'changed shop')).resolves.toBeUndefined();
  });
});
