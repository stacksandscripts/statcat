import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addDeferredSale,
  addBulkSale,
  addPackReceipt,
  correctDeferredSale,
  correctBulkSale,
  correctPackReceipt,
  correctStockMovement,
  voidRow,
  writeOffDeferredSale,
} from '@/lib/revenue/mutations';
import {
  addProduct,
  addProductSize,
  addProductType,
  adjustStock,
  listProducts,
  listProductTypes,
  receiveStock,
  setCatalogRowActive,
  setProductActive,
  setProductCost,
} from '@/lib/revenue/products';
import { listShops } from '@/lib/shops/shops';
import { getBulkProfit } from '@/lib/reporting/bulk-profit';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';
import { weighedPrice } from '@/lib/products';

/**
 * The product catalog, its types and sizes, its stock and its cost
 * (migrations 0034 and 0001), against a real database.
 *
 * Stock is worked out, never stored, so each test reads it back through the
 * same view the pages use. Every figure here is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2160-01-01';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let boss: Principal;
/** Sold by weight in QP, HP and LB; and sold by count, each. */
let coffee: TestType;
let soap: TestType;
const userIds: string[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2160, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

/** Names unique to this run, so a product is new every time. */
const RUN = randomUUID().slice(0, 8);
let productCounter = 0;
function names(): { brandName: string; varietyName: string } {
  productCounter += 1;
  return { brandName: `Stock Brand ${RUN}`, varietyName: `Stock Name ${RUN}-${productCounter}` };
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `stock-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

async function onHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM product_stock WHERE product_id = $1',
    [productId],
  );
  return Number(rows[0]!.amount);
}

/** A new product of the coffee type, or another, with stock if given. */
async function newProduct(
  amount?: string,
  cost: number | null = null,
  type: TestType = coffee,
): Promise<number> {
  const { id } = await addProduct(cost === null ? member : boss, {
    ...names(),
    typeId: type.id,
    costCents: cost,
  });
  if (amount) await receive(id, amount);
  return id;
}

async function receive(productId: number, amount: string, by: Principal = member) {
  return receiveStock(by, shopId, {
    businessDate: nextDate(),
    productId,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

/** A coffee size by its label, or a size id as it is. */
function sizeOf(size: string | number): number {
  return typeof size === 'number' ? size : coffee.sizes[size]!;
}

async function sell(productId: number, size: string | number, quantity = 1, unitPriceCents = 1000) {
  return addBulkSale(member, shopId, {
    businessDate: nextDate(),
    productId,
    sizeId: sizeOf(size),
    quantity,
    unitPriceCents,
    idempotencyKey: randomUUID(),
  });
}

async function row(table: string, id: number) {
  const { rows } = await owner.query<{
    version: number;
    business_date: string;
    unit_cost_cents: number | null;
    brand_id: number;
    variety_id: number;
    product_id: number;
    size_label: string;
    size_amount: string;
  }>(
    `SELECT version, business_date::text, unit_cost_cents::int, brand_id::int, variety_id::int,
            product_id::int, size_label, size_amount::text
       FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
  for (const table of ['bulk_sales', 'deferred_sales', 'stock_movements', 'pack_receipts']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date >= $1`, [FROM]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date') >= $1`,
    [FROM],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  await clear();
  shopId = (await listShops())[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
  boss = await makeUser('owner');
  coffee = await testType(admin, 'weight');
  soap = await testType(admin, 'count');
});

afterAll(async () => {
  await clear();
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    // The test owner may be the only active owner in a fresh database, which
    // the last-owner rule refuses to remove; lifted as staff-pay.test.ts does.
    await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
    try {
      await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
    } finally {
      await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
    }
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('the catalog', () => {
  it('holds one product per type, brand and name, found rather than added twice', async () => {
    const pair = names();
    const first = await addProduct(member, { ...pair, typeId: coffee.id, costCents: null });
    const again = await addProduct(member, {
      typeId: coffee.id,
      brandName: ` ${pair.brandName.toUpperCase()} `,
      varietyName: pair.varietyName,
      costCents: null,
    });
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ id: first.id, created: false, brandName: first.brandName });
  });

  it('keeps cost for the owner alone', async () => {
    // A member's form has no cost field; a cost sent anyway is not kept.
    const { id } = await addProduct(member, { ...names(), typeId: coffee.id, costCents: 50_000 });
    const { rows } = await owner.query<{ cost: number | null }>(
      'SELECT cost_cents::int AS cost FROM products WHERE id = $1',
      [id],
    );
    expect(rows[0]!.cost).toBeNull();

    const listed = await listProducts({ active: false });
    expect(listed.find((p) => p.id === id)).not.toHaveProperty('costCents');

    await expect(setProductCost(admin, { id, version: 1, costCents: 50_000 })).rejects.toThrow(
      /cost:read/,
    );
  });

  it('records every product change in the audit trail', async () => {
    const id = await newProduct(undefined, 40_000);
    const { rows } = await owner.query<{ count: number }>(
      `SELECT count(*)::int FROM revenue_audit WHERE table_name = 'products' AND row_id = $1`,
      [String(id)],
    );
    // Added, then given its cost.
    expect(rows[0]!.count).toBe(2);
  });

  it('refuses to sell a retired product, and keeps it out of the list', async () => {
    const id = await newProduct('448');
    await setProductActive(member, id, 1, false);
    expect((await listProducts()).some((p) => p.id === id)).toBe(false);
    await expect(sell(id, 'qp')).rejects.toMatchObject({ reason: 'product_retired' });
  });
});

describe('stock', () => {
  it('goes up when stock is received and down when it is sold', async () => {
    const id = await newProduct('448');
    expect(await onHand(id)).toBe(448);
    await sell(id, 'hp');
    expect(await onHand(id)).toBe(224);
    await sell(id, 'qp');
    expect(await onHand(id)).toBe(112);
  });

  it('refuses a sale of more than is on hand, and writes nothing', async () => {
    const id = await newProduct('224');
    await expect(sell(id, 'qp', 3)).rejects.toMatchObject({
      name: 'LedgerRefusalError',
      reason: 'insufficient_stock',
    });
    const { rows } = await owner.query<{ count: number }>(
      'SELECT count(*)::int FROM bulk_sales WHERE product_id = $1',
      [id],
    );
    expect(rows[0]!.count).toBe(0);
    expect(await onHand(id)).toBe(224);
  });

  it('sells exactly what is on hand', async () => {
    const id = await newProduct('448');
    await sell(id, 'lb');
    expect(await onHand(id)).toBe(0);
  });

  it('puts the stock back when a sale is voided', async () => {
    const id = await newProduct('448');
    const saleId = await sell(id, 'hp');
    const sale = await row('bulk_sales', saleId);
    await voidRow(admin, shopId, 'bulk_sales', saleId, sale.version, 'Entered twice', FROM);
    expect(await onHand(id)).toBe(448);
  });

  it('follows a correction, and refuses one that takes more than there is', async () => {
    const id = await newProduct('448');
    const saleId = await sell(id, 'qp', 2);
    expect(await onHand(id)).toBe(224);

    const edit = { id: saleId, productId: id, sizeId: coffee.sizes.qp!, unitPriceCents: 1000 };
    // Down to one: a quarter pound goes back.
    await correctBulkSale(
      admin,
      shopId,
      { ...edit, version: (await row('bulk_sales', saleId)).version, quantity: 1 },
      FROM,
      'Miscounted',
    );
    expect(await onHand(id)).toBe(336);

    // Up to five would take 560 g of 448.
    await expect(
      correctBulkSale(
        admin,
        shopId,
        { ...edit, version: (await row('bulk_sales', saleId)).version, quantity: 5 },
        FROM,
        'Miscounted',
      ),
    ).rejects.toMatchObject({ reason: 'insufficient_stock' });
    expect(await onHand(id)).toBe(336);
  });

  it('moves the stock when a correction changes the product', async () => {
    const from = await newProduct('448');
    const to = await newProduct('448');
    const saleId = await sell(from, 'hp');
    await correctBulkSale(
      admin,
      shopId,
      {
        id: saleId,
        version: (await row('bulk_sales', saleId)).version,
        productId: to,
        sizeId: coffee.sizes.hp!,
        quantity: 1,
        unitPriceCents: 1000,
      },
      FROM,
      'Wrong product',
    );
    expect(await onHand(from)).toBe(448);
    expect(await onHand(to)).toBe(224);
  });

  it('draws credit sales from the same stock, and a write-off does not put it back', async () => {
    const id = await newProduct('448');
    const buyerId = (await addBuyer(member, shopId, `Stock Buyer ${RUN}`)).id;
    const credit = () =>
      addDeferredSale(member, shopId, {
        businessDate: nextDate(),
        buyerId,
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: 1,
        unitPriceCents: 1000,
        dueDate: null,
        notes: null,
        idempotencyKey: randomUUID(),
      });
    const voided = await credit();
    const writtenOff = await credit();
    expect(await onHand(id)).toBe(224);

    await voidRow(
      admin,
      shopId,
      'deferred_sales',
      voided,
      (await row('deferred_sales', voided)).version,
      'Never left',
      FROM,
    );
    expect(await onHand(id)).toBe(336);

    // Written off: the goods did leave, only the debt is given up.
    await writeOffDeferredSale(
      admin,
      shopId,
      writtenOff,
      (await row('deferred_sales', writtenOff)).version,
      'Not paying',
      FROM,
    );
    expect(await onHand(id)).toBe(336);

    await expect(
      correctDeferredSale(
        admin,
        shopId,
        {
          id: voided,
          version: (await row('deferred_sales', voided)).version,
          businessDate: (await row('deferred_sales', voided)).business_date,
          buyerId,
          productId: id,
          sizeId: coffee.sizes.lb!,
          quantity: 1,
          unitPriceCents: 1000,
          dueDate: null,
          notes: null,
        },
        'Voided rows stay voided',
      ),
    ).rejects.toThrow();
  });

  it('refuses to void a receipt whose stock has been sold', async () => {
    const id = await newProduct();
    const receipt = await receive(id, '448');
    await sell(id, 'hp');
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM stock_movements WHERE id = $1',
      [receipt],
    );
    await expect(
      voidRow(admin, shopId, 'stock_movements', receipt, rows[0]!.version, 'Wrong', FROM),
    ).rejects.toMatchObject({ reason: 'insufficient_stock' });

    // Corrected down to what is left is fine; below it is not.
    await expect(
      correctStockMovement(
        admin,
        shopId,
        { id: receipt, version: rows[0]!.version, amount: '200', notes: null },
        FROM,
        'Short delivery',
      ),
    ).rejects.toMatchObject({ reason: 'insufficient_stock' });
    await correctStockMovement(
      admin,
      shopId,
      { id: receipt, version: rows[0]!.version, amount: '224', notes: null },
      FROM,
      'Short delivery',
    );
    expect(await onHand(id)).toBe(0);
  });

  it('adjusts a count up or down, but never below zero', async () => {
    const id = await newProduct('448');
    const adjust = (amount: string) =>
      adjustStock(member, shopId, {
        businessDate: nextDate(),
        productId: id,
        amount,
        reason: 'count',
        notes: 'Recount',
        idempotencyKey: randomUUID(),
      });
    await adjust('-48');
    expect(await onHand(id)).toBe(400);
    await adjust('12.5');
    expect(await onHand(id)).toBe(412.5);
    await expect(adjust('-413')).rejects.toMatchObject({ reason: 'insufficient_stock' });

    // And the database will not take one without a reason, whatever the form does.
    await expect(
      owner.query(
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, reason)
         VALUES ($1, $2, $3, 'adjustment', -1, 'damaged')`,
        [shopId, nextDate(), id],
      ),
    ).rejects.toMatchObject({ constraint: 'stock_movements_adjustment_reason' });
    // Nor one that does not say why by its kind (migration 0030, SC067).
    await expect(
      owner.query(
        `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, notes)
         VALUES ($1, $2, $3, 'adjustment', -1, 'Invented')`,
        [shopId, nextDate(), id],
      ),
    ).rejects.toMatchObject({ code: 'SC067' });
  });

  it('lets only one of two sales of the last pound through', async () => {
    const id = await newProduct('448');
    const results = await Promise.allSettled([sell(id, 'lb'), sell(id, 'lb')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { reason: 'insufficient_stock' },
    });
    expect(await onHand(id)).toBe(0);
  });
});

describe('cost and profit', () => {
  it("copies one unit's cost onto a sale, and a later cost change leaves it alone", async () => {
    // Invented cost: 1,000.00 a pound.
    const id = await newProduct('448', 100_000);
    const saleId = await sell(id, 'qp');
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBe(25_000);

    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM products WHERE id = $1',
      [id],
    );
    await setProductCost(boss, { id, version: rows[0]!.version, costCents: 120_000 });
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBe(25_000);

    // Re-weighed by a correction, it takes the cost of what it now says was sold.
    await correctBulkSale(
      admin,
      shopId,
      {
        id: saleId,
        version: (await row('bulk_sales', saleId)).version,
        productId: id,
        sizeId: coffee.sizes.hp!,
        quantity: 1,
        unitPriceCents: 1000,
      },
      FROM,
      'Was a half',
    );
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBe(60_000);
  });

  it('costs earlier sales when a product is first given a cost', async () => {
    // Added mid-sale by staff, who do not know the cost.
    const id = await newProduct('448');
    const saleId = await sell(id, 'qp');
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBeNull();

    await setProductCost(boss, { id, version: 1, costCents: 80_000 });
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBe(20_000);
  });

  it('takes the cost of a delivery the owner receives with one', async () => {
    const id = await newProduct();
    await receiveStock(boss, shopId, {
      businessDate: nextDate(),
      productId: id,
      amount: '448',
      costCents: 90_000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const listed = await listProducts({ withCost: true });
    expect(listed.find((p) => p.id === id)?.costCents).toBe(90_000);

    // Anyone else's cost is not kept, on the product or the receipt.
    const before = await owner.query<{ cost: number }>(
      'SELECT cost_cents::int AS cost FROM products WHERE id = $1',
      [id],
    );
    await receiveStock(member, shopId, {
      businessDate: nextDate(),
      productId: id,
      amount: '448',
      costCents: 1,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const after = await owner.query<{ cost: number }>(
      'SELECT cost_cents::int AS cost FROM products WHERE id = $1',
      [id],
    );
    expect(after.rows[0]!.cost).toBe(before.rows[0]!.cost);
  });
});

describe('profit over a range', () => {
  it('is price less cost, leaving out sales with no cost', async () => {
    const from = nextDate();
    const costed = await newProduct('448', 100_000);
    const uncosted = await newProduct('448');
    await sell(costed, 'qp', 1, 30_000); // costs 250.00, sold for 300.00
    await sell(costed, 'qp', 1, 20_000); // sold at a loss of 50.00
    await sell(uncosted, 'qp', 1, 99_999);
    const to = nextDate();

    expect(await getBulkProfit(shopId, from, to)).toEqual({
      costedRevenueCents: 50_000,
      costCents: 50_000,
      profitCents: 0,
      uncostedSales: 1,
    });
  });
});

describe('what a sale was of', () => {
  it('takes its brand, name and size from the product and size, whatever it is given', async () => {
    const id = await newProduct('448');
    const other = await addProduct(member, { ...names(), typeId: coffee.id, costCents: null });
    const { rows: product } = await owner.query<{ brand_id: number; variety_id: number }>(
      'SELECT brand_id::int, variety_id::int FROM products WHERE id = $1',
      [id],
    );
    const { rows: wrong } = await owner.query<{ variety_id: number }>(
      'SELECT variety_id::int FROM products WHERE id = $1',
      [other.id],
    );
    const { rows } = await owner.query<{
      brand_id: number;
      variety_id: number;
      size_label: string;
      size_amount: string;
    }>(
      `INSERT INTO bulk_sales
         (shop_id, business_date, product_id, variety_id, size_id, size_label, size_amount,
          quantity, unit_price_cents)
       VALUES ($1, $2, $3, $4, $5, 'LB', 448, 1, 100)
       RETURNING brand_id::int, variety_id::int, size_label, size_amount::text`,
      [shopId, nextDate(), id, wrong[0]!.variety_id, coffee.sizes.qp],
    );
    expect(rows[0]).toMatchObject({ ...product[0], size_label: 'QP' });
    expect(Number(rows[0]!.size_amount)).toBe(112);
  });

  it('refuses a size of another type, in the database too (SC020)', async () => {
    const id = await newProduct('448');
    await expect(sell(id, soap.sizes.each!)).rejects.toMatchObject({
      reason: 'size_not_of_type',
    });
    await expect(
      owner.query(
        `INSERT INTO bulk_sales
           (shop_id, business_date, product_id, size_id, size_label, size_amount, quantity,
            unit_price_cents)
         VALUES ($1, $2, $3, $4, 'Each', 1, 1, 100)`,
        [shopId, nextDate(), id, soap.sizes.each],
      ),
    ).rejects.toMatchObject({ code: 'SC020' });
    expect(await onHand(id)).toBe(448);
  });

  it('keeps a sale as it was when its size is later renamed', async () => {
    const type = await testType(admin, 'weight', `Rename Type ${RUN}`);
    const id = await newProduct('448', null, type);
    const saleId = await sell(id, type.sizes.qp!);
    await owner.query(`UPDATE product_sizes SET label = 'Quarter' WHERE id = $1`, [type.sizes.qp]);
    expect((await row('bulk_sales', saleId)).size_label).toBe('QP');
  });
});

describe('product types and sizes', () => {
  it('gives a type sold by count one size, "Each", and no other', async () => {
    const { id } = await addProductType(admin, { name: `Vape ${RUN}`, unitKind: 'count' });
    const type = (await listProductTypes()).find((each) => each.id === id)!;
    expect(type.unitKind).toBe('count');
    expect(type.sizes.map((size) => [size.label, size.amount])).toEqual([['Each', 1]]);

    // A weight type starts with none: the owner says what it is sold in.
    const weight = await addProductType(admin, { name: `Hash ${RUN}`, unitKind: 'weight' });
    const listed = (await listProductTypes()).find((each) => each.id === weight.id)!;
    expect(listed.sizes).toEqual([]);
  });

  it('finds a type by name rather than adding it twice', async () => {
    const first = await addProductType(admin, { name: `Candle ${RUN}`, unitKind: 'count' });
    const again = await addProductType(admin, { name: ` candle ${RUN} `, unitKind: 'count' });
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });
  });

  it('is curated by whoever keeps the other lists, and refused to anyone inactive', async () => {
    // Members keep the lists (reference:edit), and types are one of them.
    const added = await addProductType(member, { name: `Member Type ${RUN}`, unitKind: 'weight' });
    expect(added.created).toBe(true);
    const inactive: Principal = { ...member, status: 'inactive' };
    await expect(
      addProductSize(inactive, { typeId: added.id, label: 'Eighth', amount: '56' }),
    ).rejects.toThrow(/reference:edit/);
  });

  it('fixes how a type is measured once a product uses it (SC021)', async () => {
    const { id } = await addProductType(admin, { name: `Shift ${RUN}`, unitKind: 'weight' });
    // Unused, it can still change.
    await owner.query(`UPDATE product_types SET unit_kind = 'count' WHERE id = $1`, [id]);
    await owner.query(`UPDATE product_types SET unit_kind = 'weight' WHERE id = $1`, [id]);

    await addProduct(member, { ...names(), typeId: id, costCents: null });
    await expect(
      owner.query(`UPDATE product_types SET unit_kind = 'count' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'SC021' });
  });

  it("fixes a product's type once it has stock, and a size's type always (SC021)", async () => {
    const id = await newProduct('448');
    await expect(
      owner.query('UPDATE products SET product_type_id = $2 WHERE id = $1', [id, soap.id]),
    ).rejects.toMatchObject({ code: 'SC021' });
    await expect(
      owner.query('UPDATE product_sizes SET product_type_id = $2 WHERE id = $1', [
        coffee.sizes.qp,
        soap.id,
      ]),
    ).rejects.toMatchObject({ code: 'SC021' });
  });

  it('keeps a retired type from new products and a retired size from new sales', async () => {
    const type = await testType(admin, 'weight', `Retire ${RUN}`);
    const id = await newProduct('448', null, type);
    const [listed] = (await listProductTypes()).filter((each) => each.id === type.id);
    const qp = listed!.sizes.find((size) => size.id === type.sizes.qp)!;

    await setCatalogRowActive(admin, 'product_sizes', qp.id, qp.version, false);
    await expect(sell(id, qp.id)).rejects.toMatchObject({ reason: 'size_retired' });
    // Others of the type still sell.
    await sell(id, type.sizes.hp!);

    await setCatalogRowActive(admin, 'product_types', type.id, listed!.version, false);
    expect((await listProductTypes()).some((each) => each.id === type.id)).toBe(false);
    await expect(
      addProduct(member, { ...names(), typeId: type.id, costCents: null }),
    ).rejects.toMatchObject({ reason: 'product_type_retired' });
  });
});

describe('products sold by count', () => {
  it('counts stock in whole units and sells them each', async () => {
    const id = await newProduct('12', null, soap);
    expect(await onHand(id)).toBe(12);
    await sell(id, soap.sizes.each!, 5);
    expect(await onHand(id)).toBe(7);
    await expect(sell(id, soap.sizes.each!, 8)).rejects.toMatchObject({
      reason: 'insufficient_stock',
    });
  });

  it('refuses part of a unit, in stock entries and in sizes (SC022)', async () => {
    const id = await newProduct('12', null, soap);
    await expect(receive(id, '1.5')).rejects.toMatchObject({ reason: 'whole_units' });
    await expect(
      addProductSize(admin, { typeId: soap.id, label: 'Half', amount: '0.5' }),
    ).rejects.toMatchObject({ reason: 'whole_units' });
    expect(await onHand(id)).toBe(12);
  });

  it('is costed per unit, and each sale carries that cost', async () => {
    // The owner's example, with invented figures: a candle that cost 140.00 each.
    const id = await newProduct('10', 14_000, soap);
    const saleId = await sell(id, soap.sizes.each!, 3, 20_000);
    expect((await row('bulk_sales', saleId)).unit_cost_cents).toBe(14_000);

    const listed = await listProducts({ withCost: true });
    expect(listed.find((p) => p.id === id)).toMatchObject({
      unitKind: 'count',
      costCents: 14_000,
      onHand: 7,
    });
  });

  it('keeps grams and units apart in the profit and the list', async () => {
    const from = nextDate();
    const weighed = await newProduct('448', 100_000); // 1,000.00 a pound
    const counted = await newProduct('10', 14_000, soap); // 140.00 each
    await sell(weighed, 'qp', 1, 30_000); // costs 250.00
    await sell(counted, soap.sizes.each!, 2, 20_000); // costs 280.00
    const to = nextDate();

    expect(await getBulkProfit(shopId, from, to)).toEqual({
      costedRevenueCents: 70_000,
      costCents: 53_000,
      profitCents: 17_000,
      uncostedSales: 0,
    });
    const listed = await listProducts();
    expect(listed.find((p) => p.id === weighed)).toMatchObject({ unitKind: 'weight', onHand: 336 });
    expect(listed.find((p) => p.id === counted)).toMatchObject({ unitKind: 'count', onHand: 8 });
  });
});

describe('weight units (migration 0005)', () => {
  /** A weight type of this test's own, shown and costed as asked. */
  async function unitType(
    measureUnit: 'g' | 'kg' | 'oz' | 'lb',
    costUnit: 'g' | 'kg' | 'oz' | 'lb',
  ) {
    const { id } = await addProductType(admin, {
      name: `Units ${measureUnit}/${costUnit} ${RUN}-${(productCounter += 1)}`,
      unitKind: 'weight',
      measureUnit,
      costUnit,
    });
    return id;
  }

  it('makes a weight type given no units grams costed per pound, and a count type neither', async () => {
    const [weighed] = (await listProductTypes()).filter((type) => type.id === coffee.id);
    const [counted] = (await listProductTypes()).filter((type) => type.id === soap.id);
    expect(weighed).toMatchObject({ measureUnit: 'g', costUnit: 'lb' });
    expect(counted).toMatchObject({ measureUnit: null, costUnit: null });
  });

  it('takes sizes and deliveries in kilograms, kept as grams, and costs per kilogram', async () => {
    // Invented: a poultry wholesaler, birds by the kilogram at 3.20 a kilogram.
    const typeId = await unitType('kg', 'kg');
    const caseSize = await addProductSize(admin, { typeId, label: 'Case', amount: '10' });
    const { rows } = await owner.query<{ amount: string }>(
      'SELECT amount::text FROM product_sizes WHERE id = $1',
      [caseSize.id],
    );
    expect(rows[0]!.amount).toBe('10000.000');

    const { id } = await addProduct(boss, { ...names(), typeId, costCents: 320 });
    await receive(id, '2500.5');
    expect(await onHand(id)).toBe(2_500_500);

    const saleId = await sell(id, caseSize.id, 3, 4_500);
    expect(await row('bulk_sales', saleId)).toMatchObject({
      size_amount: '10000.000',
      unit_cost_cents: 3_200, // ten kilograms at 3.20
    });
    expect(await onHand(id)).toBe(2_470_500);
  });

  it('holds a delivery of more than ten tonnes', async () => {
    const typeId = await unitType('kg', 'kg');
    const { id } = await addProduct(member, { ...names(), typeId, costCents: null });
    await receive(id, '20000'); // twenty tonnes
    expect(await onHand(id)).toBe(20_000_000);
  });

  it('turns pounds and ounces into exact grams at the business ounce', async () => {
    const pounds = await unitType('lb', 'lb');
    const ounces = await unitType('oz', 'lb');
    const half = await addProductSize(admin, { typeId: pounds, label: 'Half', amount: '0.25' });
    const two = await addProductSize(admin, { typeId: ounces, label: 'Two', amount: '2.5' });
    const { rows } = await owner.query<{ id: number; amount: string }>(
      'SELECT id::int, amount::text FROM product_sizes WHERE id = ANY($1::bigint[]) ORDER BY id',
      [[half.id, two.id]],
    );
    // The test install's ounce is 28 g: a pound is 448 g.
    expect(rows.map((each) => each.amount)).toEqual(['112.000', '70.000']);
  });

  it('refuses an amount with more decimals than its unit takes, rather than rounding', async () => {
    const pounds = await unitType('lb', 'lb');
    await expect(
      addProductSize(admin, { typeId: pounds, label: 'Odd', amount: '0.125' }),
    ).rejects.toMatchObject({ reason: 'unit_precision' });
    const { id } = await addProduct(member, { ...names(), typeId: pounds, costCents: null });
    await expect(receive(id, '1.005')).rejects.toMatchObject({ reason: 'unit_precision' });
    expect(await onHand(id)).toBe(0);
  });

  it('corrects a delivery in its unit', async () => {
    const typeId = await unitType('kg', 'kg');
    const { id } = await addProduct(member, { ...names(), typeId, costCents: null });
    const movementId = await receive(id, '12.5');
    const { rows } = await owner.query<{ version: number; business_date: string }>(
      'SELECT version, business_date::text FROM stock_movements WHERE id = $1',
      [movementId],
    );
    await correctStockMovement(
      admin,
      shopId,
      { id: movementId, version: rows[0]!.version, amount: '12.25', notes: null },
      rows[0]!.business_date,
      'Weighed again',
    );
    expect(await onHand(id)).toBe(12_250);
  });

  it("fixes a weight type's units once a product uses it (SC021)", async () => {
    const typeId = await unitType('kg', 'kg');
    // Unused, they can still change.
    await owner.query(`UPDATE product_types SET measure_unit = 'lb' WHERE id = $1`, [typeId]);
    await addProduct(member, { ...names(), typeId, costCents: null });
    await expect(
      owner.query(`UPDATE product_types SET cost_unit = 'lb' WHERE id = $1`, [typeId]),
    ).rejects.toMatchObject({ code: 'SC021' });
    await expect(
      owner.query(`UPDATE product_types SET measure_unit = 'kg' WHERE id = $1`, [typeId]),
    ).rejects.toMatchObject({ code: 'SC021' });
  });

  it('refuses a unit outside grams, kilograms, ounces and pounds', async () => {
    await expect(
      owner.query(
        `INSERT INTO product_types (name, normalized_key, unit_kind, measure_unit, cost_unit)
         VALUES ($1, $1, 'weight', 'stone', 'lb')`,
        [`stone ${RUN}`],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('sold by weight (migration 0006)', () => {
  /** A weight type of this test's own, shown and costed in one unit. */
  async function byUnit(unit: 'g' | 'kg' | 'oz' | 'lb') {
    const { id } = await addProductType(admin, {
      name: `Weighed ${unit} ${RUN}-${(productCounter += 1)}`,
      unitKind: 'weight',
      measureUnit: unit,
      costUnit: unit,
    });
    return id;
  }

  async function weighedProduct(
    unit: 'g' | 'kg' | 'oz' | 'lb',
    stock: string,
    cost: number | null,
  ) {
    const typeId = await byUnit(unit);
    const { id } = await addProduct(cost === null ? member : boss, {
      ...names(),
      typeId,
      costCents: cost,
    });
    await receive(id, stock);
    return id;
  }

  async function sellByWeight(productId: number, weight: string, pricePerUnitCents: number) {
    return addBulkSale(member, shopId, {
      businessDate: nextDate(),
      productId,
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight,
      pricePerUnitCents,
      idempotencyKey: randomUUID(),
    });
  }

  async function weighed(table: string, id: number) {
    const { rows } = await owner.query<{
      version: number;
      size_id: number | null;
      size_label: string;
      size_amount: string;
      quantity: number;
      unit_price_cents: number;
      price_unit: string | null;
      price_per_unit_cents: number | null;
      unit_cost_cents: number | null;
    }>(
      `SELECT version, size_id::int, size_label, size_amount::text, quantity,
              unit_price_cents::int, price_unit, price_per_unit_cents::int, unit_cost_cents::int
         FROM ${table} WHERE id = $1`,
      [id],
    );
    return rows[0]!;
  }

  it('sells the weight on the scale at a price per kilogram, rounded half up to the cent', async () => {
    // Invented: a bird of 1.37 kg at 8.99 a kilogram, which cost 3.20 a kilogram.
    const id = await weighedProduct('kg', '50', 320);
    const saleId = await sellByWeight(id, '1.37', 899);
    expect(await weighed('bulk_sales', saleId)).toMatchObject({
      size_id: null,
      size_label: 'By weight',
      size_amount: '1370.000',
      quantity: 1,
      unit_price_cents: 1232, // 12.3163
      price_unit: 'kg',
      price_per_unit_cents: 899,
      unit_cost_cents: 438, // 4.384
    });
    expect(await onHand(id)).toBe(48_630);
  });

  it('rounds half a cent up and less than half down, the same as the form does', async () => {
    const id = await weighedProduct('kg', '50', null);
    const half = await sellByWeight(id, '1.005', 100); // 100.5 cents
    const under = await sellByWeight(id, '1.004', 100); // 100.4 cents
    expect((await weighed('bulk_sales', half)).unit_price_cents).toBe(101);
    expect((await weighed('bulk_sales', under)).unit_price_cents).toBe(100);

    // The form's arithmetic and the database's agree, line after line.
    const cases: [string, number][] = [
      ['0.001', 1],
      ['0.333', 299],
      ['2.718', 1_499],
      ['12.345', 67],
      ['7.777', 12_345],
    ];
    for (const [weight, price] of cases) {
      const saleId = await sellByWeight(id, weight, price);
      const sold = await weighed('bulk_sales', saleId);
      expect(sold.unit_price_cents).toBe(
        weighedPrice(Number(weight) * 1000, price, 'kg', 28).cents,
      );
    }
  });

  it('prices the line itself, so a price that disagrees with the weight is never stored', async () => {
    const id = await weighedProduct('kg', '10', null);
    const saleId = await sellByWeight(id, '2', 450);
    await owner.query(
      'UPDATE bulk_sales SET unit_price_cents = 1, price_per_unit_cents = 500 WHERE id = $1',
      [saleId],
    );
    expect((await weighed('bulk_sales', saleId)).unit_price_cents).toBe(1_000);
  });

  it('weighs in pounds at the business ounce, on credit too', async () => {
    // The test install's ounce is 28 g, so a pound is 448 g.
    const id = await weighedProduct('lb', '10', 250);
    const buyerId = (await addBuyer(member, shopId, `Weighed Buyer ${RUN}`)).id;
    const saleId = await addDeferredSale(member, shopId, {
      businessDate: nextDate(),
      buyerId,
      productId: id,
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight: '2.35',
      pricePerUnitCents: 499,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await weighed('deferred_sales', saleId)).toMatchObject({
      size_amount: '1052.800',
      unit_price_cents: 1173, // 11.7265
      price_unit: 'lb',
      unit_cost_cents: 588, // 5.875
    });
    expect(await onHand(id)).toBe(4480 - 1052.8);

    // Written off, its weight and price per unit are fixed with the rest (SC037).
    await writeOffDeferredSale(
      admin,
      shopId,
      saleId,
      (await weighed('deferred_sales', saleId)).version,
      'Not paying',
      FROM,
    );
    // A milligram more still comes to 11.73, so only the weight itself changes.
    await expect(
      owner.query('UPDATE deferred_sales SET size_amount = 1052.801 WHERE id = $1', [saleId]),
    ).rejects.toMatchObject({ code: 'SC037' });
  });

  it('refuses a weight with more decimals than its unit takes', async () => {
    const id = await weighedProduct('lb', '10', null);
    await expect(sellByWeight(id, '1.005', 100)).rejects.toMatchObject({
      reason: 'unit_precision',
    });
  });

  it('sells only a weight type by weight (SC041)', async () => {
    const id = await newProduct(undefined, null, soap);
    await receive(id, '10');
    await expect(sellByWeight(id, '1', 100)).rejects.toMatchObject({ reason: 'not_by_weight' });
    await expect(
      owner.query(
        `INSERT INTO bulk_sales (shop_id, business_date, product_id, brand_id, variety_id,
                                 size_label, size_amount, quantity, unit_price_cents,
                                 price_unit, price_per_unit_cents)
         SELECT $1, $2, p.id, p.brand_id, p.variety_id, 'x', 1, 1, 0, 'kg', 100
           FROM products p WHERE p.id = $3`,
        [shopId, nextDate(), id],
      ),
    ).rejects.toMatchObject({ code: 'SC041' });
  });

  it('keeps a line sold by weight to one item with a price per unit', async () => {
    const id = await weighedProduct('kg', '10', null);
    const saleId = await sellByWeight(id, '1', 100);
    await expect(
      owner.query('UPDATE bulk_sales SET quantity = 2 WHERE id = $1', [saleId]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query('UPDATE bulk_sales SET price_unit = NULL WHERE id = $1', [saleId]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('is corrected by its weight and price, and can become a size and back', async () => {
    const id = await weighedProduct('kg', '50', 320);
    const typeId = (await listProducts()).find((product) => product.id === id)!.typeId;
    const caseSize = await addProductSize(admin, { typeId, label: 'Case', amount: '10' });
    const saleId = await sellByWeight(id, '1.37', 899);

    const correct = async (goods: Parameters<typeof correctBulkSale>[2]) =>
      correctBulkSale(admin, shopId, goods, FROM, 'Weighed again');
    let version = (await weighed('bulk_sales', saleId)).version;
    await correct({
      id: saleId,
      version,
      productId: id,
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight: '1.5',
      pricePerUnitCents: 900,
    });
    expect(await weighed('bulk_sales', saleId)).toMatchObject({
      size_amount: '1500.000',
      unit_price_cents: 1_350,
      price_per_unit_cents: 900,
      unit_cost_cents: 480, // re-weighed, so costed again
    });
    expect(await onHand(id)).toBe(48_500);

    version = (await weighed('bulk_sales', saleId)).version;
    await correct({
      id: saleId,
      version,
      productId: id,
      sizeId: caseSize.id,
      quantity: 2,
      unitPriceCents: 4_000,
    });
    expect(await weighed('bulk_sales', saleId)).toMatchObject({
      size_id: caseSize.id,
      size_label: 'Case',
      size_amount: '10000.000',
      quantity: 2,
      unit_price_cents: 4_000,
      price_unit: null,
      price_per_unit_cents: null,
    });
    expect(await onHand(id)).toBe(30_000);

    version = (await weighed('bulk_sales', saleId)).version;
    await correct({
      id: saleId,
      version,
      productId: id,
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight: '0.75',
      pricePerUnitCents: 1_000,
    });
    expect(await weighed('bulk_sales', saleId)).toMatchObject({
      size_id: null,
      size_label: 'By weight',
      size_amount: '750.000',
      unit_price_cents: 750,
    });
    expect(await onHand(id)).toBe(49_250);
  });

  it('refuses a weight at a price past the most a line holds', async () => {
    const id = await weighedProduct('kg', '50', null);
    // 20 kg at 99,999,999.99 a kilogram is nearly two billion.
    await expect(sellByWeight(id, '20', 9_999_999_999)).rejects.toMatchObject({
      name: 'LedgerRefusalError',
      reason: 'line_too_large',
    });
    expect(await onHand(id)).toBe(50_000);
  });

  it('says why a credit sale whose weight at its price rounds to nothing is refused', async () => {
    // 1 g at 0.04 a kilogram is 0.004 of a cent. A debt of nothing never
    // closes, so the row refuses it; that reached the person as an error page.
    const id = await weighedProduct('kg', '50', null);
    const buyerId = (await addBuyer(member, shopId, `Tiny Buyer ${RUN}`)).id;
    await expect(
      addDeferredSale(member, shopId, {
        businessDate: nextDate(),
        buyerId,
        productId: id,
        sizeId: null,
        quantity: 1,
        unitPriceCents: null,
        weight: '0.001',
        pricePerUnitCents: 4,
        dueDate: null,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ name: 'LedgerRefusalError', reason: 'price_rounds_to_zero' });
  });

  it('keeps the label a sale was sold with while its size stays', async () => {
    const id = await newProduct('448');
    const saleId = await sell(id, 'qp');
    await owner.query(`UPDATE bulk_sales SET size_label = 'Quarter (as sold)' WHERE id = $1`, [
      saleId,
    ]);
    await correctBulkSale(
      admin,
      shopId,
      {
        id: saleId,
        version: (await row('bulk_sales', saleId)).version,
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: 2,
        unitPriceCents: 1000,
      },
      FROM,
      'Two, not one',
    );
    expect((await row('bulk_sales', saleId)).size_label).toBe('Quarter (as sold)');
  });
});

describe('pack receipts', () => {
  async function pack(productId: number, sizeId: number, expected = 12, actual = 10) {
    return addPackReceipt(member, shopId, {
      businessDate: nextDate(),
      productId,
      sizeId,
      expectedQuantity: expected,
      actualQuantity: actual,
      notes: null,
      idempotencyKey: randomUUID(),
    });
  }

  async function packRow(id: number) {
    const { rows } = await owner.query<{
      version: number;
      brand_id: number;
      variety_id: number;
      product_id: number;
      size_id: number;
      size_label: string;
      size_amount: string;
    }>(
      `SELECT version, brand_id::int, variety_id::int, product_id::int, size_id::int,
              size_label, size_amount::text
         FROM pack_receipts WHERE id = $1`,
      [id],
    );
    return rows[0]!;
  }

  it('names a product and one of its sizes, copying the brand, name and size', async () => {
    const id = await newProduct();
    const receipt = await packRow(await pack(id, coffee.sizes.qp!));
    const { rows } = await owner.query<{ brand_id: number; variety_id: number }>(
      'SELECT brand_id::int, variety_id::int FROM products WHERE id = $1',
      [id],
    );
    expect(receipt).toMatchObject({
      ...rows[0],
      product_id: id,
      size_id: coffee.sizes.qp,
      size_label: 'QP',
      size_amount: '112.000',
    });
  });

  it('takes packs of a product sold by count, not only by weight', async () => {
    const id = await newProduct(undefined, null, soap);
    const receipt = await packRow(await pack(id, soap.sizes.each!, 24, 24));
    expect(receipt).toMatchObject({ size_label: 'Each', size_amount: '1.000' });
  });

  it('leaves stock alone: packs are what a supplier sent, not stock received', async () => {
    const id = await newProduct('448');
    await pack(id, coffee.sizes.lb!, 5, 5);
    expect(await onHand(id)).toBe(448);
  });

  it('refuses a size of another type, in the app and in the database (SC020)', async () => {
    const id = await newProduct();
    await expect(pack(id, soap.sizes.each!)).rejects.toMatchObject({
      reason: 'size_not_of_type',
    });
    const shop = await owner.query<{ id: number }>('SELECT min(id)::int AS id FROM shops');
    await expect(
      owner.query(
        `INSERT INTO pack_receipts (shop_id, business_date, product_id, size_id,
                                    expected_quantity, actual_quantity)
         VALUES ($1, $2, $3, $4, 1, 1)`,
        [shop.rows[0]!.id, nextDate(), id, soap.sizes.each],
      ),
    ).rejects.toMatchObject({ code: 'SC020' });
  });

  it("fixes the product's type once a pack names it (SC021)", async () => {
    const id = await newProduct();
    await pack(id, coffee.sizes.hp!);
    await expect(
      owner.query('UPDATE products SET product_type_id = $1 WHERE id = $2', [soap.id, id]),
    ).rejects.toMatchObject({ code: 'SC021' });
  });

  it('follows the product and size when a correction changes them', async () => {
    const first = await newProduct();
    const second = await newProduct();
    const receiptId = await pack(first, coffee.sizes.qp!);
    const before = await packRow(receiptId);
    await correctPackReceipt(
      admin,
      shopId,
      {
        id: receiptId,
        version: before.version,
        productId: second,
        sizeId: coffee.sizes.lb!,
        expectedQuantity: 12,
        actualQuantity: 12,
        notes: 'The other supplier sent these',
      },
      nextDate(),
      'Recorded against the wrong product',
    );
    const after = await packRow(receiptId);
    const { rows } = await owner.query<{ variety_id: number }>(
      'SELECT variety_id::int FROM products WHERE id = $1',
      [second],
    );
    expect(after).toMatchObject({
      product_id: second,
      variety_id: rows[0]!.variety_id,
      size_label: 'LB',
      size_amount: '448.000',
    });
  });
});
