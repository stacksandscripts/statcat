import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase, getPool } from '@/lib/db/client';
import { addBuyer } from '@/lib/revenue/buyers';
import { addInvoice, getInvoice } from '@/lib/revenue/invoices';
import {
  addBulkSale,
  addDeferredSale,
  correctBulkSale,
  correctStockMovement,
  voidRow,
} from '@/lib/revenue/mutations';
import {
  addProduct,
  addVariant,
  adjustStock,
  listProducts,
  listStockMovements,
  receiveStock,
  renameVariant,
  setVariantActive,
} from '@/lib/revenue/products';
import { getDeferredSales } from '@/lib/revenue/deferred';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Sizes and colours of one product, each with its own stock (migration
 * 0009), against a real database: a clothing shop's plain tee in M / Red
 * and L / Blue. Every name and figure here is
 * invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2170-01-01';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let shirt: TestType;
const userIds: string[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2170, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

const RUN = randomUUID().slice(0, 8);
let productCounter = 0;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `variant-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

/** A new tee, sold by count. */
async function newTee(): Promise<number> {
  productCounter += 1;
  const { id } = await addProduct(member, {
    typeId: shirt.id,
    brandName: `Invented Label ${RUN}`,
    varietyName: `Plain Tee ${RUN}-${productCounter}`,
    costCents: null,
  });
  return id;
}

/** A tee in M / Red and L / Blue, with the given stock of each. */
async function teeInTwo(red = '0', blue = '0') {
  const productId = await newTee();
  const m = (await addVariant(admin, { productId, label: 'M / Red' })).id;
  const l = (await addVariant(admin, { productId, label: 'L / Blue' })).id;
  if (red !== '0') await receive(productId, m, red);
  if (blue !== '0') await receive(productId, l, blue);
  return { productId, m, l };
}

async function receive(productId: number, variantId: number | null, amount: string) {
  return receiveStock(member, shopId, {
    businessDate: nextDate(),
    productId,
    variantId,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
}

function sell(productId: number, variantId: number | null, quantity = 1, unitPriceCents = 1500) {
  return addBulkSale(member, shopId, {
    businessDate: nextDate(),
    productId,
    variantId,
    sizeId: shirt.sizes.each!,
    quantity,
    unitPriceCents,
    idempotencyKey: randomUUID(),
  });
}

async function variantOnHand(variantId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM variant_stock WHERE variant_id = $1',
    [variantId],
  );
  return Number(rows[0]!.amount);
}

async function productOnHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM product_stock WHERE product_id = $1',
    [productId],
  );
  return Number(rows[0]!.amount);
}

async function sale(table: 'bulk_sales' | 'deferred_sales', id: number) {
  const { rows } = await owner.query<{
    version: number;
    business_date: string;
    variant_id: number | null;
    variant_label: string | null;
  }>(
    `SELECT version, business_date::text, variant_id::int, variant_label
       FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
  for (const table of ['bulk_sales', 'deferred_sales', 'stock_movements']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date >= $1`, [FROM]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE invoices DISABLE TRIGGER invoices_no_delete');
  await owner.query('DELETE FROM invoices WHERE business_date >= $1', [FROM]);
  await owner.query('ALTER TABLE invoices ENABLE TRIGGER invoices_no_delete');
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
  shirt = await testType(admin, 'count', 'Test Shirt');
});

afterAll(async () => {
  await clear();
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('variants', () => {
  it('keep their own stock, and the product holds the sum', async () => {
    const { productId, m, l } = await teeInTwo('4', '6');
    await sell(productId, m, 3);
    expect(await variantOnHand(m)).toBe(1);
    expect(await variantOnHand(l)).toBe(6);
    expect(await productOnHand(productId)).toBe(7);
    const listed = (await listProducts()).find((p) => p.id === productId)!;
    expect(listed.onHand).toBe(7);
    expect(listed.variants?.map((v) => [v.label, v.onHand])).toEqual([
      ['M / Red', 1],
      ['L / Blue', 6],
    ]);
  });

  it('are found by label rather than added twice, whatever the case', async () => {
    const { productId, m } = await teeInTwo();
    expect(await addVariant(admin, { productId, label: 'm / red' })).toEqual({
      id: m,
      created: false,
    });
  });

  it('must be named on every sale and stock entry of the product (SC043)', async () => {
    const { productId } = await teeInTwo('4');
    await expect(sell(productId, null)).rejects.toMatchObject({ reason: 'variant_choice' });
    await expect(receive(productId, null, '2')).rejects.toMatchObject({
      reason: 'variant_choice',
    });
    await expect(
      adjustStock(member, shopId, {
        businessDate: nextDate(),
        productId,
        variantId: null,
        amount: '-1',
        reason: 'count',
        notes: 'recount',
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ reason: 'variant_choice' });
  });

  it('refuses a sale of more than the variant has, though the product has enough (SC019)', async () => {
    const { productId, m } = await teeInTwo('1', '9');
    await expect(sell(productId, m, 2)).rejects.toMatchObject({ reason: 'insufficient_stock' });
    expect(await variantOnHand(m)).toBe(1);
  });

  it("refuses a variant of another product, in the database's own key", async () => {
    const first = await teeInTwo('2');
    const second = await teeInTwo('2');
    await expect(sell(second.productId, first.m)).rejects.toMatchObject({
      reason: 'variant_not_of_product',
    });
  });

  it('copies the label onto a sale, which keeps it when the variant is renamed', async () => {
    const { productId, m } = await teeInTwo('3');
    const saleId = await sell(productId, m);
    expect((await sale('bulk_sales', saleId)).variant_label).toBe('M / Red');
    const version = (
      await owner.query<{ version: number }>('SELECT version FROM product_variants WHERE id = $1', [
        m,
      ])
    ).rows[0]!.version;
    await renameVariant(admin, { id: m, version, label: 'Medium / Red' });
    expect((await sale('bulk_sales', saleId)).variant_label).toBe('M / Red');
    const next = await sell(productId, m);
    expect((await sale('bulk_sales', next)).variant_label).toBe('Medium / Red');
  });

  it('refuses a rename onto another variant of the same product', async () => {
    const { m } = await teeInTwo();
    const version = (
      await owner.query<{ version: number }>('SELECT version FROM product_variants WHERE id = $1', [
        m,
      ])
    ).rows[0]!.version;
    await expect(renameVariant(admin, { id: m, version, label: 'l / blue' })).rejects.toMatchObject(
      { reason: 'variant_taken' },
    );
  });

  it('take nothing new once retired, while a correction may keep one', async () => {
    const { productId, m } = await teeInTwo('5');
    const saleId = await sell(productId, m);
    const version = (
      await owner.query<{ version: number }>('SELECT version FROM product_variants WHERE id = $1', [
        m,
      ])
    ).rows[0]!.version;
    await setVariantActive(admin, m, version, false);
    await expect(sell(productId, m)).rejects.toMatchObject({ reason: 'variant_choice' });
    // Corrected on its retired variant: only the quantity changes.
    const before = await sale('bulk_sales', saleId);
    await correctBulkSale(
      admin,
      shopId,
      {
        id: saleId,
        version: before.version,
        productId,
        variantId: m,
        sizeId: shirt.sizes.each!,
        quantity: 2,
        unitPriceCents: 1500,
      },
      before.business_date,
      'Two went out',
    );
    expect(await variantOnHand(m)).toBe(3);
  });

  it('move stock between them when a correction changes the variant', async () => {
    const { productId, m, l } = await teeInTwo('2', '2');
    const saleId = await sell(productId, m);
    const before = await sale('bulk_sales', saleId);
    await correctBulkSale(
      admin,
      shopId,
      {
        id: saleId,
        version: before.version,
        productId,
        variantId: l,
        sizeId: shirt.sizes.each!,
        quantity: 1,
        unitPriceCents: 1500,
      },
      before.business_date,
      'It was the blue one',
    );
    expect(await variantOnHand(m)).toBe(2);
    expect(await variantOnHand(l)).toBe(1);
    expect((await sale('bulk_sales', saleId)).variant_label).toBe('L / Blue');
  });

  it('get their stock back when a sale is voided, and a stock entry is corrected in place', async () => {
    const { productId, m } = await teeInTwo();
    const receipt = await receive(productId, m, '4');
    const saleId = await sell(productId, m, 2);
    const before = await sale('bulk_sales', saleId);
    await voidRow(admin, shopId, 'bulk_sales', saleId, before.version, 'Returned', FROM);
    expect(await variantOnHand(m)).toBe(4);
    const movement = await owner.query<{ version: number; business_date: string }>(
      'SELECT version, business_date::text FROM stock_movements WHERE id = $1',
      [receipt],
    );
    await correctStockMovement(
      admin,
      shopId,
      { id: receipt, version: movement.rows[0]!.version, amount: '6', notes: null },
      movement.rows[0]!.business_date,
      'Six came in',
    );
    expect(await variantOnHand(m)).toBe(6);
    const listed = (await listStockMovements({ limit: 500 })).find((row) => row.id === receipt);
    expect(listed?.productLabel).toMatch(
      /^Invented Label .+ · Plain Tee .+ \(Test Shirt\) · M \/ Red$/,
    );
  });

  it('are named on credit sales and invoice lines too', async () => {
    const { productId, m, l } = await teeInTwo('3', '3');
    const buyerId = (await addBuyer(member, shopId, `Variant Buyer ${RUN}`)).id;
    const credit = await addDeferredSale(member, shopId, {
      businessDate: nextDate(),
      buyerId,
      productId,
      variantId: l,
      sizeId: shirt.sizes.each!,
      quantity: 1,
      unitPriceCents: 1500,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect((await sale('deferred_sales', credit)).variant_label).toBe('L / Blue');
    const open = await getDeferredSales(shopId, 'open', '2170-12-31');
    expect(open.find((row) => row.id === credit)?.variantLabel).toBe('L / Blue');

    const { id: invoiceId } = await addInvoice(member, shopId, {
      businessDate: nextDate(),
      kind: 'cash',
      buyerId: null,
      dueDate: null,
      notes: null,
      idempotencyKey: randomUUID(),
      lines: [
        { productId, variantId: m, sizeId: shirt.sizes.each!, quantity: 1, unitPriceCents: 1500 },
        { productId, variantId: l, sizeId: shirt.sizes.each!, quantity: 2, unitPriceCents: 1500 },
      ],
    });
    const detail = await getInvoice(shopId, invoiceId);
    expect(detail?.lines.map((line) => line.variantLabel)).toEqual(['M / Red', 'L / Blue']);
    expect(await variantOnHand(m)).toBe(2);
    expect(await variantOnHand(l)).toBe(0);
  });

  it("wait for a product's stock to be counted down before its first (SC044)", async () => {
    const productId = await newTee();
    await receive(productId, null, '3');
    await expect(addVariant(admin, { productId, label: 'M / Red' })).rejects.toMatchObject({
      reason: 'variant_rules',
    });
    await adjustStock(member, shopId, {
      businessDate: nextDate(),
      productId,
      variantId: null,
      amount: '-3',
      reason: 'count',
      notes: 'Counting into sizes',
      idempotencyKey: randomUUID(),
    });
    const { id: m } = await addVariant(admin, { productId, label: 'M / Red' });
    await receive(productId, m, '3');
    expect(await variantOnHand(m)).toBe(3);
  });

  it('keep their product, and are never deleted by the app', async () => {
    const first = await teeInTwo();
    const second = await newTee();
    await expect(
      owner.query('UPDATE product_variants SET product_id = $2 WHERE id = $1', [first.m, second]),
    ).rejects.toMatchObject({ code: 'SC044' });
    await expect(
      getPool().query('DELETE FROM product_variants WHERE id = $1', [first.m]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('are audited', async () => {
    const { m } = await teeInTwo();
    const { rows } = await owner.query(
      `SELECT operation FROM revenue_audit WHERE table_name = 'product_variants' AND row_id = $1`,
      [String(m)],
    );
    expect(rows.map((row) => row.operation)).toContain('INSERT');
  });
});
