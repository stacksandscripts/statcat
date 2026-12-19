import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { addBuyer, buyerNameFor, listBuyers } from '@/lib/revenue/buyers';
import { closeDatabase, getPool } from '@/lib/db/client';
import type { Principal } from '@/lib/auth/authorize';
import { listShops } from '@/lib/shops/shops';

/**
 * Buyers as a list that is chosen from.
 *
 * The assertion that carries the feature is normalization: two spellings of one
 * person must land on one row. Until now a buyer was created by whatever text
 * was typed into the credit form, so "Marcus", "Marcus M" and "marcus" became
 * three debtors with three balances and "who owes us money" had no correct
 * answer.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
/** The shop the migrations seed. Buyers are per shop; the other lists are shared. */
let shopId: number;
const created: number[] = [];

const member: Principal = {
  id: randomUUID(),
  email: 'member@authtest.local',
  displayName: null,
  role: 'member',
  status: 'active',
  mustChangePassword: false,
};

/** Unique per test, so a name can never collide with a previous run. */
function uniqueName(prefix = 'Buyer'): string {
  return `${prefix} ${randomUUID().slice(0, 8)}`;
}

async function track(id: number): Promise<number> {
  created.push(id);
  return id;
}

beforeAll(async () => {
  shopId = (await listShops())[0]!.id;
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  // A real account, which works in every shop as accounts made outside the
  // Accounts page do: one the database does not know works nowhere
  // (migration 0018).
  await owner.query(`INSERT INTO app_users (id, email, role) VALUES ($1, $2, 'member')`, [
    member.id,
    `buyers-${member.id}@authtest.local`,
  ]);
});

afterEach(async () => {
  if (created.length === 0) return;
  // Only ever removes buyers nothing refers to, so a debt can never be orphaned.
  await owner.query(
    `DELETE FROM buyers b
      WHERE b.id = ANY($1::bigint[])
        AND NOT EXISTS (SELECT 1 FROM deferred_sales d WHERE d.buyer_id = b.id)`,
    [created],
  );
  created.length = 0;
});

afterAll(async () => {
  // Left behind if a buyer it added is still referenced.
  await owner.query('DELETE FROM app_users WHERE id = $1', [member.id]).catch(() => undefined);
  await owner.end();
  await closeDatabase();
});

describe('addBuyer', () => {
  it('puts a new buyer on the list', async () => {
    const name = uniqueName();
    const { id, created: isNew } = await addBuyer(member, shopId, name);
    await track(id);

    expect(isNew).toBe(true);

    const client = await getPool().connect();
    try {
      expect(await buyerNameFor(client, shopId, id)).toBe(name);
    } finally {
      client.release();
    }
  });

  it('treats two spellings of one person as one buyer', async () => {
    // The whole point. Trim, collapsed whitespace and case must not create a
    // second debtor.
    const name = uniqueName('Marcus');
    const first = await addBuyer(member, shopId, name);
    await track(first.id);

    const second = await addBuyer(member, shopId, `   ${name.toUpperCase()}   `);
    expect(second.id).toBe(first.id);
    expect(second.created).toBe(false);
  });

  it('reports that a name was already on the list rather than failing', async () => {
    // Adding someone twice is a thing people do, and there is nothing wrong
    // with it — but the caller has to be able to say so truthfully.
    const name = uniqueName();
    const first = await addBuyer(member, shopId, name);
    await track(first.id);

    const again = await addBuyer(member, shopId, name);
    expect(again.created).toBe(false);
    expect(again.id).toBe(first.id);
  });

  it('stores the name as written, not as normalized', async () => {
    const name = uniqueName('Hoodbaby Cult');
    const { id } = await addBuyer(member, shopId, `  ${name}  `);
    await track(id);

    const { rows } = await owner.query<{ name: string; normalized_key: string }>(
      'SELECT name, normalized_key FROM buyers WHERE id = $1',
      [id],
    );
    expect(rows[0]!.name).toBe(name);
    expect(rows[0]!.normalized_key).toBe(name.toLowerCase());
  });
});

describe('listBuyers', () => {
  it('includes an active buyer', async () => {
    const name = uniqueName();
    const { id } = await addBuyer(member, shopId, name);
    await track(id);

    expect((await listBuyers(shopId)).some((b) => b.id === id)).toBe(true);
  });

  it('leaves a retired buyer out of the list', async () => {
    // Nothing sets is_active today, so this guards the day retirement lands
    // rather than describing current behaviour.
    const { id } = await addBuyer(member, shopId, uniqueName());
    await track(id);
    await owner.query('UPDATE buyers SET is_active = false WHERE id = $1', [id]);

    expect((await listBuyers(shopId)).some((b) => b.id === id)).toBe(false);
  });

  it('orders by name, ignoring case', async () => {
    const stamp = randomUUID().slice(0, 6);
    for (const n of [`zeta ${stamp}`, `Alpha ${stamp}`, `mid ${stamp}`]) {
      await track((await addBuyer(member, shopId, n)).id);
    }

    const mine = (await listBuyers(shopId))
      .filter((b) => b.name.includes(stamp))
      .map((b) => b.name.toLowerCase());
    expect(mine).toEqual([...mine].sort());
  });
});

describe('buyerNameFor', () => {
  it('refuses an id that does not exist', async () => {
    const client = await getPool().connect();
    try {
      await expect(buyerNameFor(client, shopId, 2_000_000_000)).rejects.toThrow(
        "That buyer is not on this shop's list.",
      );
    } finally {
      client.release();
    }
  });
});

/**
 * Each shop keeps its own buyers. A buyer owes one shop, so the same name at
 * two shops is two buyers, and neither shop's list or ledger can reach the
 * other's.
 */
describe('buyers in two shops', () => {
  let otherShop: number;

  beforeAll(async () => {
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO shops (name)
       VALUES ('Buyers second shop') RETURNING id`,
    );
    otherShop = Number(rows[0]!.id);
  });

  afterAll(async () => {
    await owner.query('DELETE FROM buyers WHERE shop_id = $1', [otherShop]);
    await owner.query('DELETE FROM shops WHERE id = $1', [otherShop]);
  });

  it('gives the same name a separate buyer, and balance, in each shop', async () => {
    const name = uniqueName('Both shops');
    const here = await addBuyer(member, shopId, name);
    await track(here.id);
    const there = await addBuyer(member, otherShop, name);

    expect(there.created).toBe(true);
    expect(there.id).not.toBe(here.id);
  });

  it("lists only the shop's own buyers", async () => {
    const mine = await track((await addBuyer(member, shopId, uniqueName())).id);
    const theirs = (await addBuyer(member, otherShop, uniqueName())).id;

    const here = (await listBuyers(shopId)).map((b) => b.id);
    const there = (await listBuyers(otherShop)).map((b) => b.id);
    expect(here).toContain(mine);
    expect(here).not.toContain(theirs);
    expect(there).toContain(theirs);
    expect(there).not.toContain(mine);
  });

  it("will not name another shop's buyer on a debt", async () => {
    const theirs = (await addBuyer(member, otherShop, uniqueName())).id;
    const client = await getPool().connect();
    try {
      await expect(buyerNameFor(client, shopId, theirs)).rejects.toThrow(
        "That buyer is not on this shop's list.",
      );
    } finally {
      client.release();
    }
  });

  it('is enforced by the database, whatever the application does', async () => {
    // As the schema owner, past every application check, in a transaction
    // rolled back after: a product with stock to sell, then a sale of it to
    // the other shop's buyer.
    const theirs = (await addBuyer(member, otherShop, uniqueName())).id;
    const key = uniqueName('fk').toLowerCase();
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      const type = await client.query<{ id: string }>(
        `INSERT INTO product_types (name, normalized_key, unit_kind)
         VALUES ($1, $1, 'count') RETURNING id`,
        [key],
      );
      const size = await client.query<{ id: string }>(
        'SELECT id FROM product_sizes WHERE product_type_id = $1',
        [type.rows[0]!.id],
      );
      const brand = await client.query<{ id: string }>(
        'INSERT INTO brands (name, normalized_key) VALUES ($1, $1) RETURNING id',
        [key],
      );
      const variety = await client.query<{ id: string }>(
        'INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, $1) RETURNING id',
        [key],
      );
      const product = await client.query<{ id: string }>(
        `INSERT INTO products (product_type_id, brand_id, variety_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [type.rows[0]!.id, brand.rows[0]!.id, variety.rows[0]!.id],
      );
      await client.query(
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount)
         VALUES ($1, '2151-01-01', $2, 'receipt', 5)`,
        [shopId, product.rows[0]!.id],
      );
      await expect(
        client.query(
          `INSERT INTO deferred_sales
             (shop_id, business_date, buyer_id, product_id, size_id, quantity, unit_price_cents)
           VALUES ($1, '2151-01-01', $2, $3, $4, 1, 100)`,
          [shopId, theirs, product.rows[0]!.id, size.rows[0]!.id],
        ),
      ).rejects.toMatchObject({ constraint: 'deferred_sales_buyer_same_shop_fk' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
