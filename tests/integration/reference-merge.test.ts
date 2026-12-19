import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  createReferenceRow,
  listReferenceRows,
  mergeReferenceRows,
  MergeIntoSelfError,
  NameTakenError,
  ProductMergeConflictError,
  renameReferenceRow,
  retireReferenceRow,
} from '@/lib/revenue/reference-data';
import { ConcurrentEditError } from '@/lib/revenue/errors';
import { addBuyer } from '@/lib/revenue/buyers';
import { addProduct } from '@/lib/revenue/products';
import { normalizeKey } from '@/lib/normalize';
import { closeDatabase } from '@/lib/db/client';
import type { Principal } from '@/lib/auth/authorize';
import { listShops } from '@/lib/shops/shops';
import { stockedProduct, testType, type TestType } from './products';
import { deleteUnreferencedLookups } from './cleanup';

/** The weight type the tests sell from, with its QP, HP and LB sizes. */
let coffee: TestType;

/**
 * Merging and renaming the lists everything else points at.
 *
 * The assertion that carries the feature is that a merge moves *every*
 * referencing row. A missed foreign key leaves debts pointing at a buyer who
 * has been retired — invisible, because the retired row still exists and still
 * resolves.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
/** The shop the migrations seed. Buyers are per shop; the other lists are shared. */
let shopId: number;
const buyers: number[] = [];
const brands: number[] = [];
const strains: number[] = [];

const actor: Principal = {
  id: randomUUID(),
  email: 'member@authtest.local',
  displayName: null,
  role: 'member',
  status: 'active',
  mustChangePassword: false,
};

async function makeBuyer(prefix = 'Merge'): Promise<{ id: number; name: string; version: number }> {
  const name = `${prefix} ${randomUUID().slice(0, 8)}`;
  const { rows } = await owner.query<{ id: number; version: number }>(
    `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ((SELECT min(id) FROM shops), $1, lower($1)) RETURNING id, version`,
    [name],
  );
  buyers.push(rows[0]!.id);
  return { id: rows[0]!.id, name, version: rows[0]!.version };
}

/** A debt against a buyer, so a merge has something to repoint. */
async function debtFor(buyerId: number): Promise<number> {
  // The buyer's own shop: a debt is refused against another shop's buyer, and
  // an unordered "any shop" stopped meaning the first once there were two.
  const shop = await owner.query<{ id: number }>('SELECT shop_id AS id FROM buyers WHERE id = $1', [
    buyerId,
  ]);
  // A sale names a product with stock; its brand and name
  // are cleared after each test with the rest.
  const productId = await stockedProduct(
    writer,
    shop.rows[0]!.id,
    '2151-01-01',
    `RefBrand ${randomUUID().slice(0, 8)}`,
    `RefStrain ${randomUUID().slice(0, 8)}`,
    '448',
  );
  const made = await owner.query<{ brand_id: number; variety_id: number }>(
    'SELECT brand_id::int, variety_id::int FROM products WHERE id = $1',
    [productId],
  );
  brands.push(made.rows[0]!.brand_id);
  strains.push(made.rows[0]!.variety_id);
  const { rows } = await owner.query<{ id: number }>(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, product_id, size_id, quantity, unit_price_cents)
     VALUES ($1, '2151-01-01', $2, $3, $4, 1, 100000)
     RETURNING id`,
    [shop.rows[0]!.id, buyerId, productId, coffee.sizes.lb],
  );
  return rows[0]!.id;
}

/** A real user, for the one test whose entry records who made it. */
let writer: Principal;

beforeAll(async () => {
  shopId = (await listShops())[0]!.id;
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const email = `merge-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'member', 'active') RETURNING id`,
    [email],
  );
  writer = { ...actor, id: rows[0]!.id, email };
  // The actor merging is a real account too, in every shop: one the database
  // does not know works nowhere (migration 0018).
  await owner.query(`INSERT INTO app_users (id, email, role) VALUES ($1, $2, 'member')`, [
    actor.id,
    `merge-actor-${actor.id}@authtest.local`,
  ]);
  coffee = await testType(writer);
});

afterEach(async () => {
  if (buyers.length + brands.length + strains.length === 0) return;
  await owner.query('ALTER TABLE deferred_sales DISABLE TRIGGER deferred_sales_no_delete');
  try {
    await owner.query(
      'DELETE FROM deferred_sales WHERE brand_id = ANY($1::bigint[]) OR variety_id = ANY($2::bigint[])',
      [brands, strains],
    );
  } finally {
    await owner.query('ALTER TABLE deferred_sales ENABLE TRIGGER deferred_sales_no_delete');
  }
  await owner.query('ALTER TABLE deferred_sales DISABLE TRIGGER deferred_sales_no_delete');
  try {
    await owner.query('DELETE FROM deferred_sales WHERE buyer_id = ANY($1::bigint[])', [buyers]);
  } finally {
    await owner.query('ALTER TABLE deferred_sales ENABLE TRIGGER deferred_sales_no_delete');
  }
  // Their stock, then the products of these brands and names, before the names.
  await owner.query('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_delete');
  try {
    await owner.query(
      `DELETE FROM stock_movements m USING products p
        WHERE p.id = m.product_id
          AND (p.brand_id = ANY($1::bigint[]) OR p.variety_id = ANY($2::bigint[]))`,
      [brands, strains],
    );
  } finally {
    await owner.query('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_delete');
  }
  await owner.query('ALTER TABLE products DISABLE TRIGGER products_no_delete');
  try {
    await owner.query(
      'DELETE FROM products WHERE brand_id = ANY($1::bigint[]) OR variety_id = ANY($2::bigint[])',
      [brands, strains],
    );
  } finally {
    await owner.query('ALTER TABLE products ENABLE TRIGGER products_no_delete');
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  try {
    await owner.query(
      `DELETE FROM revenue_audit WHERE table_name = 'products'
         AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id::text = row_id)`,
    );
    await owner.query(
      `DELETE FROM revenue_audit WHERE table_name = 'stock_movements'
         AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.id::text = row_id)`,
    );
    await owner.query(
      `DELETE FROM revenue_audit WHERE table_name = 'buyers' AND row_id = ANY($1::text[])`,
      [buyers.map(String)],
    );
  } finally {
    await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  }
  // One statement per table: a merged row points at the one it went into.
  await owner.query('DELETE FROM buyers WHERE id = ANY($1::bigint[])', [buyers]);
  await owner.query('DELETE FROM brands WHERE id = ANY($1::bigint[])', [brands]);
  await owner.query('DELETE FROM varieties WHERE id = ANY($1::bigint[])', [strains]);
  buyers.length = 0;
  brands.length = 0;
  strains.length = 0;
});

afterAll(async () => {
  // The product type the debts were sold from names the writer as its maker.
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM app_users WHERE id = $1', [writer.id]);
  await owner.query('DELETE FROM app_users WHERE id = $1', [actor.id]).catch(() => undefined);
  await owner.end();
  await closeDatabase();
});

describe('adding', () => {
  it('records who added it', async () => {
    // The assertion whose absence let an unattributed write through: a create
    // made on a plain pool connection writes a null actor, which is this
    // schema's signal that a change did not come through the dashboard at all.
    const name = `Added ${randomUUID().slice(0, 8)}`;
    const { id, created } = await createReferenceRow(actor, 'buyer', shopId, name);
    buyers.push(id);
    expect(created).toBe(true);

    const { rows } = await owner.query<{ actor_id: string | null }>(
      `SELECT actor_id FROM revenue_audit
        WHERE table_name = 'buyers' AND row_id = $1 AND operation = 'INSERT'
        ORDER BY id DESC LIMIT 1`,
      [String(id)],
    );
    expect(rows[0]!.actor_id).toBe(actor.id);
  });

  it('reports a name already on the list rather than failing', async () => {
    const existing = await makeBuyer();
    const again = await createReferenceRow(actor, 'buyer', shopId, existing.name.toUpperCase());
    expect(again.created).toBe(false);
    expect(again.id).toBe(existing.id);
  });
});

describe('renaming', () => {
  it('changes the name and recomputes the key that decides identity', async () => {
    const { id, version } = await makeBuyer();
    const renamed = `Renamed ${randomUUID().slice(0, 8)}`;
    await renameReferenceRow(actor, 'buyer', shopId, id, renamed, version);

    const { rows } = await owner.query<{ name: string; normalized_key: string; version: number }>(
      'SELECT name, normalized_key, version FROM buyers WHERE id = $1',
      [id],
    );
    expect(rows[0]!.name).toBe(renamed);
    expect(rows[0]!.normalized_key).toBe(renamed.toLowerCase());
    expect(rows[0]!.version).toBe(version + 1);
  });

  it('refuses a stale version rather than overwriting', async () => {
    const { id, version } = await makeBuyer();
    await renameReferenceRow(
      actor,
      'buyer',
      shopId,
      id,
      `First ${randomUUID().slice(0, 8)}`,
      version,
    );

    await expect(
      renameReferenceRow(actor, 'buyer', shopId, id, 'Second', version),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it('says to merge when the name is already taken', async () => {
    // The useful answer. A collision means two rows are the same person, and
    // renaming one onto the other is not what resolves that.
    const first = await makeBuyer();
    const second = await makeBuyer();

    await expect(
      renameReferenceRow(actor, 'buyer', shopId, second.id, first.name, second.version),
    ).rejects.toBeInstanceOf(NameTakenError);
  });
});

describe('merging', () => {
  it('repoints every referencing row and retires the absorbed one', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    const debt = await debtFor(source.id);

    const result = await mergeReferenceRows(
      actor,
      'buyer',
      shopId,
      source.id,
      target.id,
      source.version,
    );

    expect(result.total).toBe(1);
    expect(result.moved.deferred_sales).toBe(1);

    const moved = await owner.query<{ buyer_id: number }>(
      'SELECT buyer_id FROM deferred_sales WHERE id = $1',
      [debt],
    );
    expect(moved.rows[0]!.buyer_id).toBe(target.id);

    const absorbed = await owner.query<{ is_active: boolean }>(
      'SELECT is_active FROM buyers WHERE id = $1',
      [source.id],
    );
    // Retired, not deleted: the audit trail still has to resolve this id.
    expect(absorbed.rows[0]!.is_active).toBe(false);
  });

  it('leaves nothing pointing at the absorbed row', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    await debtFor(source.id);
    await debtFor(source.id);

    await mergeReferenceRows(actor, 'buyer', shopId, source.id, target.id, source.version);

    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM deferred_sales WHERE buyer_id = $1',
      [source.id],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('refuses merging a row into itself', async () => {
    const { id, version } = await makeBuyer();
    await expect(
      mergeReferenceRows(actor, 'buyer', shopId, id, id, version),
    ).rejects.toBeInstanceOf(MergeIntoSelfError);
  });

  it('refuses a stale version, so a merge cannot act on what someone last saw', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    await renameReferenceRow(
      actor,
      'buyer',
      shopId,
      source.id,
      `Moved on ${randomUUID().slice(0, 8)}`,
      source.version,
    );

    await expect(
      mergeReferenceRows(actor, 'buyer', shopId, source.id, target.id, source.version),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it('writes nothing at all when it refuses', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    const debt = await debtFor(source.id);
    await renameReferenceRow(
      actor,
      'buyer',
      shopId,
      source.id,
      `Moved on ${randomUUID().slice(0, 8)}`,
      source.version,
    );

    await expect(
      mergeReferenceRows(actor, 'buyer', shopId, source.id, target.id, source.version),
    ).rejects.toBeInstanceOf(ConcurrentEditError);

    const still = await owner.query<{ buyer_id: number }>(
      'SELECT buyer_id FROM deferred_sales WHERE id = $1',
      [debt],
    );
    expect(still.rows[0]!.buyer_id).toBe(source.id);
  });
});

describe('the list', () => {
  it('counts how much each row is actually used', async () => {
    // What makes a merge decidable: absorbing a typo used once is not the same
    // decision as absorbing a name half the ledger points at.
    const { id } = await makeBuyer();
    await debtFor(id);
    await debtFor(id);

    const row = (await listReferenceRows('buyer', shopId)).find((r) => r.id === id);
    expect(row?.usageCount).toBe(2);
  });

  it('includes retired rows, which is what someone is looking for', async () => {
    const { id, version } = await makeBuyer();
    await retireReferenceRow(actor, 'buyer', shopId, id, version, false);

    const row = (await listReferenceRows('buyer', shopId)).find((r) => r.id === id);
    expect(row?.isActive).toBe(false);
  });
});

/**
 * Second review, M3: a merge that sticks.
 *
 * The absorbed row kept its name and key, and every resolver looked names up
 * by key alone, so the next person to type the old spelling got the retired
 * row back — new debts against a buyer nobody could see, and the duplicate the
 * merge had removed quietly re-forming.
 */
describe('after a merge', () => {
  async function makeNamed(
    table: 'brands' | 'varieties',
    prefix: string,
  ): Promise<{ id: number; name: string; version: number }> {
    const name = `${prefix} ${randomUUID().slice(0, 8)}`;
    const column = table === 'varieties' ? 'canonical_name' : 'name';
    const { rows } = await owner.query<{ id: number; version: number }>(
      `INSERT INTO ${table} (${column}, normalized_key) VALUES ($1, $2) RETURNING id, version`,
      [name, normalizeKey(name)],
    );
    (table === 'brands' ? brands : strains).push(rows[0]!.id);
    return { id: rows[0]!.id, name, version: rows[0]!.version };
  }

  it('answers the absorbed buyer name with the buyer that absorbed it', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    await mergeReferenceRows(actor, 'buyer', shopId, source.id, target.id, source.version);

    const again = await addBuyer(actor, shopId, source.name);
    expect(again).toEqual({ id: target.id, created: false, mergedInto: target.name });
  });

  it('still says plainly when a name is simply already there', async () => {
    const buyer = await makeBuyer();
    expect(await addBuyer(actor, shopId, buyer.name)).toEqual({ id: buyer.id, created: false });
  });

  it('does the same for the other lists', async () => {
    const source = await makeNamed('brands', 'SourceBrand');
    const target = await makeNamed('brands', 'TargetBrand');
    await mergeReferenceRows(actor, 'brand', shopId, source.id, target.id, source.version);

    const again = await createReferenceRow(actor, 'brand', shopId, source.name);
    expect(again).toEqual({ id: target.id, created: false, mergedInto: target.name });
  });

  it('resolves a new product typed with the old names to the survivors', async () => {
    const oldBrand = await makeNamed('brands', 'OldBrand');
    const newBrand = await makeNamed('brands', 'NewBrand');
    const oldStrain = await makeNamed('varieties', 'OldStrain');
    const newStrain = await makeNamed('varieties', 'NewStrain');
    await mergeReferenceRows(actor, 'brand', shopId, oldBrand.id, newBrand.id, oldBrand.version);
    await mergeReferenceRows(
      actor,
      'variety',
      shopId,
      oldStrain.id,
      newStrain.id,
      oldStrain.version,
    );

    // A new sale names a product (migration 0034); the product is where a
    // typed brand and strain are resolved now.
    const product = await addProduct(writer, {
      typeId: coffee.id,
      brandName: oldBrand.name,
      varietyName: oldStrain.name,
      costCents: null,
    });

    const { rows } = await owner.query<{ brand_id: number; variety_id: number }>(
      'SELECT brand_id, variety_id FROM products WHERE id = $1',
      [product.id],
    );
    expect(rows[0]!.brand_id).toBe(newBrand.id);
    expect(rows[0]!.variety_id).toBe(newStrain.id);
  });

  it('moves weight products with the brand they were under', async () => {
    const oldBrand = await makeNamed('brands', 'MovingBrand');
    const newBrand = await makeNamed('brands', 'KeptBrand');
    const strain = await makeNamed('varieties', 'MovingStrain');
    const product = await addProduct(writer, {
      typeId: coffee.id,
      brandName: oldBrand.name,
      varietyName: strain.name,
      costCents: null,
    });
    await mergeReferenceRows(actor, 'brand', shopId, oldBrand.id, newBrand.id, oldBrand.version);

    const { rows } = await owner.query<{ brand_id: number }>(
      'SELECT brand_id FROM products WHERE id = $1',
      [product.id],
    );
    expect(rows[0]!.brand_id).toBe(newBrand.id);
  });

  it('refuses to merge two brands that each have a product of the same strain', async () => {
    const one = await makeNamed('brands', 'ClashOne');
    const two = await makeNamed('brands', 'ClashTwo');
    const strain = await makeNamed('varieties', 'ClashStrain');
    for (const brand of [one, two]) {
      await addProduct(writer, {
        typeId: coffee.id,
        brandName: brand.name,
        varietyName: strain.name,
        costCents: null,
      });
    }

    await expect(
      mergeReferenceRows(actor, 'brand', shopId, one.id, two.id, one.version),
    ).rejects.toBeInstanceOf(ProductMergeConflictError);
    // Nothing moved: the merge is one transaction.
    const { rows } = await owner.query<{ is_active: boolean }>(
      'SELECT is_active FROM brands WHERE id = $1',
      [one.id],
    );
    expect(rows[0]!.is_active).toBe(true);
  });

  it('keeps every redirect one step, whichever order merges happen in', async () => {
    const a = await makeBuyer('A');
    const b = await makeBuyer('B');
    const c = await makeBuyer('C');
    const d = await makeBuyer('D');

    await mergeReferenceRows(actor, 'buyer', shopId, a.id, b.id, a.version);
    // Into a row that was itself merged: lands on the survivor, not on A.
    await mergeReferenceRows(actor, 'buyer', shopId, c.id, a.id, c.version);
    // The survivor goes too: everything that pointed at B follows it to D.
    const bNow = await owner.query<{ version: number }>(
      'SELECT version FROM buyers WHERE id = $1',
      [b.id],
    );
    await mergeReferenceRows(actor, 'buyer', shopId, b.id, d.id, bNow.rows[0]!.version);

    const { rows } = await owner.query<{ id: number; merged_into: number | null }>(
      'SELECT id, merged_into FROM buyers WHERE id = ANY($1::bigint[]) ORDER BY id',
      [[a.id, b.id, c.id, d.id]],
    );
    expect(rows).toEqual([
      { id: a.id, merged_into: d.id },
      { id: b.id, merged_into: d.id },
      { id: c.id, merged_into: d.id },
      { id: d.id, merged_into: null },
    ]);
  });

  it('refuses merging a row into one that was merged into it', async () => {
    const a = await makeBuyer('A');
    const b = await makeBuyer('B');
    await mergeReferenceRows(actor, 'buyer', shopId, a.id, b.id, a.version);
    const bNow = await owner.query<{ version: number }>(
      'SELECT version FROM buyers WHERE id = $1',
      [b.id],
    );
    await expect(
      mergeReferenceRows(actor, 'buyer', shopId, b.id, a.id, bNow.rows[0]!.version),
    ).rejects.toBeInstanceOf(MergeIntoSelfError);
  });

  it('lets a restored row answer to its own name again', async () => {
    const source = await makeBuyer('Source');
    const target = await makeBuyer('Target');
    await mergeReferenceRows(actor, 'buyer', shopId, source.id, target.id, source.version);

    const retired = await owner.query<{ version: number }>(
      'SELECT version FROM buyers WHERE id = $1',
      [source.id],
    );
    await retireReferenceRow(actor, 'buyer', shopId, source.id, retired.rows[0]!.version, true);

    expect(await addBuyer(actor, shopId, source.name)).toEqual({ id: source.id, created: false });
  });
});
