import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal, Role } from '@/lib/auth/authorize';
import { hashPassword } from '@/lib/auth/password';
import { createAccount } from '@/lib/auth/administration';
import { login } from '@/lib/auth/service';
import { INVITE_TTL_MS } from '@/lib/auth/setup-token';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { recordCounterRevenue, voidRow } from '@/lib/revenue/mutations';
import { listStockMovements, transferStock } from '@/lib/revenue/products';
import { setUserShops, shopAccessFor } from '@/lib/shops/access';
import { startSessionIn } from '@/lib/shops/shops';
import { afterSignIn, signInShops } from '@/lib/shops/sign-in';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { clearTestStock, stockedProduct } from './products';

/**
 * Staff kept to their own shops (migration 0018, the owner 2026-12-04).
 *
 * The owner works in every shop. Anyone else, administrators included, works
 * in the shops the owner gives them, or in all of them when the owner says so.
 * The database refuses an entry, a correction or a void in any other shop
 * (SC050), and refuses a session sitting in one (SC051), which is what keeps
 * them from reading it: every page reads the session's shop.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const DATE = '2153-02-03';
const PASSWORD = `Access ${randomUUID()}`;

let owner: Pool;
let app: Pool;
let north: number;
let south: number;
let theOwner: Principal;
const userIds: string[] = [];

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    'INSERT INTO shops (name) VALUES ($1) RETURNING id',
    [name],
  );
  return Number(rows[0]!.id);
}

/** An account in no shop yet, as the Accounts page makes one. */
async function makeUser(role: Role, withPassword = false): Promise<Principal> {
  const email = `access-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, all_shops)
     VALUES ($1, $2, 'active', $3, false) RETURNING id`,
    [email, role, withPassword ? await hashPassword(PASSWORD) : null],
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
}

async function errorCode(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

/** A day's takings in a shop, straight into the table as the app role. */
function recordDay(principal: Principal, shop: number, date = DATE): Promise<number> {
  return withActor(principal, async (client) => {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, created_by, updated_by)
       VALUES ($1, $2, 1000, $3, $3) RETURNING id::int`,
      [shop, date, principal.id],
    );
    return rows[0]!.id;
  });
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
  north = await makeShop(`Access north ${randomUUID().slice(0, 6)}`);
  south = await makeShop(`Access south ${randomUUID().slice(0, 6)}`);
  theOwner = await makeUser('owner');
});

afterAll(async () => {
  const shops = [north, south];
  await clearTestStock(owner);
  for (const table of ['daily_revenue', 'stock_movements']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM stock_balances WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE user_shops DISABLE TRIGGER user_shops_no_delete');
  await owner.query('DELETE FROM user_shops WHERE user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('ALTER TABLE user_shops ENABLE TRIGGER user_shops_no_delete');
  await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [userIds]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR row_id = ANY($2::text[])
         OR coalesce(row_after ->> 'user_id', row_before ->> 'user_id') = ANY($2::text[])`,
    [shops.map(String), userIds],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
  await closeDatabase();
}, 60_000);

describe('who may record in a shop', () => {
  it('lets the owner record in every shop without being given any', async () => {
    await expect(recordDay(theOwner, north, '2153-02-04')).resolves.toBeGreaterThan(0);
    await expect(recordDay(theOwner, south, '2153-02-04')).resolves.toBeGreaterThan(0);
  });

  it('refuses a member in a shop they were not given, and lets them in the one they were', async () => {
    const member = await makeUser('member');
    expect(await errorCode(recordDay(member, north))).toBe('SC050');

    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    await expect(recordDay(member, north, '2153-02-05')).resolves.toBeGreaterThan(0);
    expect(await errorCode(recordDay(member, south))).toBe('SC050');
  });

  it('keeps administrators to their shops too', async () => {
    const admin = await makeUser('admin');
    await setUserShops(theOwner, admin.id, { allShops: false, shopIds: [south] });
    expect(await errorCode(recordDay(admin, north))).toBe('SC050');
    await expect(recordDay(admin, south, '2153-02-06')).resolves.toBeGreaterThan(0);
  });

  it('lets an account given every shop work in all of them', async () => {
    const member = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: true, shopIds: [] });
    await expect(recordDay(member, north, '2153-02-07')).resolves.toBeGreaterThan(0);
    await expect(recordDay(member, south, '2153-02-07')).resolves.toBeGreaterThan(0);
  });

  it('says so in words through the app, with nothing written', async () => {
    const member = await makeUser('member');
    const before = await owner.query(
      'SELECT count(*)::int AS n FROM daily_revenue WHERE shop_id = $1',
      [south],
    );
    const refusal = await recordCounterRevenue(member, south, {
      businessDate: '2153-02-08',
      amountCents: 500,
      notes: null,
      idempotencyKey: randomUUID(),
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(LedgerRefusalError);
    expect((refusal as LedgerRefusalError).reason).toBe('shop_not_yours');
    const after = await owner.query(
      'SELECT count(*)::int AS n FROM daily_revenue WHERE shop_id = $1',
      [south],
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('refuses correcting or voiding an entry of a shop no longer given', async () => {
    const admin = await makeUser('admin');
    await setUserShops(theOwner, admin.id, { allShops: false, shopIds: [north] });
    const id = await recordDay(admin, north, '2153-02-09');
    await setUserShops(theOwner, admin.id, { allShops: false, shopIds: [south] });

    const voided = await voidRow(
      admin,
      north,
      'daily_revenue',
      id,
      1,
      'Entered twice',
      '2153-02-09',
    ).catch((error: unknown) => error);
    expect((voided as LedgerRefusalError).reason).toBe('shop_not_yours');
    // Nor by moving it into a shop they do work in. An entry never changes
    // shop (SC036), and the old shop is checked as well.
    expect(
      await errorCode(
        withActor(admin, (client) =>
          client.query('UPDATE daily_revenue SET shop_id = $2 WHERE id = $1', [id, south]),
        ),
      ),
    ).toMatch(/^SC0(36|50)$/);
    const row = await owner.query('SELECT shop_id::int, version FROM daily_revenue WHERE id = $1', [
      id,
    ]);
    expect(row.rows[0]).toEqual({ shop_id: north, version: 1 });
  });

  it('refuses an actorless write from the app role', async () => {
    expect(
      await errorCode(
        withActor(null, (client) =>
          client.query(
            `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, $2, 1)`,
            [north, '2153-02-10'],
          ),
        ),
      ),
    ).toBe('SC050');
  });
});

describe('stock moved between shops', () => {
  it('lets stock go to any trading shop, but only from a shop of their own', async () => {
    const member = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    const product = await stockedProduct(theOwner, north, DATE, 'Access Brand', 'Access Name');

    await expect(
      transferStock(member, north, {
        businessDate: DATE,
        productId: product,
        variantId: null,
        toShopId: south,
        amount: '10',
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toBeGreaterThan(0);

    const back = await transferStock(member, south, {
      businessDate: DATE,
      productId: product,
      variantId: null,
      toShopId: north,
      amount: '5',
      notes: null,
      idempotencyKey: randomUUID(),
    }).catch((error: unknown) => error);
    expect((back as LedgerRefusalError).reason).toBe('shop_not_yours');

    // Someone kept to the receiving shop sees the stock that came in, not
    // what the sending shop received.
    const mine = await listStockMovements({ shopIds: [south], limit: 500 });
    const ofProduct = mine.filter((row) => row.productLabel.startsWith('Access Brand'));
    expect(ofProduct.map((row) => [row.kind, row.shopId, row.toShopId])).toEqual([
      ['transfer', north, south],
    ]);
    const everywhere = await listStockMovements({ limit: 500 });
    expect(
      everywhere
        .filter((row) => row.productLabel.startsWith('Access Brand'))
        .map((row) => row.kind),
    ).toEqual(['transfer', 'receipt']);
  });
});

describe('the session shop', () => {
  async function openSession(userId: string, shop: number | null): Promise<void> {
    await app.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at, shop_id)
       VALUES ($1, $2, now() + interval '1 hour', now() + interval '2 hours', $3)`,
      [randomUUID(), userId, shop],
    );
  }

  it('cannot sit in a shop its account does not work in', async () => {
    const member = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    await expect(openSession(member.id, north)).resolves.toBeUndefined();
    await expect(openSession(member.id, null)).resolves.toBeUndefined();
    expect(await errorCode(openSession(member.id, south))).toBe('SC051');
  });

  it('is cleared when the owner takes that shop away', async () => {
    const member = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    await openSession(member.id, north);
    await openSession(member.id, south);

    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [south] });
    const { rows } = await owner.query<{ shop_id: number | null }>(
      'SELECT shop_id::int FROM sessions WHERE user_id = $1 ORDER BY id',
      [member.id],
    );
    expect(rows.map((row) => row.shop_id)).toEqual([null, south]);
  });

  it('refuses signing in to a shop not given, after the password, without counting a failure', async () => {
    const member = await makeUser('member', true);
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });

    const refused = await login(member.email, PASSWORD, {}, south);
    expect(refused).toMatchObject({ ok: false, reason: 'shop_not_assigned' });
    const wrong = await login(member.email, 'not the password', {}, south);
    expect(wrong).toMatchObject({ ok: false, reason: 'invalid_credentials' });
    // Only the wrong password is one the sign-in limits count (migration 0019).
    const counted = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM auth_events
        WHERE user_id = $1 AND sign_in_counted(event, detail)`,
      [member.id],
    );
    expect(counted.rows[0]!.n).toBe(1);

    await expect(login(member.email, PASSWORD, {}, north)).resolves.toMatchObject({ ok: true });
  });
});

describe('choosing the shop after the password', () => {
  async function signedIn(member: Principal): Promise<string> {
    const result = await login(member.email, PASSWORD, {});
    if (!result.ok) throw new Error(`sign-in refused: ${result.reason}`);
    return result.token;
  }

  it('offers only the trading shops the account works in', async () => {
    const member = await makeUser('member', true);
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    expect((await signInShops(member.id)).map((shop) => shop.id)).toEqual([north]);

    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    const both = (await signInShops(member.id)).map((shop) => shop.id);
    expect(both).toEqual(expect.arrayContaining([north, south]));
  });

  it('asks only an account with more than one shop, and keeps where it was going', async () => {
    const member = await makeUser('member', true);
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    const token = await signedIn(member);
    expect(await afterSignIn(member.id, token, '/days')).toBe('/login/shop?next=%2Fdays');
    expect(await afterSignIn(member.id, token, '/')).toBe('/login/shop');
    // Never somewhere off this site, whatever was asked for.
    expect(await afterSignIn(member.id, token, '//elsewhere.example')).toBe('/login/shop');
    const asked = await owner.query<{ shop_id: number | null }>(
      'SELECT shop_id::int FROM sessions WHERE user_id = $1',
      [member.id],
    );
    expect(asked.rows.map((row) => row.shop_id)).toEqual([null]);
  });

  it('puts an account with one shop straight in it', async () => {
    const member = await makeUser('member', true);
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    const token = await signedIn(member);
    expect(await afterSignIn(member.id, token, '/days')).toBe('/days');
    const { rows } = await owner.query<{ shop_id: number | null }>(
      'SELECT shop_id::int FROM sessions WHERE user_id = $1',
      [member.id],
    );
    expect(rows.map((row) => row.shop_id)).toEqual([north]);
  });

  it('puts a new session in a shop once, and never in one the account does not work in', async () => {
    const member = await makeUser('member', true);
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north] });
    const token = await signedIn(member);

    expect(await errorCode(startSessionIn(token, member.id, south))).toBe('SC051');
    await expect(startSessionIn(token, member.id, north)).resolves.toBe(true);

    // Moving on from there is the change-shop page's, with the password.
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    await expect(startSessionIn(token, member.id, south)).resolves.toBe(false);
    const { rows } = await owner.query<{ shop_id: number }>(
      'SELECT shop_id::int FROM sessions WHERE user_id = $1',
      [member.id],
    );
    expect(rows.map((row) => row.shop_id)).toEqual([north]);
  });

  it('does not touch another account’s session', async () => {
    const member = await makeUser('member', true);
    const other = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    await setUserShops(theOwner, other.id, { allShops: false, shopIds: [north, south] });
    const token = await signedIn(member);
    await expect(startSessionIn(token, other.id, north)).resolves.toBe(false);
  });
});

describe('giving and taking away shops', () => {
  it('is the owner’s alone', async () => {
    const admin = await makeUser('admin');
    await setUserShops(theOwner, admin.id, { allShops: true, shopIds: [] });
    const member = await makeUser('member');
    expect(await errorCode(setUserShops(admin, member.id, { allShops: true, shopIds: [] }))).toBe(
      '42501',
    );
  });

  it('cannot be done by writing the rows directly', async () => {
    const member = await makeUser('member');
    expect(
      await errorCode(
        app.query('INSERT INTO user_shops (user_id, shop_id) VALUES ($1, $2)', [member.id, north]),
      ),
    ).toBe('42501');
    expect(
      await errorCode(
        app.query('UPDATE app_users SET all_shops = true WHERE id = $1', [member.id]),
      ),
    ).toBe('42501');
  });

  it('leaves the owner in every shop', async () => {
    const other = await makeUser('owner');
    expect(
      await errorCode(setUserShops(theOwner, other.id, { allShops: false, shopIds: [north] })),
    ).toBe('SC052');
  });

  it('refuses a shop that does not exist', async () => {
    const member = await makeUser('member');
    expect(
      await errorCode(setUserShops(theOwner, member.id, { allShops: false, shopIds: [-1] })),
    ).toBe('SC052');
  });

  it('ends access rather than deleting it, and says who did', async () => {
    const member = await makeUser('member');
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [north, south] });
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [south] });
    // Unchanged: nothing is written twice.
    await setUserShops(theOwner, member.id, { allShops: false, shopIds: [south] });

    const { rows } = await owner.query(
      `SELECT shop_id::int, granted_by::text, ended_at IS NOT NULL AS ended, ended_by::text
         FROM user_shops WHERE user_id = $1 ORDER BY shop_id`,
      [member.id],
    );
    expect(rows).toEqual([
      { shop_id: north, granted_by: theOwner.id, ended: true, ended_by: theOwner.id },
      { shop_id: south, granted_by: theOwner.id, ended: false, ended_by: null },
    ]);
    expect(await shopAccessFor(member.id)).toEqual({ allShops: false, shopIds: [south] });
    expect(
      await errorCode(owner.query('DELETE FROM user_shops WHERE user_id = $1', [member.id])),
    ).toBeDefined();
  });

  it('keeps a demoted owner in every shop', async () => {
    const other = await makeUser('owner');
    await withActor(theOwner, (client) =>
      client.query(`SELECT admin_set_user_role($1, 'admin')`, [other.id]),
    );
    expect(await shopAccessFor(other.id)).toEqual({ allShops: true, shopIds: [] });
  });
});

describe('new accounts', () => {
  it('start in no shop when added on the Accounts page, and are given theirs at once', async () => {
    const email = `access-${randomUUID()}@authtest.local`;
    const created = await withActor(theOwner, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT admin_create_user($1, 'member', NULL) AS id`,
        [email],
      );
      return rows[0]!.id;
    });
    userIds.push(created);
    expect(await shopAccessFor(created)).toEqual({ allShops: false, shopIds: [] });

    const invited = await createAccount(
      theOwner,
      {
        email: `access-${randomUUID()}@authtest.local`,
        role: 'admin',
        displayName: null,
        shops: { allShops: false, shopIds: [south] },
      },
      INVITE_TTL_MS,
    );
    userIds.push(invited.userId);
    expect(await shopAccessFor(invited.userId)).toEqual({ allShops: false, shopIds: [south] });
  });

  it('keep every shop when made from the command line, as accounts made before did', async () => {
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO app_users (email, role) VALUES ($1, 'member') RETURNING id`,
      [`access-${randomUUID()}@authtest.local`],
    );
    userIds.push(rows[0]!.id);
    expect(await shopAccessFor(rows[0]!.id)).toEqual({ allShops: true, shopIds: [] });
  });
});

describe('coverage', () => {
  it('guards every table that holds entries of a shop', async () => {
    // The shop column of every table, less the ones that are not entries: a
    // session (guarded by SC051), the grants themselves, stock balances,
    // which only triggers write, and a sign-in waiting for its second step,
    // which becomes a session (and is checked as one) or nothing.
    const { rows } = await owner.query<{ table_name: string; guarded: boolean }>(
      `SELECT c.table_name,
              EXISTS (SELECT 1 FROM pg_trigger t
                       WHERE t.tgrelid = ('public.' || c.table_name)::regclass
                         AND t.tgname = c.table_name || '_shop_access') AS guarded
         FROM information_schema.columns c
         JOIN information_schema.tables tb
           ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
          AND tb.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'shop_id'
          AND c.table_name NOT IN ('sessions', 'user_shops', 'stock_balances', 'sign_in_challenges')
        ORDER BY 1`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.filter((row) => !row.guarded).map((row) => row.table_name)).toEqual([]);
  });
});
