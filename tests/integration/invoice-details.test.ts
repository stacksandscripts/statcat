import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { addBuyer, getBuyerDetails, saveBuyerDetails } from '@/lib/revenue/buyers';
import { ConcurrentEditError, LedgerRefusalError } from '@/lib/revenue/errors';
import {
  addInvoice,
  ageing,
  DraftNotReadyError,
  getInvoice,
  issueInvoice,
  listInvoices,
  markInvoiceSent,
  payInvoice,
  updateDraft,
  voidInvoice,
} from '@/lib/revenue/invoices';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { invoiceInput, type InvoiceInput } from '@/lib/revenue/schemas';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/**
 * Invoices to send to another company (migration 0013): the seller's and the
 * buyer's details, payment terms, the buyer's reference, drafts that are
 * issued later, when it was sent, and where each invoice stands. Every name,
 * address and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2172-01-01';
/** The last day this suite's rows may fall on; other suites use other years. */
const TO = '2172-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let coffee: TestType;
let settingsWereSaved = false;
const userIds: string[] = [];
const RUN = randomUUID().slice(0, 8);

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 3;
  return new Date(Date.UTC(2172, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

function plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `invoice-details-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let counter = 0;
async function product(stock = '10000'): Promise<number> {
  counter += 1;
  const { id } = await addProduct(member, {
    brandName: `Details Brand ${RUN}`,
    varietyName: `Details Name ${RUN}-${counter}`,
    typeId: coffee.id,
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

async function buyer(): Promise<number> {
  counter += 1;
  return (await addBuyer(member, shopId, `Invented Wholesale ${RUN}-${counter}`)).id;
}

async function onHand(productId: number): Promise<number> {
  const { rows } = await owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM product_stock WHERE product_id = $1',
    [productId],
  );
  return Number(rows[0]?.amount ?? 0);
}

/** An invoice as its form would send it: every field a string, checked by the schema. */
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

const line = (productId: number, size: string, quantity: number, price: string) => ({
  productId: String(productId),
  sizeId: String(coffee.sizes[size]!),
  quantity: String(quantity),
  unitPriceCents: price,
});

/** Runs as one principal, as withActor does, on the owner's pool for raw statements. */
async function asOwner(sql: string, params: unknown[] = []): Promise<void> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.actor_id', $1, true)`, [businessOwner.id]);
    await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
    await client.query(sql, params);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const SELLER_COLUMNS = `legal_name = $1, address = $2, phone = $3, email = $4, tax_number = $5,
  payment_instructions = $6, invoice_footer = $7`;

async function setSeller(values: (string | null)[]): Promise<void> {
  await asOwner(`UPDATE business_settings SET ${SELLER_COLUMNS} WHERE id = 1`, values);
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
  businessOwner = await makeUser('owner');
  coffee = await testType(admin, 'weight');
  const { rows } = await owner.query('SELECT 1 FROM business_settings WHERE id = 1');
  settingsWereSaved = rows.length > 0;
  if (!settingsWereSaved) {
    await asOwner(
      `INSERT INTO business_settings (id, name, timezone) VALUES (1, 'Invented Goods Co', 'UTC')`,
    );
  }
});

afterAll(async () => {
  await clear();
  if (settingsWereSaved) {
    await setSeller([null, null, null, null, null, null, null]);
  } else {
    await owner.query('ALTER TABLE business_settings DISABLE TRIGGER USER');
    try {
      await owner.query('DELETE FROM business_settings WHERE id = 1');
    } finally {
      await owner.query('ALTER TABLE business_settings ENABLE TRIGGER USER');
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

describe("the parties' details", () => {
  it('copies the seller and the buyer onto an invoice as it is issued, and keeps them (SC045)', async () => {
    await setSeller([
      'Invented Goods Company Ltd',
      '1 Sample Road\nExample Town',
      '555-0100',
      'accounts@invented.example',
      'TX-000-INVENTED',
      'Bank transfer to account 00-000 (invented)',
      'Thank you for your business',
    ]);
    const buyerId = await buyer();
    const details = (await getBuyerDetails(shopId, buyerId))!;
    await saveBuyerDetails(member, shopId, {
      id: buyerId,
      version: details.version,
      contactName: 'Pat Example',
      billingAddress: '9 Invented Avenue\nSample City',
      email: 'payables@buyer.example',
      phone: null,
      taxNumber: 'BUYER-TAX-1',
      paymentTermsDays: 30,
      taxExemptNumber: null,
    });
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({
        buyerId: String(buyerId),
        paymentTermsDays: '30',
        customerReference: 'PO-INVENTED-7',
        lines: [line(id, 'qp', 1, '10.00')],
      }),
    );
    const issued = (await getInvoice(shopId, invoiceId))!;
    expect(issued.seller).toEqual({
      name: expect.any(String),
      legalName: 'Invented Goods Company Ltd',
      address: '1 Sample Road\nExample Town',
      phone: '555-0100',
      email: 'accounts@invented.example',
      taxNumber: 'TX-000-INVENTED',
      paymentInstructions: 'Bank transfer to account 00-000 (invented)',
      footer: 'Thank you for your business',
    });
    expect(issued.billTo).toEqual({
      name: expect.stringContaining('Invented Wholesale'),
      contactName: 'Pat Example',
      address: '9 Invented Avenue\nSample City',
      email: 'payables@buyer.example',
      taxNumber: 'BUYER-TAX-1',
    });
    expect(issued.customerReference).toBe('PO-INVENTED-7');

    // The business moves and the buyer's address is corrected: the invoice
    // already issued still prints what was sent.
    await setSeller(['Renamed Ltd', 'Elsewhere', null, null, null, null, null]);
    const again = (await getBuyerDetails(shopId, buyerId))!;
    await saveBuyerDetails(member, shopId, { ...again, billingAddress: 'Moved Street' });
    const reread = (await getInvoice(shopId, invoiceId))!;
    expect(reread.seller).toEqual(issued.seller);
    expect(reread.billTo).toEqual(issued.billTo);

    await expect(
      owner.query(`UPDATE invoices SET seller = '{}'::jsonb WHERE id = $1`, [invoiceId]),
    ).rejects.toMatchObject({ code: 'SC045' });
    await expect(
      owner.query(`UPDATE invoices SET bill_to = NULL WHERE id = $1`, [invoiceId]),
    ).rejects.toMatchObject({ code: 'SC045' });
  });

  it('takes the details the database works out, whatever the insert says', async () => {
    const id = await product();
    const input = form({ kind: 'cash', lines: [line(id, 'qp', 1, '5.00')] });
    const { id: invoiceId } = await addInvoice(member, shopId, input);
    const { rows } = await owner.query<{ legal: string | null; billTo: unknown }>(
      `SELECT seller ->> 'legalName' AS legal, bill_to AS "billTo" FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(rows[0]).toEqual({ legal: 'Renamed Ltd', billTo: null });
  });

  it("refuses a buyer's or the business's details out of shape", async () => {
    const buyerId = await buyer();
    for (const change of [
      "email = 'not-an-email'",
      "contact_name = ' padded'",
      'payment_terms_days = 366',
      'payment_terms_days = -1',
      `tax_number = '${'x'.repeat(41)}'`,
    ]) {
      await expect(
        owner.query(`UPDATE buyers SET ${change} WHERE id = $1`, [buyerId]),
      ).rejects.toMatchObject({ code: '23514' });
    }
    for (const change of ["email = 'nobody'", `invoice_footer = '${'x'.repeat(501)}'`]) {
      await expect(
        asOwner(`UPDATE business_settings SET ${change} WHERE id = 1`),
      ).rejects.toMatchObject({ code: '23514' });
    }
  });

  it("saves a buyer's details only at the version they were opened at", async () => {
    const buyerId = await buyer();
    const opened = (await getBuyerDetails(shopId, buyerId))!;
    await saveBuyerDetails(member, shopId, { ...opened, phone: '555-0199' });
    await expect(
      saveBuyerDetails(member, shopId, { ...opened, phone: '555-0198' }),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
    expect((await getBuyerDetails(shopId, buyerId))!.phone).toBe('555-0199');
  });
});

describe('payment terms', () => {
  it('sets the due date from the invoice date and the days given', async () => {
    const id = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        buyerId: String(buyerId),
        paymentTermsDays: '15',
        lines: [line(id, 'qp', 1, '10.00')],
      }),
    );
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({
      paymentTermsDays: 15,
      dueDate: plusDays(date, 15),
    });
    // The database keeps the two agreeing, and terms only on credit.
    await expect(
      owner.query('UPDATE invoices SET due_date = due_date + 1 WHERE id = $1', [invoiceId]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses terms on a cash invoice', () => {
    const parsed = invoiceInput.safeParse({
      businessDate: nextDate(),
      kind: 'cash',
      paymentTermsDays: '30',
      lines: [{ productId: '1', sizeId: '1', quantity: '1', unitPriceCents: '1.00' }],
      idempotencyKey: randomUUID(),
    });
    expect(parsed.success).toBe(false);
  });
});

describe('a draft', () => {
  it('has no number, takes no stock, and keeps its lines as typed until it is changed', async () => {
    const id = await product('1000');
    const buyerId = await buyer();
    const { id: invoiceId, number } = await addInvoice(
      member,
      shopId,
      form({ buyerId: String(buyerId), lines: [line(id, 'qp', 2, '12.50')] }),
      { draft: true },
    );
    expect(number).toBeNull();
    expect(await onHand(id)).toBe(1000);
    const draft = (await getInvoice(shopId, invoiceId))!;
    expect(draft).toMatchObject({ draft: true, status: 'draft', lineCount: 1, seller: null });
    expect(draft.lines).toEqual([]);
    expect(draft.draftLines).toEqual([
      {
        productId: String(id),
        variantId: null,
        sizeId: String(coffee.sizes.qp),
        quantity: '2',
        unitPriceCents: '12.50',
        weight: null,
        pricePerUnitCents: null,
      },
    ]);

    const { idempotencyKey: _unused, ...changed } = form({
      buyerId: String(buyerId),
      customerReference: 'PO-CHANGED',
      lines: [line(id, 'qp', 1, '12.50'), line(id, 'hp', 1, '20.00')],
    });
    await updateDraft(member, shopId, invoiceId, draft.version, changed);
    const after = (await getInvoice(shopId, invoiceId))!;
    expect(after).toMatchObject({ lineCount: 2, customerReference: 'PO-CHANGED' });
    expect(await onHand(id)).toBe(1000);
    // A form opened before that change is refused, not applied over it.
    await expect(
      updateDraft(member, shopId, invoiceId, draft.version, changed),
    ).rejects.toBeInstanceOf(ConcurrentEditError);
  });

  it('takes the next number, its lines and their stock when it is issued, with terms from that day', async () => {
    const id = await product('1000');
    const buyerId = await buyer();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({
        buyerId: String(buyerId),
        paymentTermsDays: '30',
        lines: [line(id, 'qp', 2, '12.50')],
      }),
      { draft: true },
    );
    const draft = (await getInvoice(shopId, invoiceId))!;
    const issueDate = nextDate();
    const { number } = await issueInvoice(member, shopId, invoiceId, draft.version, issueDate);
    expect(number).toMatch(/\d+$/);
    expect(await onHand(id)).toBe(1000 - 2 * 112);
    const issued = (await getInvoice(shopId, invoiceId))!;
    expect(issued).toMatchObject({
      number,
      draft: false,
      status: 'unsent',
      businessDate: issueDate,
      dueDate: plusDays(issueDate, 30),
      totalCents: 2500,
      outstandingCents: 2500,
      draftLines: [],
    });
    expect(issued.seller).not.toBeNull();
    expect(issued.issuedAt).not.toBeNull();
    // Issued once: not again, and never a draft again (SC046).
    await expect(
      issueInvoice(member, shopId, invoiceId, issued.version, issueDate),
    ).rejects.toMatchObject({ reason: 'invoice_issued' });
    await expect(
      owner.query(`UPDATE invoices SET status = 'draft' WHERE id = $1`, [invoiceId]),
    ).rejects.toMatchObject({ code: 'SC046' });
  });

  it('is issued whole or not at all: a line that cannot be sold leaves it a draft', async () => {
    const id = await product('100');
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', lines: [line(id, 'qp', 5, '1.00')] }),
      { draft: true },
    );
    const draft = (await getInvoice(shopId, invoiceId))!;
    await expect(
      issueInvoice(member, shopId, invoiceId, draft.version, nextDate()),
    ).rejects.toBeInstanceOf(LedgerRefusalError);
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({ draft: true, number: null });
    expect(await onHand(id)).toBe(100);
  });

  it('says which line needs changing when its lines no longer pass', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', lines: [line(id, 'qp', 1, '1.00')] }),
      { draft: true },
    );
    // A line kept by a draft from before a rule changed, say.
    await owner.query(
      `UPDATE invoices SET draft_lines = jsonb_set(draft_lines, '{0,quantity}', '"0"') WHERE id = $1`,
      [invoiceId],
    );
    const draft = (await getInvoice(shopId, invoiceId))!;
    const refused = await issueInvoice(member, shopId, invoiceId, draft.version, nextDate()).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(DraftNotReadyError);
    expect((refused as DraftNotReadyError).fieldErrors).toHaveProperty(['lines.0.quantity']);
  });

  it('is voided rather than deleted, and a voided draft is never issued (SC046)', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', lines: [line(id, 'qp', 1, '1.00')] }),
      { draft: true },
    );
    const draft = (await getInvoice(shopId, invoiceId))!;
    await voidInvoice(admin, shopId, invoiceId, draft.version, 'Customer cancelled the order');
    expect(await getInvoice(shopId, invoiceId)).toMatchObject({ status: 'void', number: null });
    await expect(
      owner.query(`UPDATE invoices SET status = 'issued' WHERE id = $1`, [invoiceId]),
    ).rejects.toMatchObject({ code: 'SC046' });
  });

  it('has no lines of its own until it is issued (SC046)', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', lines: [line(id, 'qp', 1, '1.00')] }),
      { draft: true },
    );
    const { rows } = await owner.query<{ id: number }>(
      `SELECT id::int FROM bulk_sales WHERE invoice_id IS NULL AND shop_id = $1
        ORDER BY id DESC LIMIT 1`,
      [shopId],
    );
    const sale = rows[0];
    if (sale) {
      await expect(
        owner.query('UPDATE bulk_sales SET invoice_id = $1 WHERE id = $2', [invoiceId, sale.id]),
      ).rejects.toMatchObject({ code: 'SC042' });
    }
    // Inserted with it directly: refused at commit.
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO bulk_sales (shop_id, business_date, product_id, size_id, quantity,
                                 unit_price_cents, invoice_id)
         SELECT shop_id, business_date, $2, $3, 1, 100, id FROM invoices WHERE id = $1`,
        [invoiceId, id, coffee.sizes.qp],
      );
      await expect(client.query('COMMIT')).rejects.toMatchObject({ code: 'SC046' });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});

describe('where an invoice stands', () => {
  it('goes from not sent to sent, part paid, overdue and paid, and ages what is owed', async () => {
    const id = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({
        businessDate: date,
        buyerId: String(buyerId),
        paymentTermsDays: '30',
        lines: [line(id, 'qp', 1, '40.00')],
      }),
    );
    const status = async (today: string) => (await getInvoice(shopId, invoiceId, today))!;
    expect((await status(date)).status).toBe('unsent');

    // Not before its own date, and not on someone else's version.
    const opened = await status(date);
    await expect(
      markInvoiceSent(member, shopId, invoiceId, opened.version, plusDays(date, -1)),
    ).rejects.toThrow(/before its own date/);
    await markInvoiceSent(member, shopId, invoiceId, opened.version, date);
    expect(await status(date)).toMatchObject({ status: 'sent', sentOn: date });
    await expect(
      markInvoiceSent(member, shopId, invoiceId, opened.version, date),
    ).rejects.toBeInstanceOf(ConcurrentEditError);

    await payInvoice(member, shopId, {
      invoiceId,
      businessDate: date,
      amountCents: 1000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect((await status(date)).status).toBe('part_paid');

    const late = plusDays(date, 45);
    expect(await status(late)).toMatchObject({ status: 'overdue', daysOverdue: 15 });
    const listed = await listInvoices(shopId, { today: late, buyerId });
    expect(listed.map((each) => each.id)).toEqual([invoiceId]);
    expect(ageing(listed)).toEqual({
      current: 0,
      '1-30': 3000,
      '31-60': 0,
      '61-90': 0,
      '90+': 0,
    });
    expect(
      (await listInvoices(shopId, { today: late, status: 'overdue' })).map((each) => each.id),
    ).toContain(invoiceId);
    expect(
      (await listInvoices(shopId, { today: late, status: 'paid' })).map((each) => each.id),
    ).not.toContain(invoiceId);

    await payInvoice(member, shopId, {
      invoiceId,
      businessDate: late,
      amountCents: 3000,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    expect(await status(late)).toMatchObject({ status: 'paid', daysOverdue: null });
  });

  it('is marked sent after its month is closed, though nothing else on it changes', async () => {
    const id = await product();
    const buyerId = await buyer();
    const date = nextDate();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ businessDate: date, buyerId: String(buyerId), lines: [line(id, 'qp', 1, '5.00')] }),
    );
    const { rows } = await owner.query<{ id: number }>(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, note)
       VALUES ($1, $2, $2, 'Month end') RETURNING id`,
      [shopId, date],
    );
    try {
      const opened = (await getInvoice(shopId, invoiceId, date))!;
      await markInvoiceSent(member, shopId, invoiceId, opened.version, plusDays(date, 3));
      expect((await getInvoice(shopId, invoiceId, date))!.sentOn).toBe(plusDays(date, 3));
      await expect(
        owner.query(`UPDATE invoices SET notes = 'changed' WHERE id = $1`, [invoiceId]),
      ).rejects.toMatchObject({ code: 'SC001' });
    } finally {
      await owner.query('DELETE FROM closed_periods WHERE id = $1', [rows[0]!.id]);
    }
  });

  it('is never marked sent while a draft', async () => {
    const id = await product();
    const { id: invoiceId } = await addInvoice(
      member,
      shopId,
      form({ kind: 'cash', lines: [line(id, 'qp', 1, '1.00')] }),
      { draft: true },
    );
    const draft = (await getInvoice(shopId, invoiceId))!;
    await expect(
      markInvoiceSent(member, shopId, invoiceId, draft.version, nextDate()),
    ).rejects.toThrow(/Issue the invoice first/);
    await expect(
      owner.query('UPDATE invoices SET sent_on = business_date WHERE id = $1', [invoiceId]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
