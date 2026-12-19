import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { addBuyer } from '@/lib/revenue/buyers';
import { addInvoice, payInvoice } from '@/lib/revenue/invoices';
import { addDeferredSale, voidRow, writeOffDeferredSale } from '@/lib/revenue/mutations';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { deferredSaleInput, invoiceInput } from '@/lib/revenue/schemas';
import { getStatement } from '@/lib/revenue/statements';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Customer statements: one buyer's opening balance, the credit invoices,
 * credit sales, payments and write-offs of a period, the closing balance and
 * its age. Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2178-01-01';
/** The last day this suite's rows may fall on; other suites use other years. */
const TO = '2178-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let coffee: TestType;
const userIds: string[] = [];
const RUN = randomUUID().slice(0, 8);

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `statements-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

async function product(): Promise<number> {
  const { id } = await addProduct(member, {
    brandName: `Statement Brand ${RUN}`,
    varietyName: `Statement Name ${RUN}`,
    typeId: coffee.id,
    costCents: null,
  });
  await receiveStock(member, shopId, {
    businessDate: FROM,
    productId: id,
    amount: '100000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

async function invoice(
  buyerId: number,
  goods: number,
  businessDate: string,
  dueDate: string,
  price: string,
) {
  const parsed = invoiceInput.parse({
    businessDate,
    kind: 'credit',
    buyerId: String(buyerId),
    dueDate,
    paymentTermsDays: '',
    customerReference: '',
    notes: '',
    idempotencyKey: randomUUID(),
    lines: [
      {
        productId: String(goods),
        sizeId: String(coffee.sizes.qp!),
        quantity: '2',
        unitPriceCents: price,
      },
    ],
  });
  return addInvoice(member, shopId, parsed);
}

async function pay(invoiceId: number, businessDate: string, amountCents: number) {
  await payInvoice(member, shopId, {
    invoiceId,
    businessDate,
    amountCents,
    notes: null,
    idempotencyKey: randomUUID(),
  });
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
  coffee = await testType(admin, 'weight');
});

afterAll(async () => {
  await clear();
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

describe('a customer statement', () => {
  it('opens with what was owed, lists the period, closes with what is owed and how late it is', async () => {
    const goods = await product();
    const buyerId = (await addBuyer(member, shopId, `Invented Bistro ${RUN}`)).id;
    const other = (await addBuyer(member, shopId, `Invented Deli ${RUN}`)).id;

    // Before the period: invoice A, 2 × $15.00, due 10 January.
    const a = await invoice(buyerId, goods, '2178-01-03', '2178-01-10', '15.00');
    // In it: $10.00 paid on A, and a $1.00 payment that is voided.
    await pay(a.id, '2178-01-15', 10_00);
    await pay(a.id, '2178-01-16', 1_00);
    const { rows: stray } = await owner.query<{ id: number; version: number }>(
      `SELECT id::int, version FROM deferred_payments WHERE business_date = '2178-01-16'`,
    );
    await voidRow(
      admin,
      shopId,
      'deferred_payments',
      stray[0]!.id,
      stray[0]!.version,
      'Entered twice',
      '2178-01-16',
    );
    // Invoice B, 2 × $10.00, due 3 March, $5.00 of it paid.
    const b = await invoice(buyerId, goods, '2178-02-01', '2178-03-03', '10.00');
    await pay(b.id, '2178-02-10', 5_00);
    // A $7.00 credit sale off any invoice, written off.
    const sale = await addDeferredSale(
      member,
      shopId,
      deferredSaleInput.parse({
        businessDate: '2178-02-05',
        buyerId: String(buyerId),
        productId: String(goods),
        sizeId: String(coffee.sizes.qp!),
        quantity: '1',
        unitPriceCents: '7.00',
        dueDate: '',
        notes: '',
        idempotencyKey: randomUUID(),
      }),
    );
    await writeOffDeferredSale(admin, shopId, sale, 1, 'Closed down', '2178-02-05');
    // After the period: a payment the statement does not see.
    await pay(b.id, '2178-03-05', 3_00);
    // Another buyer's invoice is not on it.
    await invoice(other, goods, '2178-01-20', '2178-01-20', '50.00');

    const statement = await getStatement(shopId, buyerId, '2178-01-10', '2178-02-28', 'UTC');
    expect(statement).toMatchObject({
      buyerName: `Invented Bistro ${RUN}`,
      openingCents: 30_00,
      closingCents: 35_00,
    });
    const numbers = (
      await owner.query<{ number: string }>(
        'SELECT number FROM invoices WHERE id = ANY($1) ORDER BY id',
        [[a.id, b.id]],
      )
    ).rows.map((row) => row.number);
    expect(statement!.entries).toEqual([
      expect.objectContaining({
        date: '2178-01-15',
        kind: 'payment',
        reference: numbers[0],
        creditCents: 10_00,
        balanceCents: 20_00,
      }),
      expect.objectContaining({
        date: '2178-02-01',
        kind: 'invoice',
        reference: numbers[1],
        dueDate: '2178-03-03',
        chargeCents: 20_00,
        balanceCents: 40_00,
      }),
      expect.objectContaining({
        date: '2178-02-05',
        kind: 'sale',
        chargeCents: 7_00,
        balanceCents: 47_00,
      }),
      expect.objectContaining({
        date: '2178-02-05',
        kind: 'write_off',
        creditCents: 7_00,
        balanceCents: 40_00,
      }),
      expect.objectContaining({
        date: '2178-02-10',
        kind: 'payment',
        creditCents: 5_00,
        balanceCents: 35_00,
      }),
    ]);
    expect(statement!.entries[2]!.reference).toContain(`Statement Name ${RUN}`);
    // A owes $20.00, 49 days past its due date; B $15.00, not yet due.
    expect(statement!.ageing).toEqual({
      current: 15_00,
      '1-30': 0,
      '31-60': 20_00,
      '61-90': 0,
      '90+': 0,
    });

    // The whole year: nothing before it, and the March payment too.
    const year = await getStatement(shopId, buyerId, FROM, TO, 'UTC');
    expect(year).toMatchObject({ openingCents: 0, closingCents: 32_00 });
  });

  it("is not given for another shop's buyer", async () => {
    expect(await getStatement(shopId, 999_999_999, FROM, TO, 'UTC')).toBeNull();
  });
});
