import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { loadCorrectable } from '@/lib/corrections/entries';
import { closeDatabase } from '@/lib/db/client';
import { getBulkProfit } from '@/lib/reporting/bulk-profit';
import { getTaxCollected, getTotals } from '@/lib/reporting/queries';
import { addBuyer } from '@/lib/revenue/buyers';
import { getDeferredSales } from '@/lib/revenue/deferred';
import { addInvoice, getInvoice, issueInvoice, payInvoice } from '@/lib/revenue/invoices';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { invoiceInput, type InvoiceInput } from '@/lib/revenue/schemas';
import { getStatement } from '@/lib/revenue/statements';
import { addTaxRate, type TaxRate } from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, WEIGHT_SIZES, type TestType } from './products';

/**
 * Charges on invoices (migration 0017): delivery, a service, a fee, billed
 * on an invoice beside its goods. A charge is taxed, owed and paid as goods
 * are and counted as revenue, but takes no stock and has no product. Every
 * name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2179-01-01';
/** The last day this suite's rows may fall on; other suites use other years. */
const TO = '2179-12-31';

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
/** A day of its own for each invoice, so a period's totals are only that invoice's. */
function nextDate(): string {
  dateCounter += 3;
  return new Date(Date.UTC(2179, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

function _plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `charge-lines-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
async function product(): Promise<number> {
  counter += 1;
  const { id } = await addProduct(member, {
    brandName: `Charge Brand ${RUN}`,
    varietyName: `Charge Name ${RUN}-${counter}`,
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

async function buyer(): Promise<number> {
  counter += 1;
  return (await addBuyer(member, shopId, `Invented Hotel ${RUN}-${counter}`)).id;
}

async function rate(name: string, percent: string): Promise<TaxRate> {
  const added = await addTaxRate(businessOwner, { name: `${name} ${RUN}`, percent });
  rateIds.push(added.id);
  return added;
}

function form(fields: Record<string, unknown>): InvoiceInput {
  const parsed = invoiceInput.safeParse({
    businessDate: nextDate(),
    kind: 'credit',
    buyerId: '',
    dueDate: '',
    paymentTermsDays: '',
    customerReference: '',
    notes: '',
    idempotencyKey: randomUUID(),
    ...fields,
  });
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  return parsed.data;
}

const line = (productId: number, quantity: number, price: string, taxable = 'true') => ({
  productId: String(productId),
  sizeId: String(coffee.sizes.qp!),
  quantity: String(quantity),
  unitPriceCents: price,
  taxable,
});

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

const charge = (label: string, quantity: number, price: string, taxable = 'true') => ({
  charge: label,
  quantity: String(quantity),
  unitPriceCents: price,
  taxable,
});

async function onHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM product_stock WHERE product_id = $1',
    [productId],
  );
  return Number(rows[0]?.amount ?? 0);
}

describe('a charge on a cash invoice', () => {
  it('is taxed and counted as revenue with the goods, and takes no stock', async () => {
    const tax = await rate('Invented charge tax', '10');
    const goods = await product();
    const before = await onHand(goods);
    const date = nextDate();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        kind: 'cash',
        taxRateId: String(tax.id),
        // 2 × $15.00 of goods and $8.00 delivery, taxed; a $2.50 fee, not.
        lines: [
          line(goods, 2, '15.00'),
          charge('Delivery', 1, '8.00'),
          charge('Packing fee', 1, '2.50', 'false'),
        ],
      }),
    );
    const invoice = (await getInvoice(shopId, id))!;
    expect(invoice).toMatchObject({ subtotalCents: 40_50, taxCents: 3_80, totalCents: 44_30 });
    // The tax is on the taxed lines only, not on the untaxed fee.
    expect(invoice.taxedCents).toBe(38_00);
    expect(invoice.lines.map((each) => each.chargeLabel ?? null)).toEqual([
      null,
      'Delivery',
      'Packing fee',
    ]);
    // Only the goods left stock: 2 of the size, whatever it weighs.
    expect(before - (await onHand(goods))).toBe(2 * Number(WEIGHT_SIZES.QP));

    const totals = await getTotals(shopId, date, date);
    expect(totals.bulkRevenueCents).toBe(40_50);
    expect(await getTaxCollected(shopId, date, date)).toEqual([
      { name: tax.name, percent: 10, cents: 3_80 },
    ]);
    // A charge has no cost, and is not a product sale waiting for one.
    expect((await getBulkProfit(shopId, date, date)).uncostedSales).toBe(1);

    // It is changed with its invoice, never on its own.
    const { rows } = await owner.query<{ id: number }>(
      `SELECT id::int FROM bulk_sales WHERE invoice_id = $1 AND charge_label = 'Delivery'`,
      [id],
    );
    expect(await loadCorrectable(shopId, 'bulk-sale', rows[0]!.id)).toMatchObject({
      closedBecause: expect.stringContaining('Void the invoice'),
    });
  });
});

describe('a charge on a credit invoice', () => {
  it('is owed and paid as the goods are, and shows on the credit ledger and the statement', async () => {
    const goods = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        buyerId: String(buyerId),
        lines: [line(goods, 1, '20.00'), charge('Installation', 2, '12.50')],
      }),
    );
    expect(await getInvoice(shopId, id)).toMatchObject({
      totalCents: 45_00,
      outstandingCents: 45_00,
    });
    const open = await getDeferredSales(shopId, 'open', date);
    expect(open.find((sale) => sale.chargeLabel === 'Installation')).toMatchObject({
      quantity: 2,
      totalCents: 25_00,
      outstandingCents: 25_00,
    });

    await payInvoice(member, shopId, {
      invoiceId: id,
      businessDate: date,
      amountCents: 45_00,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await getInvoice(shopId, id, date)).toMatchObject({
      outstandingCents: 0,
      status: 'paid',
    });
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(45_00);
    const statement = (await getStatement(shopId, buyerId, date, date, 'UTC'))!;
    expect(statement.entries.find((entry) => entry.kind === 'invoice')).toMatchObject({
      chargeCents: 45_00,
    });
    expect(statement.closingCents).toBe(0);
  });
});

describe('a draft with a charge', () => {
  it('keeps the charge as typed, and writes it when issued', async () => {
    const goods = await product();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        kind: 'cash',
        lines: [line(goods, 1, '9.00'), charge('Call-out fee', 1, '30.00')],
      }),
      { draft: true },
    );
    const draft = (await getInvoice(shopId, id))!;
    expect(draft.draftLines[1]).toMatchObject({
      charge: 'Call-out fee',
      quantity: '1',
      unitPriceCents: '30.00',
    });
    await issueInvoice(member, shopId, id, draft.version, nextDate());
    const issued = (await getInvoice(shopId, id))!;
    expect(issued.lines.map((each) => each.chargeLabel ?? null)).toEqual([null, 'Call-out fee']);
    expect(issued.totalCents).toBe(39_00);
  });

  it('is checked as a charge: a label, a quantity and a price', () => {
    const parsed = invoiceInput.safeParse({
      businessDate: nextDate(),
      kind: 'credit',
      buyerId: '1',
      dueDate: '',
      paymentTermsDays: '',
      customerReference: '',
      notes: '',
      idempotencyKey: randomUUID(),
      lines: [charge('x'.repeat(81), 0, '0.00')],
    });
    expect(parsed.success).toBe(false);
    const paths = parsed.error!.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining(['lines.0.charge', 'lines.0.quantity', 'lines.0.unitPriceCents']),
    );
  });
});

describe('the database', () => {
  it('keeps a charge free of a product, and never turns it into goods (SC036)', async () => {
    const goods = await product();
    const date = nextDate();
    const { id } = await addInvoice(
      member,
      shopId,
      form({ businessDate: date, kind: 'cash', lines: [charge('Delivery', 1, '5.00')] }),
    );
    const { rows } = await owner.query<{ id: number; brand_id: number }>(
      `SELECT c.id::int, p.brand_id::int
         FROM bulk_sales c, products p
        WHERE c.invoice_id = $1 AND p.id = $2`,
      [id, goods],
    );
    const { id: chargeId } = rows[0]!;
    // Naming a product as well is refused. (Off an invoice it may now be
    // sold on the day's page, migration 0051: tests/integration/day-charges.test.ts.)
    await expect(
      owner.query(
        `INSERT INTO bulk_sales (shop_id, business_date, charge_label, product_id, quantity,
                                 unit_price_cents)
         VALUES ($1, $2, 'Delivery', $3, 1, 500)`,
        [shopId, date, goods],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bulk_sales_charge' });
    await expect(
      owner.query(
        `INSERT INTO deferred_sales (shop_id, business_date, buyer_id, charge_label, product_id,
                                     quantity, unit_price_cents, invoice_id)
         VALUES ($1, $2, $3, 'Delivery', $4, 1, 500, $5)`,
        [shopId, date, await buyer(), goods, id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query(`UPDATE bulk_sales SET charge_label = 'Freight' WHERE id = $1`, [chargeId]),
    ).rejects.toMatchObject({ code: 'SC036' });
  });
});
