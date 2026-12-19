import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getTotals } from '@/lib/reporting/queries';
import { addBuyer } from '@/lib/revenue/buyers';
import { LedgerRefusalError, translateDatabaseError } from '@/lib/revenue/errors';
import { addInvoice, getInvoice } from '@/lib/revenue/invoices';
import {
  addBulkSale,
  addDeferredPayment,
  addDeferredSale,
  correctBulkSale,
} from '@/lib/revenue/mutations';
import { addProduct, listProducts, receiveStock, setProductPrices } from '@/lib/revenue/products';
import {
  bulkSaleInput,
  correctBulkSaleInput,
  deferredSaleInput,
  invoiceInput,
  productPricesInput,
} from '@/lib/revenue/schemas';
import { addTaxRate } from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Saved selling prices and line discounts (migration 0027). A product keeps
 * a price per size, and per unit of weight for a weight type; a line may
 * take an amount or a percent off, which the database turns into cents,
 * rounded half up, and keeps in step when the line is corrected. Totals,
 * tax and what a buyer owes are after the discount. Every name and figure
 * is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2161-01-01';
const TO = '2161-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let coffee: TestType;
let soap: TestType;
const userIds: string[] = [];
const rateIds: number[] = [];
const RUN = randomUUID().slice(0, 8);

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 2;
  return new Date(Date.UTC(2161, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `prices-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
async function product(type: TestType = coffee): Promise<number> {
  counter += 1;
  const { id } = await addProduct(admin, {
    brandName: `Price Brand ${RUN}`,
    varietyName: `Price Name ${RUN}-${counter}`,
    typeId: type.id,
    costCents: null,
  });
  await receiveStock(admin, shopId, {
    businessDate: FROM,
    productId: id,
    amount: '100000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

function prices(
  productId: number,
  rows: { sizeId: number | null; price: string | null; version?: number | null }[],
) {
  return productPricesInput.parse({
    productId,
    prices: rows.map((row) => ({
      sizeId: row.sizeId,
      priceCents: row.price,
      version: row.version ?? null,
    })),
  });
}

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof LedgerRefusalError) return error.reason;
    return (error as { code?: string }).code ?? String(error);
  }
  return 'no refusal';
}

async function line(table: 'bulk_sales' | 'deferred_sales', id: number) {
  const total = table === 'bulk_sales' ? 'line_total_cents' : 'total_cents';
  const { rows } = await owner.query<{
    discount: number;
    percent: string | null;
    total: number;
    tax: number;
  }>(
    `SELECT discount_cents::int AS discount, discount_percent::text AS percent,
            ${total}::int AS total, tax_cents::int AS tax
       FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function clear(): Promise<void> {
  for (const table of [
    'deferred_payments',
    'bulk_sales',
    'deferred_sales',
    'stock_movements',
    'invoices',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date BETWEEN $1 AND $2`, [FROM, TO]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE product_prices DISABLE TRIGGER product_prices_no_delete');
  await owner.query(
    `DELETE FROM product_prices WHERE product_id IN
       (SELECT p.id FROM products p JOIN brands b ON b.id = p.brand_id
         WHERE b.name LIKE 'Price Brand %')`,
  );
  await owner.query('ALTER TABLE product_prices ENABLE TRIGGER product_prices_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date')
            BETWEEN $1 AND $2
         OR table_name = 'product_prices'`,
    [FROM, TO],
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
  businessOwner = await makeUser('owner');
  coffee = await testType(admin, 'weight');
  soap = await testType(admin, 'count');
});

afterAll(async () => {
  await clear();
  if (rateIds.length) {
    await owner.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
    try {
      await owner.query('DELETE FROM tax_rates WHERE id = ANY($1::bigint[])', [rateIds]);
    } finally {
      await owner.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
    }
  }
  if (userIds.length) {
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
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

describe('saved selling prices', () => {
  it('are kept per size and per unit of weight, and listed with the product', async () => {
    const id = await product();
    await setProductPrices(
      admin,
      prices(id, [
        { sizeId: coffee.sizes.qp!, price: '25.00' },
        { sizeId: null, price: '0.30' },
      ]),
    );
    const listed = (await listProducts()).find((each) => each.id === id)!;
    expect(listed.prices).toEqual(
      expect.arrayContaining([
        { sizeId: coffee.sizes.qp!, priceCents: 25_00, version: 1 },
        { sizeId: null, priceCents: 30, version: 1 },
      ]),
    );
  });

  it('change and clear against the version they were opened at, never overwriting unseen', async () => {
    const id = await product();
    const qp = coffee.sizes.qp!;
    await setProductPrices(admin, prices(id, [{ sizeId: qp, price: '25.00' }]));
    await setProductPrices(businessOwner, prices(id, [{ sizeId: qp, price: '27.50', version: 1 }]));
    // A second person still holding version 1 is refused.
    await expect(
      setProductPrices(admin, prices(id, [{ sizeId: qp, price: '20.00', version: 1 }])),
    ).rejects.toThrow();
    // Cleared, not deleted: the row stays with no price.
    await setProductPrices(admin, prices(id, [{ sizeId: qp, price: '', version: 2 }]));
    const { rows } = await owner.query(
      'SELECT price_cents FROM product_prices WHERE product_id = $1',
      [id],
    );
    expect(rows).toEqual([{ price_cents: null }]);
  });

  it('are an administrator’s or the owner’s, and the database refuses a member (SC061)', async () => {
    const id = await product();
    await expect(
      setProductPrices(member, prices(id, [{ sizeId: coffee.sizes.qp!, price: '1.00' }])),
    ).rejects.toThrow();
    // Past the app, straight at the table as the app role.
    const app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [member.id]);
      await client.query(`SELECT set_config('app.actor_role', 'member', true)`);
      const error = await client
        .query(
          'INSERT INTO product_prices (product_id, size_id, price_cents) VALUES ($1, $2, 100)',
          [id, coffee.sizes.qp!],
        )
        .catch((caught: { code?: string }) => caught);
      expect((error as { code?: string }).code).toBe('SC061');
      await client.query('ROLLBACK');
    } finally {
      client.release();
      await app.end();
    }
  });

  it('are only for a size of the product’s type, and by weight only for a weight type', async () => {
    const counted = await product(soap);
    expect(
      await refusal(
        setProductPrices(admin, prices(counted, [{ sizeId: coffee.sizes.qp!, price: '1.00' }])),
      ),
    ).toBe('size_not_of_type');
    expect(
      await refusal(setProductPrices(admin, prices(counted, [{ sizeId: null, price: '1.00' }]))),
    ).toBe('not_by_weight');
  });
});

describe('a discount on a sale line', () => {
  it('takes a percent off, rounded half up to the cent, before tax', async () => {
    const id = await product();
    const date = nextDate();
    // 3 × $3.35 = $10.05; 10% is 100.5 cents, so $1.01 off and $9.04 left.
    const saleId = await addBulkSale(
      member,
      shopId,
      bulkSaleInput.parse({
        businessDate: date,
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '3',
        unitPriceCents: '3.35',
        discount: '10%',
        idempotencyKey: randomUUID(),
      }),
    );
    expect(await line('bulk_sales', saleId)).toMatchObject({
      discount: 1_01,
      percent: '10.00',
      total: 9_04,
    });
    expect((await getTotals(shopId, date, date)).bulkRevenueCents).toBe(9_04);
  });

  it('keeps a percent in step when the line is corrected, and refuses an amount that outgrows it', async () => {
    const id = await product();
    const date = nextDate();
    const saleId = await addBulkSale(
      member,
      shopId,
      bulkSaleInput.parse({
        businessDate: date,
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '4',
        unitPriceCents: '10.00',
        discount: '25%',
        idempotencyKey: randomUUID(),
      }),
    );
    expect(await line('bulk_sales', saleId)).toMatchObject({ discount: 10_00, total: 30_00 });

    const correct = (fields: Record<string, string>, version: number) =>
      correctBulkSale(
        admin,
        shopId,
        correctBulkSaleInput.parse({
          id: saleId,
          version,
          productId: id,
          sizeId: coffee.sizes.qp!,
          quantity: '2',
          unitPriceCents: '10.00',
          ...fields,
        }),
        date,
        'Invented recount',
      );
    await correct({ discount: '25%' }, 1);
    expect(await line('bulk_sales', saleId)).toMatchObject({ discount: 5_00, total: 15_00 });

    // $25.00 off a $20.00 line is refused where it is typed.
    expect(
      correctBulkSaleInput.safeParse({
        id: saleId,
        version: 2,
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '2',
        unitPriceCents: '10.00',
        discount: '25.00',
      }).success,
    ).toBe(false);
    // And by the database, for any caller that skips the form, in words
    // rather than as a raw check.
    const error = await owner
      .query(
        'UPDATE bulk_sales SET discount_percent = NULL, discount_cents = 99999 WHERE id = $1',
        [saleId],
      )
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: '23514', constraint: 'bulk_sales_discount' });
    expect(await refusal(Promise.reject(error).catch((e) => translateDatabaseError(e, date)))).toBe(
      'discount_too_large',
    );
  });

  it('is taken off a credit line before tax, and what the buyer owes follows it', async () => {
    const id = await product();
    const date = nextDate();
    const tax = await addTaxRate(businessOwner, { name: `Invented tax ${RUN}`, percent: '10' });
    rateIds.push(tax.id);
    const buyerId = (await addBuyer(member, shopId, `Invented Grocer ${RUN}`)).id;
    const parsed = invoiceInput.parse({
      businessDate: date,
      kind: 'credit',
      buyerId: String(buyerId),
      dueDate: '',
      paymentTermsDays: '',
      customerReference: '',
      notes: '',
      taxRateId: String(tax.id),
      idempotencyKey: randomUUID(),
      lines: [
        {
          productId: String(id),
          sizeId: String(coffee.sizes.qp!),
          quantity: '2',
          unitPriceCents: '50.00',
          discount: '15.00',
          taxable: 'true',
        },
      ],
    });
    const { id: invoiceId } = await addInvoice(member, shopId, parsed);
    // $100.00 less $15.00 is $85.00, and 10% tax on that is $8.50.
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({
      subtotalCents: 85_00,
      taxCents: 8_50,
      totalCents: 93_50,
      outstandingCents: 93_50,
    });
    const invoice = (await getInvoice(shopId, invoiceId))!;
    expect(invoice.lines[0]).toMatchObject({ discountCents: 15_00, lineTotalCents: 85_00 });
  });

  it('leaves something owed on a credit sale, and paying the rest settles it', async () => {
    const id = await product();
    const date = nextDate();
    const buyerId = (await addBuyer(member, shopId, `Invented Café ${RUN}`)).id;
    const sale = (discount: string) =>
      deferredSaleInput.safeParse({
        businessDate: date,
        buyerId: String(buyerId),
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '1',
        unitPriceCents: '20.00',
        discount,
        dueDate: '',
        idempotencyKey: randomUUID(),
      });
    expect(sale('100%').success).toBe(false);
    expect(sale('20.00').success).toBe(false);
    const given = sale('5.00');
    if (!given.success) throw new Error(JSON.stringify(given.error.issues));
    const saleId = await addDeferredSale(member, shopId, given.data);
    expect(await line('deferred_sales', saleId)).toMatchObject({ discount: 5_00, total: 15_00 });
    await addDeferredPayment(member, shopId, {
      saleId,
      businessDate: date,
      amountCents: 15_00,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    // Nothing more is owed: a further cent is refused.
    expect(
      await refusal(
        addDeferredPayment(member, shopId, {
          saleId,
          businessDate: date,
          amountCents: 1,
          notes: null,
          idempotencyKey: randomUUID(),
        }),
      ),
    ).not.toBe('no refusal');
  });
});
