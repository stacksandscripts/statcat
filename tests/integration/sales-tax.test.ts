import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getTaxCollected, getTotals } from '@/lib/reporting/queries';
import { addBuyer, getBuyerDetails, saveBuyerDetails } from '@/lib/revenue/buyers';
import { getDeferredSales } from '@/lib/revenue/deferred';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addInvoice, getInvoice, issueInvoice, payInvoice } from '@/lib/revenue/invoices';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { invoiceInput, type InvoiceInput } from '@/lib/revenue/schemas';
import {
  addTaxRate,
  listTaxRates,
  TaxRateRefusedError,
  taxRateInput,
  updateTaxRate,
  type TaxRate,
} from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Sales tax on invoices (migration 0016): the owner's rates, a line taxed at
 * the invoice's rate or not at all, what a credit buyer owes with the tax,
 * each payment's share of the tax, and tax kept out of revenue. Every name
 * and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2177-01-01';
/** The last day this suite's rows may fall on; other suites use other years. */
const TO = '2177-12-31';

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
  return new Date(Date.UTC(2177, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

function plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `sales-tax-${randomUUID()}@authtest.local`;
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
    brandName: `Tax Brand ${RUN}`,
    varietyName: `Tax Name ${RUN}-${counter}`,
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
  return (await addBuyer(member, shopId, `Invented Caterer ${RUN}-${counter}`)).id;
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

describe('tax rates', () => {
  it('are set by the owner only, under names of their own, and switched off rather than deleted', async () => {
    await expect(
      addTaxRate(member, { name: `Not mine ${RUN}`, percent: '5' }),
    ).rejects.toMatchObject({ reason: 'owner_only' });

    const state = await rate('Invented state tax', '8.875');
    expect(state).toMatchObject({ percent: 8.875, isActive: true, version: 1 });
    await expect(rate('INVENTED STATE TAX', '4')).rejects.toBeInstanceOf(TaxRateRefusedError);
    expect(taxRateInput.safeParse({ name: 'Over', percent: '100.5' }).success).toBe(false);
    expect(taxRateInput.safeParse({ name: 'Fine', percent: '8.875' }).success).toBe(true);

    const off = await updateTaxRate(businessOwner, state.id, state.version, {
      name: state.name,
      percent: '8.875',
      isActive: false,
    });
    expect(off).toMatchObject({ isActive: false, version: 2 });
    await expect(
      updateTaxRate(businessOwner, state.id, state.version, {
        name: state.name,
        percent: '9',
        isActive: true,
      }),
    ).rejects.toMatchObject({ reason: 'stale' });
    expect((await listTaxRates()).find((each) => each.id === state.id)).toMatchObject({
      isActive: false,
    });
  });
});

describe('a cash invoice with sales tax', () => {
  it('taxes each taxable line, rounded half up to the cent, and keeps the rate it was issued at', async () => {
    const tax = await rate('Invented city tax', '8.875');
    const goods = await product();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        kind: 'cash',
        taxRateId: String(tax.id),
        lines: [
          // 3 × $3.00 = $9.00; 8.875% is 79.875 cents, so 80.
          line(goods, 3, '3.00'),
          // 1 × $2.00 at 8.875% is 17.75 cents, so 18.
          line(goods, 1, '2.00'),
          line(goods, 2, '5.00', 'false'),
        ],
      }),
    );
    const invoice = (await getInvoice(shopId, id))!;
    expect(invoice).toMatchObject({
      taxRateId: tax.id,
      taxName: tax.name,
      taxPercent: 8.875,
      subtotalCents: 21_00,
      taxCents: 98,
      totalCents: 21_98,
      paidCents: 21_98,
      status: 'paid',
    });
    expect(invoice.lines.map((each) => [each.taxPercent, each.taxCents])).toEqual([
      [8.875, 80],
      [8.875, 18],
      [0, 0],
    ]);

    // Repricing the rate changes no invoice already issued.
    await updateTaxRate(businessOwner, tax.id, tax.version, {
      name: tax.name,
      percent: '10',
      isActive: true,
    });
    expect((await getInvoice(shopId, id))!.taxPercent).toBe(8.875);
    await expect(
      owner.query('UPDATE invoices SET tax_percent = 10 WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC045' });

    // Revenue is the goods; the tax is reported apart.
    const totals = await getTotals(shopId, invoice.businessDate, invoice.businessDate);
    expect(totals.bulkRevenueCents).toBe(21_00);
    expect(await getTaxCollected(shopId, invoice.businessDate, invoice.businessDate)).toEqual([
      { name: tax.name, percent: 8.875, cents: 98 },
    ]);
  });

  it('refuses a line taxed at any rate but the invoice’s, and never taxes a sale off one (SC047)', async () => {
    const tax = await rate('Invented county tax', '5');
    const goods = await product();
    const { id } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', taxRateId: String(tax.id), lines: [line(goods, 1, '4.00')] }),
    );
    await expect(
      owner.query('UPDATE bulk_sales SET tax_percent = 7 WHERE invoice_id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC047' });
    // A sale off an invoice is never taxed.
    const { rows } = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'bulk_sales_tax_percent'`,
    );
    expect(rows[0]?.def).toContain('invoice_id IS NOT NULL');
  });
});

describe('a credit invoice with sales tax', () => {
  it('is owed with its tax, and each payment carries its share of the tax, which is not revenue', async () => {
    const tax = await rate('Invented sales tax', '10');
    const goods = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        buyerId: String(buyerId),
        taxRateId: String(tax.id),
        // $33.33 + $3.33 tax, and $10.00 untaxed: owed $46.66.
        lines: [line(goods, 1, '33.33'), line(goods, 1, '10.00', 'false')],
      }),
    );
    expect(await getInvoice(shopId, id)).toMatchObject({
      subtotalCents: 43_33,
      taxCents: 3_33,
      totalCents: 46_66,
      outstandingCents: 46_66,
    });
    const credit = (await getDeferredSales(shopId, 'open', date)).filter((sale) =>
      [36_66, 10_00].includes(sale.totalCents),
    );
    expect(credit.map((sale) => sale.taxCents).sort()).toEqual([0, 3_33]);

    // More than it comes to with its tax is refused.
    await expect(
      payInvoice(member, shopId, {
        invoiceId: id,
        businessDate: date,
        amountCents: 46_67,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(LedgerRefusalError);

    // $20.00 now pays the oldest line, the taxed one, in part; the rest later.
    const later = plusDays(date, 1);
    await payInvoice(member, shopId, {
      invoiceId: id,
      businessDate: date,
      amountCents: 20_00,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    await payInvoice(member, shopId, {
      invoiceId: id,
      businessDate: later,
      amountCents: 26_66,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await getInvoice(shopId, id, later)).toMatchObject({
      outstandingCents: 0,
      status: 'paid',
    });

    // $20.00 of $36.66 owed with $3.33 tax carries floor(20.00 × 3.33 / 36.66) = $1.81.
    const first = await getTaxCollected(shopId, date, date);
    expect(first).toEqual([{ name: tax.name, percent: 10, cents: 1_81 }]);
    expect((await getTotals(shopId, date, date)).deferredRevenueCents).toBe(18_19);
    // The payment that settles it carries the rest, so the parts add up.
    expect(await getTaxCollected(shopId, later, later)).toEqual([
      { name: tax.name, percent: 10, cents: 1_52 },
    ]);
    expect((await getTotals(shopId, date, later)).deferredRevenueCents).toBe(43_33);
  });

  it('refuses a repricing below what was paid, counting the tax (SC006)', async () => {
    const tax = await rate('Invented reprice tax', '10');
    const goods = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        buyerId: String(buyerId),
        taxRateId: String(tax.id),
        lines: [line(goods, 1, '10.00')],
      }),
    );
    await payInvoice(member, shopId, {
      invoiceId: id,
      businessDate: date,
      amountCents: 10_50,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    // $9.60 with its 96 cents of tax is $10.56: still covers the $10.50 paid.
    await owner.query('UPDATE deferred_sales SET unit_price_cents = 960 WHERE invoice_id = $1', [
      id,
    ]);
    // $9.50 with 95 cents is $10.45, less than was paid.
    await expect(
      owner.query('UPDATE deferred_sales SET unit_price_cents = 950 WHERE invoice_id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC006' });
  });
});

describe('a draft with sales tax', () => {
  it('is taxed at the rate as it stands when issued, and never at one switched off or to an exempt buyer (SC047)', async () => {
    const tax = await rate('Invented draft tax', '5');
    const goods = await product();
    const buyerId = await buyer();
    const draftOf = async () =>
      addInvoice(
        member,
        shopId,
        form({
          buyerId: String(buyerId),
          taxRateId: String(tax.id),
          lines: [line(goods, 2, '10.00'), line(goods, 1, '1.00', 'false')],
        }),
        { draft: true },
      );
    const { id } = await draftOf();
    const draft = (await getInvoice(shopId, id))!;
    expect(draft).toMatchObject({ taxRateId: tax.id, taxName: null, taxPercent: null });
    expect(draft.draftLines.map((each) => each.taxable ?? null)).toEqual([null, 'false']);

    const repriced = await updateTaxRate(businessOwner, tax.id, tax.version, {
      name: tax.name,
      percent: '6',
      isActive: true,
    });
    await issueInvoice(member, shopId, id, draft.version, nextDate());
    expect(await getInvoice(shopId, id)).toMatchObject({
      taxPercent: 6,
      subtotalCents: 21_00,
      taxCents: 1_20,
      totalCents: 22_20,
    });

    // Switched off since the draft was saved.
    const second = await draftOf();
    await updateTaxRate(businessOwner, tax.id, repriced.version, {
      name: tax.name,
      percent: '6',
      isActive: false,
    });
    const secondDraft = (await getInvoice(shopId, second.id))!;
    await expect(
      issueInvoice(member, shopId, second.id, secondDraft.version, nextDate()),
    ).rejects.toMatchObject({ reason: 'invoice_tax' });
    expect((await getInvoice(shopId, second.id))!.draft).toBe(true);

    // An exempt buyer is charged none, and the invoice says why.
    const exemptTax = await rate('Invented exempt tax', '5');
    const opened = (await getBuyerDetails(shopId, buyerId))!;
    await saveBuyerDetails(member, shopId, { ...opened, taxExemptNumber: 'EX-INVENTED-42' });
    await expect(
      addInvoice(
        member,
        shopId,
        form({
          buyerId: String(buyerId),
          taxRateId: String(exemptTax.id),
          lines: [line(goods, 1, '1.00')],
        }),
      ),
    ).rejects.toMatchObject({ reason: 'invoice_tax' });
    const { id: untaxed } = await addInvoice(
      member,
      shopId,
      form({ buyerId: String(buyerId), lines: [line(goods, 1, '1.00')] }),
    );
    expect((await getInvoice(shopId, untaxed))!.billTo).toMatchObject({
      taxExemptNumber: 'EX-INVENTED-42',
    });
  });
});
