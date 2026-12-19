import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { endPool } from '@/lib/db/end-pool';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { resetServerEnvCache } from '@/lib/env';
import {
  addLine,
  addShop,
  listManagedShops,
  moveLine,
  reactivateShop,
  renameLine,
  retireShop,
  setLineActive,
  ShopRefusedError,
  updateShop,
} from '@/lib/shops/manage';
import { listShops } from '@/lib/shops/shops';
import { listRevenueLines } from '@/lib/revenue/lines';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addCashLoan,
  correctCounterRevenue,
  recordCounterRevenue,
  voidRow,
  writeOffCashLoan,
} from '@/lib/revenue/mutations';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addProduct, adjustStock, receiveStock, transferStock } from '@/lib/revenue/products';
import { testType } from './products';

/**
 * Shops as rows the owner manages: adding, renaming,
 * recolouring and retiring shops, and adding, renaming, reordering and
 * retiring their counter lines.
 *
 * "The last shop trading" is a fact about every shop in the database, and the
 * shared test database holds the fixture business's, so this builds its own
 * scratch database, as business-settings.test.ts does. The code under test
 * connects to it as the application role.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_shops_test';

let admin: Pool;
let db: Pool;
let owner: Principal;
let administrator: Principal;
let member: Principal;

function scratch(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${SCRATCH}`;
  return parsed.toString();
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `shops-${role}@authtest.local`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ShopRefusedError);
  return (error as ShopRefusedError).reason;
}

async function shop(id: number) {
  const found = (await listManagedShops()).find((each) => each.id === id);
  if (!found) throw new Error(`No shop ${id}`);
  return found;
}

async function line(id: number) {
  for (const each of await listManagedShops()) {
    const found = each.lines.find((candidate) => candidate.id === id);
    if (found) return found;
  }
  throw new Error(`No line ${id}`);
}

function counter(businessDate: string, amountCents: number) {
  return { businessDate, amountCents, notes: null, idempotencyKey: randomUUID() };
}

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  db = new Pool({ connectionString: scratch(OWNER_URL), max: 4 });
  await migrate(drizzle(db), { migrationsFolder: 'drizzle' });

  process.env.DATABASE_URL = scratch(APP_URL);
  resetServerEnvCache();

  owner = await makeUser('owner');
  administrator = await makeUser('admin');
  member = await makeUser('member');
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  process.env.DATABASE_URL = APP_URL;
  resetServerEnvCache();
  if (db) await endPool(db);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin?.end();
});

describe('adding and renaming shops', () => {
  it('adds shops, each in the first colour no trading shop wears', async () => {
    const first = await addShop(owner, '  Quay  Street ');
    const second = await addShop(owner, 'Mill Lane');
    expect(await shop(first)).toMatchObject({ name: 'Quay Street', tone: 1, retired: false });
    expect(await shop(second)).toMatchObject({ name: 'Mill Lane', tone: 2, retired: false });
  });

  it('refuses a second shop of the same name, in any case', async () => {
    expect(await refusal(addShop(owner, 'MILL LANE'))).toBe('shop_name_taken');
  });

  it('is the owner’s alone, in the database as well as the app', async () => {
    for (const who of [administrator, member]) {
      expect(await refusal(addShop(who, `By ${who.role}`))).toBe('owner_only');
    }
    const [first] = await listManagedShops();
    expect(
      await refusal(
        updateShop(administrator, first!.id, first!.version, {
          name: 'Renamed',
          tone: 3,
        }),
      ),
    ).toBe('owner_only');
    expect(await refusal(retireShop(administrator, first!.id, first!.version))).toBe('owner_only');
  });

  it('renames and recolours a shop, refusing a form opened before another save', async () => {
    const id = await addShop(owner, 'Old Name');
    const opened = (await shop(id)).version;
    await updateShop(owner, id, opened, { name: 'New Name', tone: 7 });
    expect(await shop(id)).toMatchObject({ name: 'New Name', tone: 7 });
    expect(await refusal(updateShop(owner, id, opened, { name: 'Lost', tone: 7 }))).toBe('stale');
    // The audit trail names who did it.
    const { rows } = await db.query<{ actor_id: string }>(
      `SELECT actor_id::text FROM revenue_audit
        WHERE table_name = 'shops' AND row_id = $1 AND operation = 'UPDATE'`,
      [id],
    );
    expect(rows.map((row) => row.actor_id)).toEqual([owner.id]);
  });
});

describe('retiring a shop', () => {
  let open: number;
  let closing: number;
  let dayId: number;

  beforeAll(async () => {
    open = await addShop(owner, 'Stays Open');
    closing = await addShop(owner, 'Closing Down');
    dayId = await recordCounterRevenue(member, closing, counter('2026-03-02', 120_00));
  });

  it('keeps the shop and its history, and lists it as retired', async () => {
    await retireShop(owner, closing, (await shop(closing)).version);
    expect(await shop(closing)).toMatchObject({ retired: true, daysRecorded: 1 });
    expect((await listShops()).find((each) => each.id === closing)?.retired).toBe(true);
    const { rows } = await db.query<{ retired_by: string }>(
      'SELECT retired_by::text FROM shops WHERE id = $1',
      [closing],
    );
    expect(rows[0]!.retired_by).toBe(owner.id);
  });

  it('refuses a new entry there, whoever records it', async () => {
    const error = await recordCounterRevenue(owner, closing, counter('2026-03-03', 50_00)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(LedgerRefusalError);
    expect((error as LedgerRefusalError).reason).toBe('shop_retired');

    await expect(addBuyer(member, closing, 'New Buyer')).rejects.toMatchObject({
      reason: 'shop_retired',
    });
    expect(await refusal(addLine(owner, closing, 'Till'))).toBe('shop_retired');
  });

  it('still lets its entries be corrected and voided', async () => {
    const version = async () =>
      (
        await db.query<{ version: number }>('SELECT version FROM daily_revenue WHERE id = $1', [
          dayId,
        ])
      ).rows[0]!.version;
    await correctCounterRevenue(
      administrator,
      closing,
      dayId,
      await version(),
      125_00,
      null,
      '2026-03-02',
      [],
      'Miscounted the till',
    );
    await voidRow(
      administrator,
      closing,
      'daily_revenue',
      dayId,
      await version(),
      'Entered twice',
      '2026-03-02',
    );
    const { rows } = await db.query<{ amount_cents: number; voided: boolean }>(
      'SELECT amount_cents::int, voided_at IS NOT NULL AS voided FROM daily_revenue WHERE id = $1',
      [dayId],
    );
    expect(rows[0]).toEqual({ amount_cents: 125_00, voided: true });
  });

  it('sends the sessions working in it to choose a shop again', async () => {
    await reactivateShop(owner, closing, (await shop(closing)).version);
    await db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at, shop_id)
       VALUES ($1, $2, now() + interval '1 hour', now() + interval '1 day', $3)`,
      [randomUUID(), member.id, closing],
    );
    await retireShop(owner, closing, (await shop(closing)).version);
    const { rows } = await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM sessions WHERE shop_id = $1',
      [closing],
    );
    expect(rows[0]!.count).toBe(0);
  });

  it('lets a reactivated shop trade again', async () => {
    await reactivateShop(owner, closing, (await shop(closing)).version);
    expect(await shop(closing)).toMatchObject({ retired: false });
    await recordCounterRevenue(member, closing, counter('2026-03-04', 80_00));
  });

  it('is refused while the shop holds stock, until it is moved or counted down (SC049)', async () => {
    const soap = await testType(administrator, 'count', 'Retire Soap');
    const stock = (shopId: number, amount: string) => ({
      businessDate: '2026-03-05',
      productId: 0,
      variantId: null,
      amount,
      costCents: null,
      notes: 'Closing the shop',
      idempotencyKey: randomUUID(),
      shopId,
    });
    const products: number[] = [];
    for (const name of ['Moved Bar', 'Counted Bar']) {
      const { id } = await addProduct(member, {
        typeId: soap.id,
        brandName: 'Retire Brand',
        varietyName: name,
        costCents: null,
      });
      products.push(id);
      await receiveStock(member, closing, { ...stock(closing, '3'), productId: id });
    }
    expect(await refusal(retireShop(owner, closing, (await shop(closing)).version))).toBe(
      'holds_stock',
    );
    expect(await shop(closing)).toMatchObject({ retired: false });

    // One product moved to another shop: the other still holds it here.
    await transferStock(member, closing, {
      ...stock(closing, '3'),
      productId: products[0]!,
      toShopId: open,
    });
    expect(await refusal(retireShop(owner, closing, (await shop(closing)).version))).toBe(
      'holds_stock',
    );
    // The other counted down to nothing: the shop holds none, and retires.
    await adjustStock(member, closing, {
      ...stock(closing, '-3'),
      productId: products[1]!,
      reason: 'count',
    });
    await retireShop(owner, closing, (await shop(closing)).version);
    expect(await shop(closing)).toMatchObject({ retired: true });
    await reactivateShop(owner, closing, (await shop(closing)).version);
    // Left with nothing, so the shop it went to can be retired below.
    await adjustStock(member, open, {
      ...stock(open, '-3'),
      productId: products[0]!,
      reason: 'count',
    });
  });

  it('never retires the last shop still trading', async () => {
    const all = await listManagedShops();
    const trading = all.filter((each) => !each.retired);
    for (const each of trading.slice(1)) await retireShop(owner, each.id, each.version);
    const last = trading[0]!;
    expect(await refusal(retireShop(owner, last.id, (await shop(last.id)).version))).toBe(
      'last_shop',
    );
    for (const each of trading.slice(1)) {
      await reactivateShop(owner, each.id, (await shop(each.id)).version);
    }
    expect(open).toBeGreaterThan(0);
  });

  it('never retires both of the last two, even at the same moment', async () => {
    const all = await listManagedShops();
    const trading = all.filter((each) => !each.retired);
    for (const each of trading.slice(2)) await retireShop(owner, each.id, each.version);
    const [a, b] = trading as [(typeof trading)[0], (typeof trading)[0]];
    const results = await Promise.allSettled([
      retireShop(owner, a.id, a.version),
      retireShop(owner, b.id, b.version),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((result) => result.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ reason: 'last_shop' });
    expect((await listManagedShops()).filter((each) => !each.retired)).toHaveLength(1);
    for (const each of await listManagedShops()) {
      if (each.retired) await reactivateShop(owner, each.id, each.version);
    }
  });

  it('gives a new shop the colour a retired one has stopped wearing', async () => {
    const before = await listManagedShops();
    const worn = new Set(before.filter((each) => !each.retired).map((each) => each.tone));
    const free = [1, 2, 3, 4, 5, 6, 7, 8].find((tone) => !worn.has(tone))!;
    const id = await addShop(owner, `Colour ${randomUUID().slice(0, 4)}`);
    expect((await shop(id)).tone).toBe(free);
  });
});

describe('counter lines', () => {
  let shopId: number;
  let first: number;
  let second: number;
  let third: number;

  beforeAll(async () => {
    shopId = await addShop(owner, 'Lined Shop');
    first = await addLine(owner, shopId, 'Window');
    second = await addLine(owner, shopId, 'Floor');
    third = await addLine(owner, shopId, 'Online');
  });

  it('adds lines in order, refusing a repeated name', async () => {
    expect((await listRevenueLines(shopId)).map((each) => each.name)).toEqual([
      'Window',
      'Floor',
      'Online',
    ]);
    expect(await refusal(addLine(owner, shopId, ' window '))).toBe('line_name_taken');
  });

  it('is the owner’s alone', async () => {
    expect(await refusal(addLine(administrator, shopId, 'Kiosk'))).toBe('owner_only');
    const opened = await line(first);
    expect(await refusal(renameLine(administrator, first, opened.version, 'Front'))).toBe(
      'owner_only',
    );
  });

  it('moves a line earlier or later, and not past either end', async () => {
    await moveLine(owner, third, 'up');
    await moveLine(owner, first, 'up');
    expect((await listRevenueLines(shopId)).map((each) => each.id)).toEqual([first, third, second]);
    await moveLine(owner, first, 'down');
    expect((await listRevenueLines(shopId)).map((each) => each.id)).toEqual([third, first, second]);
  });

  it('renames a line, and the days that used it show the new name', async () => {
    await renameLine(owner, first, (await line(first)).version, 'Front Window');
    expect((await listRevenueLines(shopId)).find((each) => each.id === first)?.name).toBe(
      'Front Window',
    );
  });

  it('keeps a retired line on the days that used it, and asks for it on no new day', async () => {
    const day = await recordCounterRevenue(member, shopId, counter('2026-04-01', 60_00), [
      { lineId: third, amountCents: 10_00 },
      { lineId: first, amountCents: 20_00 },
      { lineId: second, amountCents: 30_00 },
    ]);
    await setLineActive(owner, third, (await line(third)).version, false);

    expect((await listRevenueLines(shopId)).map((each) => each.id)).toEqual([first, second]);
    const onTheDay = await listRevenueLines(shopId, { from: '2026-04-01', to: '2026-04-01' });
    expect(onTheDay.map((each) => each.id)).toEqual([third, first, second]);
    const dayAfter = await listRevenueLines(shopId, { from: '2026-04-02', to: '2026-04-02' });
    expect(dayAfter.map((each) => each.id)).toEqual([first, second]);

    // A new day is counted in the trading lines only.
    await recordCounterRevenue(member, shopId, counter('2026-04-02', 50_00), [
      { lineId: first, amountCents: 20_00 },
      { lineId: second, amountCents: 30_00 },
    ]);

    // The old day can still be corrected with all three.
    const { rows } = await db.query<{ version: number }>(
      'SELECT version FROM daily_revenue WHERE id = $1',
      [day],
    );
    await correctCounterRevenue(
      administrator,
      shopId,
      day,
      rows[0]!.version,
      65_00,
      null,
      '2026-04-01',
      [
        { lineId: third, amountCents: 15_00 },
        { lineId: first, amountCents: 20_00 },
        { lineId: second, amountCents: 30_00 },
      ],
      'Online was short',
    );

    await setLineActive(owner, third, (await line(third)).version, true);
    expect((await listRevenueLines(shopId)).map((each) => each.id)).toContain(third);
  });
});

describe('the bad-debt category', () => {
  it('is found by its flag, so the owner may rename it', async () => {
    await db.query(
      `UPDATE expense_categories SET name = 'Unrecovered loans', normalized_key = 'unrecovered loans'
        WHERE system_key = 'bad_debt'`,
    );
    const shopId = await addShop(owner, 'Lending Shop');
    const buyer = await addBuyer(administrator, shopId, 'Borrower');
    const loan = await addCashLoan(administrator, shopId, {
      businessDate: '2026-05-01',
      buyerId: buyer.id,
      principalCents: 40_00,
      interestCents: 0,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const lost = await writeOffCashLoan(administrator, shopId, loan, 1, 'Gone', '2026-05-09');
    expect(lost).toBe(40_00);
    const { rows } = await db.query<{ name: string }>(
      `SELECT c.name FROM expenses e JOIN expense_categories c ON c.id = e.category_id
        WHERE e.cash_loan_id = $1`,
      [loan],
    );
    expect(rows[0]!.name).toBe('Unrecovered loans');
  });

  it('keeps its flag: the app can neither move it nor give another category one', async () => {
    const app = new Pool({ connectionString: scratch(APP_URL), max: 1 });
    try {
      await expect(
        app.query(`UPDATE expense_categories SET system_key = NULL WHERE system_key = 'bad_debt'`),
      ).rejects.toMatchObject({ code: 'SC030' });
      await expect(
        app.query(
          `INSERT INTO expense_categories (name, normalized_key, system_key)
           VALUES ('Fake', 'fake', 'bad_debt')`,
        ),
      ).rejects.toMatchObject({ code: 'SC030' });
    } finally {
      await app.end();
    }
  });
});
