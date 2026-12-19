import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getTaxCollected, getTotals } from '@/lib/reporting/queries';
import { getDeferredSale } from '@/lib/revenue/deferred';
import { getDay } from '@/lib/revenue/queries';
import { addSaleReturn, voidSaleReturn } from '@/lib/revenue/returns';
import { getStatement } from '@/lib/revenue/statements';
import { addBuyer } from '@/lib/revenue/buyers';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addInvoice, getInvoice } from '@/lib/revenue/invoices';
import { voidRow } from '@/lib/revenue/mutations';
import {
  addBulkSale,
  addDeferredPayment,
  addDeferredSale,
  correctBulkSale,
  correctDeferredSale,
} from '@/lib/revenue/mutations';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import {
  bulkSaleInput,
  correctBulkSaleInput,
  correctDeferredSaleInput,
  deferredPaymentInput,
  deferredSaleInput,
  invoiceInput,
  saleReturnInput,
} from '@/lib/revenue/schemas';
import { addTaxRate } from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Returns and refunds (migration 0029). A return takes some or all of one
 * sale line back; the database works out the refund as the line's share
 * after its discount, with its tax, puts restocked goods back on the shelf,
 * and either takes a cash refund off that day's revenue and tax or, on a
 * credit sale, takes it off what the buyer owes. Every name and figure is
 * invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2162-01-01';
const TO = '2162-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let coffee: TestType;
const userIds: string[] = [];
const rateIds: number[] = [];
const RUN = randomUUID().slice(0, 8);

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 2;
  return new Date(Date.UTC(2162, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `returns-${randomUUID()}@authtest.local`;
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
    brandName: `Return Brand ${RUN}`,
    varietyName: `Return Name ${RUN}-${counter}`,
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

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof LedgerRefusalError) return error.reason;
    return (error as { code?: string }).code ?? String(error);
  }
  return 'no refusal';
}

async function clear(): Promise<void> {
  for (const table of [
    'deferred_payments',
    'bulk_sales',
    'deferred_sales',
    'stock_movements',
    'invoices',
  ]) {
    if (table === 'deferred_payments') {
      // The stock a return put back goes first: it names its return.
      await owner.query('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_delete');
      await owner.query(
        'DELETE FROM stock_movements WHERE sale_return_id IS NOT NULL AND business_date BETWEEN $1 AND $2',
        [FROM, TO],
      );
      await owner.query('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_delete');
      await owner.query('ALTER TABLE sale_returns DISABLE TRIGGER sale_returns_no_delete');
      await owner.query('DELETE FROM sale_returns WHERE business_date BETWEEN $1 AND $2', [
        FROM,
        TO,
      ]);
      await owner.query('ALTER TABLE sale_returns ENABLE TRIGGER sale_returns_no_delete');
    }
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE business_date BETWEEN $1 AND $2`, [FROM, TO]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE product_prices DISABLE TRIGGER product_prices_no_delete');
  await owner.query(
    `DELETE FROM product_prices WHERE product_id IN
       (SELECT p.id FROM products p JOIN brands b ON b.id = p.brand_id
         WHERE b.name LIKE 'Return Brand %')`,
  );
  await owner.query('ALTER TABLE product_prices ENABLE TRIGGER product_prices_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date')
            BETWEEN $1 AND $2`,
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

async function onHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT shop_on_hand($1, $2, NULL)::text AS amount',
    [shopId, productId],
  );
  return Number(rows[0]!.amount);
}

async function sell(
  productId: number,
  date: string,
  fields: { quantity: string; price: string; discount?: string },
): Promise<number> {
  return addBulkSale(
    member,
    shopId,
    bulkSaleInput.parse({
      businessDate: date,
      productId,
      sizeId: coffee.sizes.qp!,
      quantity: fields.quantity,
      unitPriceCents: fields.price,
      discount: fields.discount ?? '',
      idempotencyKey: randomUUID(),
    }),
  );
}

function giveBack(
  saleKind: 'bulk' | 'deferred',
  saleId: number,
  date: string,
  quantity: number,
  extra: { refundMethod?: 'cash' | 'account'; restock?: boolean } = {},
) {
  return addSaleReturn(
    member,
    shopId,
    saleReturnInput.parse({
      saleKind,
      saleId,
      businessDate: date,
      quantity: String(quantity),
      refundMethod: extra.refundMethod ?? 'cash',
      restock: extra.restock ?? true,
      reason: 'Invented: wrong roast',
      idempotencyKey: randomUUID(),
    }),
  );
}

async function refund(id: number) {
  const { rows } = await owner.query<{ cents: number; tax: number; version: number }>(
    `SELECT refund_cents::int AS cents, refund_tax_cents::int AS tax, version
       FROM sale_returns WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

describe('a return of a product sale', () => {
  it('refunds the share after the discount, rounded half up, and every return adds up to the line', async () => {
    const id = await product();
    const date = nextDate();
    // 3 × $10.00 less $0.01 is $29.99; a third is 999.67 cents.
    const saleId = await sell(id, date, { quantity: '3', price: '10.00', discount: '0.01' });
    const first = await giveBack('bulk', saleId, date, 1);
    const second = await giveBack('bulk', saleId, date, 1);
    const third = await giveBack('bulk', saleId, date, 1);
    expect((await refund(first)).cents).toBe(10_00); // round(999.67)
    expect((await refund(second)).cents).toBe(9_99); // round(1999.33) - 1000
    expect((await refund(third)).cents).toBe(10_00); // 2999 - 1999
    // Nothing more can come back.
    expect(await refusal(giveBack('bulk', saleId, date, 1))).toBe('return_too_many');
  });

  it('comes off that day’s revenue, and the goods go back on the shelf', async () => {
    const id = await product();
    const saleDate = nextDate();
    const backDate = nextDate();
    const before = await onHand(id);
    await sell(id, saleDate, { quantity: '4', price: '5.00' });
    const saleId = Number(
      (await owner.query('SELECT max(id) AS id FROM bulk_sales WHERE product_id = $1', [id]))
        .rows[0]!.id,
    );
    expect(await onHand(id)).toBe(before - 4 * 112);
    await giveBack('bulk', saleId, backDate, 2);
    expect(await onHand(id)).toBe(before - 2 * 112);
    // The sale's day keeps its revenue; the day the money went back loses it.
    expect((await getTotals(shopId, saleDate, saleDate)).bulkRevenueCents).toBe(20_00);
    expect((await getTotals(shopId, backDate, backDate)).bulkRevenueCents).toBe(-10_00);
    const day = await getDay(shopId, backDate);
    expect(day.bulkRevenueCents).toBe(-10_00);
    expect(day.returns).toEqual([
      expect.objectContaining({ saleId, quantity: 2, refundCents: 10_00, refundMethod: 'cash' }),
    ]);
  });

  it('may leave the goods off the shelf, and voiding the return undoes it all', async () => {
    const id = await product();
    const date = nextDate();
    const saleId = await sell(id, date, { quantity: '2', price: '7.50' });
    const before = await onHand(id);
    const kept = await giveBack('bulk', saleId, date, 1, { restock: false });
    expect(await onHand(id)).toBe(before);
    const shelved = await giveBack('bulk', saleId, date, 1);
    expect(await onHand(id)).toBe(before + 112);
    expect((await getTotals(shopId, date, date)).bulkRevenueCents).toBe(0);

    // A member cannot void; an administrator can, with a reason.
    await expect(
      voidSaleReturn(member, shopId, shelved, 1, 'Invented mistake', date),
    ).rejects.toThrow();
    await voidSaleReturn(admin, shopId, shelved, 1, 'Invented mistake', date);
    expect(await onHand(id)).toBe(before);
    expect((await getTotals(shopId, date, date)).bulkRevenueCents).toBe(7_50);
    await voidSaleReturn(admin, shopId, kept, 1, 'Invented mistake', date);
    expect((await getTotals(shopId, date, date)).bulkRevenueCents).toBe(15_00);
  });

  it('keeps the sale: it cannot be voided, or corrected below what came back', async () => {
    const id = await product();
    const date = nextDate();
    const saleId = await sell(id, date, { quantity: '3', price: '4.00' });
    await giveBack('bulk', saleId, date, 2);
    expect(await refusal(voidRow(admin, shopId, 'bulk_sales', saleId, 1, 'Invented', date))).toBe(
      'return_too_many',
    );
    expect(
      await refusal(
        correctBulkSale(
          admin,
          shopId,
          correctBulkSaleInput.parse({
            id: saleId,
            version: 1,
            productId: id,
            sizeId: coffee.sizes.qp!,
            quantity: '1',
            unitPriceCents: '4.00',
          }),
          date,
          'Invented recount',
        ),
      ),
    ).toBe('return_too_many');
  });

  it('is of a sale that stands, on or after its date', async () => {
    const id = await product();
    const date = nextDate();
    const saleId = await sell(id, date, { quantity: '1', price: '4.00' });
    const earlier = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(await refusal(giveBack('bulk', saleId, earlier, 1))).toBe('return_not_of_sale');
    // Only a credit sale can be taken off an account.
    expect(await refusal(giveBack('bulk', saleId, date, 1, { refundMethod: 'account' }))).not.toBe(
      'no refusal',
    );
  });

  it('is fixed once written, and its stock is written only with it (SC066)', async () => {
    const id = await product();
    const date = nextDate();
    const saleId = await sell(id, date, { quantity: '2', price: '4.00' });
    const returnId = await giveBack('bulk', saleId, date, 1);
    const app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
    const client = await app.connect();
    const attempt = async (sql: string, params: unknown[]) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [admin.id]);
      await client.query(`SELECT set_config('app.actor_role', 'admin', true)`);
      const error = await client.query(sql, params).catch((caught: { code?: string }) => caught);
      await client.query('ROLLBACK');
      return (error as { code?: string }).code;
    };
    try {
      expect(await attempt('UPDATE sale_returns SET quantity = 2 WHERE id = $1', [returnId])).toBe(
        'SC066',
      );
      expect(
        await attempt('UPDATE sale_returns SET refund_cents = 1 WHERE id = $1', [returnId]),
      ).toBe('SC066');
      expect(
        await attempt(
          `UPDATE stock_movements SET voided_at = now(), void_reason = 'x'
            WHERE sale_return_id = $1`,
          [returnId],
        ),
      ).toBe('SC066');
      expect(
        await attempt(
          `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, sale_return_id)
           VALUES ($1, $2, $3, 'return', 1, $4)`,
          [shopId, date, id, returnId],
        ),
      ).toBe('SC066');
    } finally {
      client.release();
      await app.end();
    }
  });
});

describe('a return of a credit sale', () => {
  async function creditSale(quantity: string, price: string) {
    const id = await product();
    const date = nextDate();
    const buyerId = (await addBuyer(member, shopId, `Invented Deli ${RUN}-${counter}`)).id;
    const saleId = await addDeferredSale(
      member,
      shopId,
      deferredSaleInput.parse({
        businessDate: date,
        buyerId: String(buyerId),
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity,
        unitPriceCents: price,
        dueDate: '',
        idempotencyKey: randomUUID(),
      }),
    );
    return { id, date, buyerId, saleId };
  }

  function pay(saleId: number, date: string, amount: string) {
    return addDeferredPayment(
      member,
      shopId,
      deferredPaymentInput.parse({
        saleId: String(saleId),
        businessDate: date,
        amountCents: amount,
        idempotencyKey: randomUUID(),
      }),
    );
  }

  it('taken off the account lowers what is owed, and what can still be paid', async () => {
    const { date, buyerId, saleId } = await creditSale('4', '10.00');
    await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    expect(await getDeferredSale(shopId, saleId, date)).toMatchObject({
      totalCents: 40_00,
      returnedCents: 10_00,
      outstandingCents: 30_00,
    });
    // Paying the original total is now an overpayment.
    expect(await refusal(pay(saleId, date, '40.00'))).toBe('overpayment');
    await pay(saleId, date, '30.00');
    expect((await getDeferredSale(shopId, saleId, date))!.outstandingCents).toBe(0);
    // No revenue moved: the return was never paid for.
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(30_00);
    const statement = (await getStatement(shopId, buyerId, date, date, 'UTC'))!;
    expect(statement.entries.map((entry) => [entry.kind, entry.creditCents])).toEqual(
      expect.arrayContaining([['return', 10_00]]),
    );
    expect(statement.closingCents).toBe(0);
    // Nothing is left owed, so another comes back in cash, out of what was
    // paid (migration 0041), and the account stays settled.
    const more = await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    const { rows } = await owner.query<{ cash: number }>(
      'SELECT cash_back_cents::int AS cash FROM sale_returns WHERE id = $1',
      [more],
    );
    expect(rows[0]!.cash).toBe(10_00);
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(20_00);
    expect((await getStatement(shopId, buyerId, date, date, 'UTC'))!.closingCents).toBe(0);
    // All of it can come back: the rest of what was paid goes back in cash.
    await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    expect((await getDeferredSale(shopId, saleId, date))!.outstandingCents).toBe(0);
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(0);
  });

  it('paid back in cash is at most what was paid, and comes off that day’s revenue', async () => {
    const { date, saleId } = await creditSale('2', '10.00');
    expect(await refusal(giveBack('deferred', saleId, date, 1))).toBe('refund_too_large');
    await pay(saleId, date, '20.00');
    await giveBack('deferred', saleId, date, 1);
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(10_00);
    // Owed stays nothing: the goods and the money both went back.
    expect((await getDeferredSale(shopId, saleId, date))!.outstandingCents).toBe(0);
  });

  it('on a taxed credit invoice gives the tax back too', async () => {
    const id = await product();
    const date = nextDate();
    const tax = await addTaxRate(businessOwner, { name: `Invented levy ${RUN}`, percent: '10' });
    rateIds.push(tax.id);
    const buyerId = (await addBuyer(member, shopId, `Invented Bakery ${RUN}`)).id;
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoiceInput.parse({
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
            quantity: '3',
            unitPriceCents: '10.00',
            taxable: 'true',
          },
        ],
      }),
    );
    const invoice = (await getInvoice(shopId, invoiceId))!;
    const saleId = invoice.lines[0]!.id;
    const back = await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    expect(await refund(back)).toMatchObject({ cents: 10_00, tax: 1_00 });
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({
      totalCents: 33_00,
      returnedCents: 11_00,
      outstandingCents: 22_00,
    });
    // Paid in full, the tax collected is on what was kept.
    await pay(saleId, date, '22.00');
    const collected = await getTaxCollected(shopId, date, date);
    expect(collected.find((row) => row.name === `Invented levy ${RUN}`)?.cents).toBe(2_00);
  });
});

describe('a sale line with a return standing (review, 2026-12-18)', () => {
  function correctSale(
    saleId: number,
    productId: number,
    date: string,
    quantity: string,
    price: string,
  ) {
    return correctBulkSale(
      admin,
      shopId,
      correctBulkSaleInput.parse({
        id: saleId,
        version: 1,
        productId,
        sizeId: coffee.sizes.qp!,
        quantity,
        unitPriceCents: price,
      }),
      date,
      'Invented correction',
    );
  }

  it('keeps what was sold and its price, so refunds and stock stay true (SC081)', async () => {
    const id = await product();
    const other = await product();
    const date = nextDate();
    const saleId = await sell(id, date, { quantity: '2', price: '10.00' });
    await giveBack('bulk', saleId, date, 1);
    // Repriced, the refund already given would be more than the item now cost.
    expect(await refusal(correctSale(saleId, id, date, '2', '2.00'))).toBe('return_line_fixed');
    // Moved to another product, the goods put back would be on the wrong shelf.
    expect(await refusal(correctSale(saleId, other, date, '2', '10.00'))).toBe('return_line_fixed');
    // How many were sold can still be put right: the refunds still add up.
    await correctSale(saleId, id, date, '3', '10.00');
    await giveBack('bulk', saleId, date, 2);
    expect((await getTotals(shopId, date, date)).bulkRevenueCents).toBe(0);
  });

  it('keeps a credit sale’s price while part of it is off the account', async () => {
    const id = await product();
    const date = nextDate();
    const buyerId = (await addBuyer(member, shopId, `Invented Grocer ${RUN}-${counter}`)).id;
    const saleId = await addDeferredSale(
      member,
      shopId,
      deferredSaleInput.parse({
        businessDate: date,
        buyerId: String(buyerId),
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '2',
        unitPriceCents: '50.00',
        dueDate: '',
        idempotencyKey: randomUUID(),
      }),
    );
    await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    const corrected = correctDeferredSale(
      admin,
      shopId,
      correctDeferredSaleInput.parse({
        id: saleId,
        version: 1,
        businessDate: date,
        buyerId: String(buyerId),
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity: '2',
        unitPriceCents: '10.00',
        dueDate: '',
      }),
      'Invented reprice',
    );
    expect(await refusal(corrected)).toBe('return_line_fixed');
    expect((await getDeferredSale(shopId, saleId, date))!.outstandingCents).toBe(50_00);
  });
});

describe('a credit sale paid in part (review, 2026-12-18)', () => {
  async function creditSale(quantity: string, price: string) {
    const id = await product();
    const date = nextDate();
    const buyerId = (await addBuyer(member, shopId, `Invented Florist ${RUN}-${counter}`)).id;
    const saleId = await addDeferredSale(
      member,
      shopId,
      deferredSaleInput.parse({
        businessDate: date,
        buyerId: String(buyerId),
        productId: id,
        sizeId: coffee.sizes.qp!,
        quantity,
        unitPriceCents: price,
        dueDate: '',
        idempotencyKey: randomUUID(),
      }),
    );
    return { id, date, buyerId, saleId };
  }

  function pay(saleId: number, date: string, amount: string) {
    return addDeferredPayment(
      member,
      shopId,
      deferredPaymentInput.parse({
        saleId: String(saleId),
        businessDate: date,
        amountCents: amount,
        idempotencyKey: randomUUID(),
      }),
    );
  }

  it('takes back one item: what is owed comes off the account, the rest back in cash', async () => {
    const { date, buyerId, saleId } = await creditSale('1', '100.00');
    await pay(saleId, date, '40.00');
    const back = await giveBack('deferred', saleId, date, 1, { refundMethod: 'account' });
    const { rows } = await owner.query<{ cash: number; tax: number }>(
      `SELECT cash_back_cents::int AS cash, cash_back_tax_cents::int AS tax
         FROM sale_returns WHERE id = $1`,
      [back],
    );
    expect(rows[0]).toEqual({ cash: 40_00, tax: 0 });
    expect(await getDeferredSale(shopId, saleId, date)).toMatchObject({
      returnedCents: 60_00,
      outstandingCents: 0,
    });
    // The 40.00 paid came in and went back out the same day.
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(0);
    const statement = (await getStatement(shopId, buyerId, date, date, 'UTC'))!;
    expect(statement.closingCents).toBe(0);
  });

  it('keeps a payment that was refunded in cash: it cannot be voided first (SC083)', async () => {
    const { date, saleId } = await creditSale('1', '50.00');
    const payId = await pay(saleId, date, '50.00');
    await giveBack('deferred', saleId, date, 1);
    expect(
      await refusal(
        voidRow(admin, shopId, 'deferred_payments', Number(payId), 1, 'Invented bounced', date),
      ),
    ).toBe('refund_needs_payment');
    expect((await getDeferredSale(shopId, saleId, date))!.outstandingCents).toBe(0);
  });

  it('leaves the tax of earlier payments as it was when a return comes later', async () => {
    const id = await product();
    const first = nextDate();
    const later = nextDate();
    const tax = await addTaxRate(businessOwner, { name: `Invented duty ${RUN}`, percent: '15' });
    rateIds.push(tax.id);
    const buyerId = (await addBuyer(member, shopId, `Invented Kiosk ${RUN}`)).id;
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoiceInput.parse({
        businessDate: first,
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
            quantity: '3',
            unitPriceCents: '0.10',
            taxable: 'true',
          },
        ],
      }),
    );
    // 3 × 0.10 is 0.30 with 0.05 tax (15%, half up): 0.35 owed.
    const saleId = (await getInvoice(shopId, invoiceId))!.lines[0]!.id;
    const payId = Number(await pay(saleId, first, '0.21'));
    const taxOf = async (payment: number) =>
      Number(
        (
          await owner.query<{ tax: string }>(
            'SELECT tax_cents::text AS tax FROM deferred_payment_revenue WHERE payment_id = $1',
            [payment],
          )
        ).rows[0]!.tax,
      );
    expect(await taxOf(payId)).toBe(3);
    await giveBack('deferred', saleId, later, 1, { refundMethod: 'account' });
    // The first day's figures do not move.
    expect(await taxOf(payId)).toBe(3);
    // Paid off, the tax collected is what is owed after the return: 0.03.
    const rest = Number(await pay(saleId, later, '0.02'));
    expect((await taxOf(payId)) + (await taxOf(rest))).toBe(3);
  });
});
