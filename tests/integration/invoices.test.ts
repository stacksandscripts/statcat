import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { addBuyer } from '@/lib/revenue/buyers';
import {
  addInvoice,
  getInvoice,
  listInvoices,
  payInvoice,
  voidInvoice,
} from '@/lib/revenue/invoices';
import { correctDeferredSale, voidRow, writeOffDeferredSale } from '@/lib/revenue/mutations';
import { addProduct, addProductType, receiveStock } from '@/lib/revenue/products';
import { getDayHistory } from '@/lib/revenue/queries';
import type { InvoiceInput } from '@/lib/revenue/schemas';
import { readBusinessSettings } from '@/lib/settings/business';
import { listShops } from '@/lib/shops/shops';
import { countOverdueInvoices } from '@/lib/reporting/rail';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';
import { can } from '@/lib/auth/authorize';
import { pdfText } from '../unit/pdf-text';

// The PDF route's caller and shop come from the request's cookie; here they
// are stand-ins, as in export-routes.test.ts. The invoice is real.
const caller = vi.hoisted(() => ({
  principal: null as import('@/lib/auth/authorize').Principal | null,
  shop: { id: 0, name: '' },
  activity: [] as unknown[][],
}));
vi.mock('@/lib/auth/current', () => ({
  authorize: async (capability: import('@/lib/auth/authorize').Capability) => {
    if (!caller.principal) return { ok: false, status: 401 };
    if (!can(caller.principal, capability)) return { ok: false, status: 403 };
    return { ok: true, principal: caller.principal };
  },
  requestMeta: async () => ({}),
}));
vi.mock('@/lib/shops/current', () => ({ currentShop: async () => caller.shop }));
vi.mock('@/lib/activity', () => ({
  recordActivity: async (...args: unknown[]) => {
    caller.activity.push(args);
  },
}));
const invoicePdf = await import('@/app/api/invoices/[id]/pdf/route');

/**
 * Invoices (migration 0008): several lines of one sale under one number, from
 * the business's one series. The lines are ordinary product or credit sales;
 * the invoice is what they share. Every figure and name is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2170-01-01';

let owner: Pool;
let shopId: number;
let otherShopId: number;
let member: Principal;
let admin: Principal;
let coffee: TestType;
const userIds: string[] = [];
const RUN = randomUUID().slice(0, 8);

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2170, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `invoice-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let productCounter = 0;
/** A product of the test coffee type with 10 kg on hand, and one of a kilogram type. */
async function product(typeId = coffee.id, stock = '10000'): Promise<number> {
  productCounter += 1;
  const { id } = await addProduct(member, {
    brandName: `Invoice Brand ${RUN}`,
    varietyName: `Invoice Name ${RUN}-${productCounter}`,
    typeId,
    costCents: null,
  });
  await receiveStock(member, shopId, {
    businessDate: FROM,
    productId: id,
    amount: stock,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

const sized = (productId: number, size: string, quantity: number, unitPriceCents: number) => ({
  productId,
  sizeId: coffee.sizes[size]!,
  quantity,
  unitPriceCents,
});

function invoice(
  kind: 'cash' | 'credit',
  lines: InvoiceInput['lines'],
  extra: Partial<InvoiceInput> = {},
): InvoiceInput {
  return {
    businessDate: nextDate(),
    kind,
    buyerId: null,
    dueDate: null,
    notes: null,
    lines,
    idempotencyKey: randomUUID(),
    ...extra,
  };
}

async function onHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM product_stock WHERE product_id = $1',
    [productId],
  );
  return Number(rows[0]!.amount);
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
  const shops = await listShops();
  shopId = shops[0]!.id;
  otherShopId = shops[1]?.id ?? shopId;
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

describe('numbering', () => {
  it("numbers invoices one after another from the business's one series", async () => {
    const id = await product();
    // Stock is kept per shop (migration 0010): the other shop needs its own.
    await receiveStock(member, otherShopId, {
      businessDate: FROM,
      productId: id,
      amount: '1000',
      costCents: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const first = await addInvoice(member, shopId, invoice('cash', [sized(id, 'qp', 1, 1000)]));
    // From another shop too: one series for the whole business.
    const second = await addInvoice(
      member,
      otherShopId,
      invoice('cash', [sized(id, 'qp', 1, 1000)]),
    );
    const settings = await readBusinessSettings();
    const n = Number(first.number!.slice(settings.invoicePrefix.length));
    expect(first.number).toBe(`${settings.invoicePrefix}${n}`);
    expect(second.number).toBe(`${settings.invoicePrefix}${n + 1}`);
  });

  it('keeps its number, kind and shop for good (SC042)', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'qp', 1, 500)]),
    );
    for (const change of ["number = 'FAKE-1'", 'sequence = sequence + 1000', "kind = 'credit'"]) {
      await expect(
        owner.query(`UPDATE invoices SET ${change} WHERE id = $1`, [invoiceId]),
      ).rejects.toMatchObject({ code: 'SC042' });
    }
  });
});

describe('the day history', () => {
  it('shows what an invoice comes to on its own row, over the lines that still stand', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'qp', 2, 1500), sized(id, 'qp', 1, 700)]),
    );
    const recorded = await getInvoice(shopId, invoiceId);
    const history = await getDayHistory(shopId, recorded!.businessDate);
    const row = history.find((each) => each.tableName === 'invoices');
    expect(row).toMatchObject({ operation: 'INSERT', invoiceTotalCents: recorded!.totalCents });
    expect(row!.invoiceTotalCents).toBe(3700);
    // Its lines are rows of their own, and carry no invoice total.
    const lines = history.filter((each) => each.tableName !== 'invoices');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.invoiceTotalCents).toBeNull();
  });
});

describe('a cash invoice', () => {
  it('records its lines as product sales, sized and weighed, with or without a buyer', async () => {
    const id = await product();
    const kgType = await addProductType(admin, {
      name: `Invoice kg ${RUN}`,
      unitKind: 'weight',
      measureUnit: 'kg',
      costUnit: 'kg',
    });
    const weighed = await product(kgType.id, '50');
    const { id: invoiceId, number } = await addInvoice(
      member,
      shopId,
      invoice('cash', [
        sized(id, 'qp', 2, 1500),
        {
          productId: weighed,
          sizeId: null,
          quantity: 1,
          unitPriceCents: null,
          weight: '1.37',
          pricePerUnitCents: 899,
        },
      ]),
    );
    const detail = await getInvoice(shopId, invoiceId);
    expect(detail).toMatchObject({
      number,
      kind: 'cash',
      buyerName: null,
      lineCount: 2,
      totalCents: 3000 + 1232,
      paidCents: 4232,
      outstandingCents: 0,
    });
    expect(detail!.lines.map((line) => line.sizeLabel)).toEqual(['QP', 'By weight']);
    expect(await onHand(id)).toBe(10_000 - 224);
    expect(await onHand(weighed)).toBe(50_000 - 1370); // grams

    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM bulk_sales WHERE invoice_id = $1',
      [invoiceId],
    );
    expect(rows[0]!.n).toBe(2);
    expect((await listInvoices(shopId)).some((each) => each.id === invoiceId)).toBe(true);
    // Not another shop's.
    if (otherShopId !== shopId) expect(await getInvoice(otherShopId, invoiceId)).toBeNull();
  });

  it('records nothing more when the same form is sent twice', async () => {
    const id = await product();
    const input = invoice('cash', [sized(id, 'qp', 1, 1000)]);
    const first = await addInvoice(member, shopId, input);
    const again = await addInvoice(member, shopId, input);
    expect(again).toEqual(first);
    expect(await onHand(id)).toBe(10_000 - 112);
  });

  it('records nothing at all when one line cannot be sold', async () => {
    const id = await product(coffee.id, '112');
    const before = (await listInvoices(shopId)).length;
    await expect(
      addInvoice(
        member,
        shopId,
        invoice('cash', [sized(id, 'qp', 1, 1000), sized(id, 'qp', 1, 1000)]),
      ),
    ).rejects.toMatchObject({ reason: 'insufficient_stock' });
    expect((await listInvoices(shopId)).length).toBe(before);
    expect(await onHand(id)).toBe(112);
  });
});

describe('a credit invoice', () => {
  async function buyer(name = `Invoice Buyer ${RUN}-${(productCounter += 1)}`) {
    return (await addBuyer(member, shopId, name)).id;
  }

  it('names its buyer, and every line is a credit sale to them', async () => {
    const id = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000), sized(id, 'hp', 1, 1800)], {
        businessDate: date,
        buyerId,
        dueDate: date,
      }),
    );
    const { rows } = await owner.query<{ buyer_id: number; due_date: string }>(
      'SELECT buyer_id::int, due_date::text FROM deferred_sales WHERE invoice_id = $1',
      [invoiceId],
    );
    expect(rows).toEqual([
      { buyer_id: buyerId, due_date: date },
      { buyer_id: buyerId, due_date: date },
    ]);
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({
      kind: 'credit',
      totalCents: 2800,
      paidCents: 0,
      outstandingCents: 2800,
    });
  });

  it('refuses a credit invoice with no buyer', async () => {
    await expect(
      owner.query(
        `INSERT INTO invoices (shop_id, business_date, kind, sequence, number)
         VALUES ($1, $2, 'credit', 0, '')`,
        [shopId, nextDate()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('is paid oldest line first, as one receipt, and never past what it owes', async () => {
    const id = await product();
    const buyerId = await buyer();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000), sized(id, 'hp', 1, 1800)], { buyerId }),
    );
    const pay = (amountCents: number, key = randomUUID()) =>
      payInvoice(member, shopId, {
        invoiceId,
        businessDate: nextDate(),
        amountCents,
        notes: `Paid ${RUN}`,
        idempotencyKey: key,
      });

    const key = randomUUID();
    await pay(1500, key);
    await pay(1500, key); // the same form again: nothing more
    const { rows } = await owner.query<{ owed: number }>(
      `SELECT (s.total_cents - coalesce(sum(p.amount_cents), 0))::int AS owed
         FROM deferred_sales s
         LEFT JOIN deferred_payments p ON p.deferred_sale_id = s.id AND p.voided_at IS NULL
        WHERE s.invoice_id = $1 GROUP BY s.id ORDER BY s.id`,
      [invoiceId],
    );
    expect(rows.map((row) => row.owed)).toEqual([0, 1300]);

    await expect(pay(1301)).rejects.toMatchObject({ reason: 'overpayment' });
    await pay(1300);
    const detail = await getInvoice(shopId, invoiceId);
    expect(detail).toMatchObject({ paidCents: 2800, outstandingCents: 0 });
    expect(detail!.payments.map((payment) => payment.amountCents)).toEqual([1500, 1300]);
  });

  it('keeps every line to its buyer, shop and date (SC042)', async () => {
    const id = await product();
    const buyerId = await buyer();
    const otherBuyer = await buyer();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000)], { buyerId }),
    );
    const { rows } = await owner.query<{ id: number; version: number; business_date: string }>(
      'SELECT id::int, version, business_date::text FROM deferred_sales WHERE invoice_id = $1',
      [invoiceId],
    );
    const line = rows[0]!;

    // Corrected to another buyer, the line would leave its invoice's.
    await expect(
      correctDeferredSale(
        admin,
        shopId,
        {
          id: line.id,
          version: line.version,
          businessDate: line.business_date,
          buyerId: otherBuyer,
          productId: id,
          sizeId: coffee.sizes.qp!,
          quantity: 1,
          unitPriceCents: 1000,
          dueDate: null,
          notes: null,
        },
        'Wrong buyer',
      ),
    ).rejects.toMatchObject({ reason: 'invoice_mismatch' });

    // Redated, or moved to another invoice, in SQL: refused at commit.
    await expect(
      owner.query(`UPDATE deferred_sales SET business_date = business_date + 1 WHERE id = $1`, [
        line.id,
      ]),
    ).rejects.toMatchObject({ code: 'SC042' });
    const { id: another } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000)], { buyerId }),
    );
    await expect(
      owner.query('UPDATE deferred_sales SET invoice_id = $2 WHERE id = $1', [line.id, another]),
    ).rejects.toMatchObject({ code: 'SC042' });
    // A product sale cannot join a credit invoice.
    const cash = await owner.query<{ id: number }>(
      'SELECT id::int FROM bulk_sales WHERE invoice_id IS NULL LIMIT 1',
    );
    if (cash.rows[0]) {
      await expect(
        owner.query('UPDATE bulk_sales SET invoice_id = $2 WHERE id = $1', [
          cash.rows[0].id,
          another,
        ]),
      ).rejects.toMatchObject({ code: 'SC042' });
    }
  });

  it('moves with its lines when its buyer is merged into another', async () => {
    const id = await product();
    const from = await buyer();
    const into = await buyer();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000)], { buyerId: from }),
    );
    // As a merge does: every reference repointed, in one transaction.
    await withActor(admin, async (client) => {
      await client.query('UPDATE deferred_sales SET buyer_id = $2 WHERE buyer_id = $1', [
        from,
        into,
      ]);
      await client.query('UPDATE invoices SET buyer_id = $2 WHERE buyer_id = $1', [from, into]);
    });
    const { rows } = await owner.query<{ buyer_id: number }>(
      'SELECT buyer_id::int FROM invoices WHERE id = $1',
      [invoiceId],
    );
    expect(rows[0]!.buyer_id).toBe(into);
  });
});

describe("the menu's count beside Invoices", () => {
  it('counts the credit invoices the list calls overdue, and only those', async () => {
    const id = await product();
    const buyerId = (await addBuyer(member, shopId, `Overdue Buyer ${RUN}`)).id;
    const issued = nextDate();
    const due = nextDate();
    const today = nextDate(); // the day after it fell due
    const credit = (dueDate: string | null) =>
      addInvoice(
        member,
        shopId,
        invoice('credit', [sized(id, 'qp', 1, 1000)], { businessDate: issued, buyerId, dueDate }),
      );
    const overdue = (on: string) =>
      listInvoices(shopId, { today: on, status: 'overdue' }).then((list) => list.length);

    const before = await countOverdueInvoices(shopId, today);
    expect(before).toBe(await overdue(today));

    await credit(due); // owed, past due: counted
    const partPaid = await credit(due); // part paid, still owed: counted
    await payInvoice(member, shopId, {
      invoiceId: partPaid.id,
      businessDate: today,
      amountCents: 400,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const paid = await credit(due); // paid in full: not counted
    await payInvoice(member, shopId, {
      invoiceId: paid.id,
      businessDate: today,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const writtenOff = await credit(due); // written off: not counted
    const { rows: lines } = await owner.query<{ id: number; version: number }>(
      'SELECT id::int, version FROM deferred_sales WHERE invoice_id = $1',
      [writtenOff.id],
    );
    await writeOffDeferredSale(
      admin,
      shopId,
      lines[0]!.id,
      lines[0]!.version,
      `Gone ${RUN}`,
      today,
    );
    const voided = await credit(due); // voided: not counted
    await voidInvoice(admin, shopId, voided.id, 1, `Mistake ${RUN}`);
    await credit(today); // due today, not yet late: not counted
    await credit(null); // no due date: not counted

    expect(await countOverdueInvoices(shopId, today)).toBe(before + 2);
    expect(await countOverdueInvoices(shopId, today)).toBe(await overdue(today));
    // The day it falls due it is not yet overdue.
    expect(await countOverdueInvoices(shopId, due)).toBe(await overdue(due));
  });
});

describe('voiding', () => {
  it('voids the invoice and every line, and puts the stock back', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'qp', 1, 1000), sized(id, 'hp', 1, 1800)]),
    );
    expect(await onHand(id)).toBe(10_000 - 336);
    const { version } = (await getInvoice(shopId, invoiceId))!;
    await expect(voidInvoice(member, shopId, invoiceId, version, 'Typed twice')).rejects.toThrow(
      /Only an administrator or the owner/,
    );
    await voidInvoice(admin, shopId, invoiceId, version, 'Typed twice');
    expect(await onHand(id)).toBe(10_000);
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({
      voided: true,
      lineCount: 0,
      voidReason: 'Typed twice',
    });
  });

  it('refuses to void a credit invoice that has been paid against (SC004)', async () => {
    const id = await product();
    const buyerId = (await addBuyer(member, shopId, `Void Buyer ${RUN}`)).id;
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000)], { buyerId }),
    );
    await payInvoice(member, shopId, {
      invoiceId,
      businessDate: nextDate(),
      amountCents: 100,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const { version } = (await getInvoice(shopId, invoiceId))!;
    await expect(voidInvoice(admin, shopId, invoiceId, version, 'No')).rejects.toMatchObject({
      reason: 'sale_has_payments',
    });
    expect((await getInvoice(shopId, invoiceId))!.voided).toBe(false);
  });

  it('records one payment when the same form arrives twice at once', async () => {
    // Both used to find nothing recorded, and the slower one failed on the
    // key's unique index or as an overpayment: an error page for a payment
    // that had in fact been taken.
    const id = await product();
    const buyerId = (await addBuyer(member, shopId, `Twice Buyer ${RUN}`)).id;
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('credit', [sized(id, 'qp', 1, 1000)], { buyerId }),
    );
    const payment = {
      invoiceId,
      businessDate: nextDate(),
      amountCents: 400,
      notes: null,
      idempotencyKey: randomUUID(),
    };
    await Promise.all([
      payInvoice(member, shopId, payment),
      payInvoice(member, shopId, payment),
      payInvoice(member, shopId, payment),
    ]);
    const { rows } = await owner.query<{ paid: number }>(
      `SELECT coalesce(sum(p.amount_cents), 0)::int AS paid
         FROM deferred_payments p JOIN deferred_sales s ON s.id = p.deferred_sale_id
        WHERE s.invoice_id = $1 AND p.voided_at IS NULL`,
      [invoiceId],
    );
    expect(rows[0]!.paid).toBe(400);
  });

  it('keeps a voided invoice without live lines (SC042)', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'qp', 1, 1000)]),
    );
    await expect(
      owner.query('UPDATE invoices SET voided_at = now() WHERE id = $1', [invoiceId]),
    ).rejects.toMatchObject({ code: 'SC042' });
  });

  it('keeps an issued invoice at least one line (SC062)', async () => {
    // Voiding lines one at a time used to leave the invoice standing with
    // nothing on it: issued, numbered, totalling nothing and shown as paid.
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'qp', 1, 1000), sized(id, 'hp', 1, 1800)]),
    );
    const { rows } = await owner.query<{ id: number; version: number }>(
      'SELECT id::int, version FROM bulk_sales WHERE invoice_id = $1 ORDER BY id',
      [invoiceId],
    );
    const { businessDate } = (await getInvoice(shopId, invoiceId))!;
    const voidLine = (line: { id: number; version: number }) =>
      voidRow(admin, shopId, 'bulk_sales', line.id, line.version, 'Gone', businessDate);
    // One line voided alone leaves the invoice standing, smaller.
    await voidLine(rows[0]!);
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({ voided: false, lineCount: 1 });
    // The last one is the invoice's to void.
    await expect(voidLine(rows[1]!)).rejects.toMatchObject({
      name: 'LedgerRefusalError',
      reason: 'invoice_last_line',
    });
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({ voided: false, lineCount: 1 });
    const { version } = (await getInvoice(shopId, invoiceId))!;
    await voidInvoice(admin, shopId, invoiceId, version, 'Should not have been issued');
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({ voided: true });
  });
});

describe('the PDF', () => {
  const get = (id: number | string) =>
    invoicePdf.GET(new NextRequest(new URL(`/api/invoices/${id}/pdf`, 'http://localhost')), {
      params: Promise.resolve({ id: String(id) }),
    });

  it('downloads the invoice as a PDF, for the shop it belongs to', async () => {
    const id = await product();
    const shops = await listShops();
    const shop = shops.find((each) => each.id === shopId)!;
    const { id: invoiceId, number } = await addInvoice(
      member,
      shopId,
      invoice('cash', [sized(id, 'hp', 3, 1800)], { notes: `Invented note ${RUN}` }),
    );

    caller.principal = null;
    caller.shop = { id: shopId, name: shop.name };
    expect((await get(invoiceId)).status).toBe(303);

    caller.principal = member;
    const response = await get(invoiceId);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain(`-invoice-${number}.pdf`);
    const text = pdfText(Buffer.from(await response.arrayBuffer())).join(' | ');
    expect(text).toContain(`INVOICE | Invoice no. | ${number}`);
    expect(text).toContain('$54.00');
    expect(text).toContain(`Invented note ${RUN}`);
    expect(caller.activity.at(-1)).toMatchObject([
      member,
      'invoice_exported',
      { invoiceId, number },
      {},
    ]);

    // Another shop's, or one that is not there: not found.
    if (otherShopId !== shopId) {
      caller.shop = { id: otherShopId, name: 'Other' };
      expect((await get(invoiceId)).status).toBe(404);
    }
    caller.shop = { id: shopId, name: shop.name };
    expect((await get('nope')).status).toBe(404);
    expect((await get(999_999_999)).status).toBe(404);
  });
});
