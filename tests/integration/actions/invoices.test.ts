import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { addBuyer } from '@/lib/revenue/buyers';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { form, request, reset, signIn, switchOff } from '../../unit/actions/harness';
import { testType, type TestType } from '../products';
import { scene } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/invoices/actions');

/**
 * The invoice forms (app/invoices/actions.ts) against the real ledger: what a
 * person sends becomes an invoice whose lines leave the shop's stock, a draft
 * keeps its number back until issued, and what the database refuses — not
 * enough on hand, a stale version, an invoice of another shop — comes back as
 * a sentence with nothing written.
 */

const here = scene('Invoice Actions');
const PRIOR = {};

let north: Shop;
let south: Shop;
let member: Principal;
let admin: Principal;
let coffee: TestType;
let productId: number;
let buyerId: number;

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2230, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

/** A form opened in a shop of this file's: the north one unless it says otherwise. */
function post(fields: Record<string, string>, shop = north): FormData {
  return form(fields, String(shop.id));
}

/** A cash invoice for `quantity` quarter-size packs of the test product. */
function invoiceForm(fields: Record<string, string> = {}, shop = north): FormData {
  return post(
    {
      businessDate: nextDate(),
      kind: 'cash',
      'lines.0.productId': String(productId),
      'lines.0.sizeId': String(coffee.sizes.qp),
      'lines.0.quantity': '2',
      'lines.0.unitPrice': '15.00',
      idempotencyKey: randomUUID(),
      ...fields,
    },
    shop,
  );
}

async function invoiceRow(id: number) {
  const { rows } = await here.owner.query<{
    shop_id: number;
    status: string;
    number: string | null;
    version: number;
    voided_at: string | null;
    sent_on: string | null;
  }>(
    `SELECT shop_id::int, status, number, version, voided_at, sent_on::text
       FROM invoices WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function invoiceCount(shop: Shop): Promise<number> {
  const { rows } = await here.owner.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM invoices WHERE shop_id = $1',
    [shop.id],
  );
  return rows[0]!.n;
}

async function onHand(): Promise<number> {
  const { rows } = await here.owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM shop_stock WHERE product_id = $1 AND shop_id = $2',
    [productId, north.id],
  );
  return Number(rows[0]?.amount ?? 0);
}

beforeAll(async () => {
  north = await here.shop('North');
  south = await here.shop('South');
  member = await here.account('member');
  admin = await here.account('admin');
  coffee = await testType(admin, 'weight');
  productId = (
    await addProduct(admin, {
      typeId: coffee.id,
      brandName: `Invoice Action Brand ${randomUUID().slice(0, 8)}`,
      varietyName: 'House',
      costCents: null,
    })
  ).id;
  await receiveStock(admin, north.id, {
    businessDate: '2230-01-01',
    productId,
    amount: '10000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  buyerId = (await addBuyer(admin, north.id, `Invoice Action Buyer ${randomUUID()}`)).id;
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(north, [north, south]);
  request.everyShop = [north, south];
});

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

describe('saveInvoice', () => {
  it('issues a numbered invoice in the shop the form was opened for, and takes its stock', async () => {
    as(member);
    const before = await onHand();
    const result = await actions.saveInvoice(PRIOR, invoiceForm());

    expect(result.ok).toBe(true);
    expect(result.invoice?.number).toMatch(/\d/);
    const row = await invoiceRow(result.invoice!.id);
    expect(row).toMatchObject({ shop_id: north.id, status: 'issued' });
    expect(before - (await onHand())).toBe(224);
    expect(request.revalidated).toContain(`/invoices/${result.invoice!.id}`);
  });

  it('keeps a draft back: no number, and nothing leaves stock until it is issued', async () => {
    as(member);
    const before = await onHand();
    const saved = await actions.saveInvoice(PRIOR, invoiceForm({ intent: 'draft' }));

    expect(saved.ok).toBe(true);
    expect(saved.invoice?.number).toBeNull();
    const draft = await invoiceRow(saved.invoice!.id);
    expect(draft).toMatchObject({ status: 'draft', number: null });
    expect(await onHand()).toBe(before);

    const issued = await actions.issueInvoiceAction(
      PRIOR,
      post({
        id: String(saved.invoice!.id),
        version: String(draft.version),
        businessDate: nextDate(),
      }),
    );
    expect(issued.ok).toBe(true);
    expect(await invoiceRow(saved.invoice!.id)).toMatchObject({ status: 'issued' });
    expect(before - (await onHand())).toBe(224);
  });

  it('refuses someone signed out, and records nothing', async () => {
    const count = await invoiceCount(north);
    expect(await actions.saveInvoice(PRIOR, invoiceForm())).toEqual({
      error: 'You are signed out, so nothing was saved. Sign in again, then try again.',
    });
    expect(await invoiceCount(north)).toBe(count);
  });

  it('refuses a form opened for the other shop', async () => {
    as(member);
    const count = await invoiceCount(north);
    const result = await actions.saveInvoice(PRIOR, invoiceForm({}, south));
    expect(result.error).toMatch(new RegExp(`opened for ${south.name}`));
    expect(await invoiceCount(north)).toBe(count);
  });

  it('names the line field that is wrong, by the name the form looks up', async () => {
    as(member);
    const result = await actions.saveInvoice(
      PRIOR,
      invoiceForm({ 'lines.0.unitPrice': 'fifteen' }),
    );
    expect(result.error).toBe('Check the highlighted fields.');
    expect(Object.keys(result.fieldErrors ?? {})).toEqual([expect.stringMatching(/^lines\.0\./)]);
  });

  it('asks a credit invoice for its buyer', async () => {
    as(member);
    const result = await actions.saveInvoice(PRIOR, invoiceForm({ kind: 'credit' }));
    expect(result.fieldErrors?.buyerId).toMatch(/names its buyer/);
  });

  it('refuses a cash invoice while stock is switched off, and a credit one while credit is', async () => {
    as(member);
    const count = await invoiceCount(north);
    switchOff('stock');
    expect((await actions.saveInvoice(PRIOR, invoiceForm())).error).toMatch(/switched off/i);
    reset();
    here.at(north, [north, south]);
    as(member);
    switchOff('credit');
    expect(
      (await actions.saveInvoice(PRIOR, invoiceForm({ kind: 'credit', buyerId: String(buyerId) })))
        .error,
    ).toMatch(/switched off/i);
    expect(await invoiceCount(north)).toBe(count);
  });

  it('says so when the shop has less on hand than the invoice takes', async () => {
    as(member);
    const count = await invoiceCount(north);
    const result = await actions.saveInvoice(PRIOR, invoiceForm({ 'lines.0.quantity': '9999' }));
    expect(result.error).toMatch(/not enough/i);
    expect(await invoiceCount(north)).toBe(count);
    expect(request.revalidated).toEqual([]);
  });
});

describe('changing and settling an invoice', () => {
  it('refuses a draft saved over a newer version', async () => {
    as(member);
    const saved = await actions.saveInvoice(PRIOR, invoiceForm({ intent: 'draft' }));
    const id = String(saved.invoice!.id);
    const { version } = await invoiceRow(saved.invoice!.id);

    expect(
      (await actions.saveDraftInvoice(PRIOR, invoiceForm({ id, version: String(version) }))).ok,
    ).toBe(true);
    const stale = await actions.saveDraftInvoice(
      PRIOR,
      invoiceForm({ id, version: String(version) }),
    );
    expect(stale.error).toMatch(/^Someone else changed this invoice/);
  });

  it('asks for the page again when the draft it names is missing from the form', async () => {
    as(member);
    expect(await actions.saveDraftInvoice(PRIOR, invoiceForm({ id: 'x' }))).toEqual({
      error: 'This page is out of date, so nothing was saved. Reload it and try again.',
    });
  });

  it('records the day an invoice was sent', async () => {
    as(member);
    const saved = await actions.saveInvoice(PRIOR, invoiceForm());
    const { version } = await invoiceRow(saved.invoice!.id);
    const sentOn = nextDate();
    const result = await actions.markInvoiceSentAction(
      PRIOR,
      post({ id: String(saved.invoice!.id), version: String(version), sentOn }),
    );
    expect(result).toEqual({ ok: true });
    expect((await invoiceRow(saved.invoice!.id)).sent_on).toBe(sentOn);
  });

  it('takes a payment toward a credit invoice', async () => {
    as(member);
    const saved = await actions.saveInvoice(
      PRIOR,
      invoiceForm({ kind: 'credit', buyerId: String(buyerId) }),
    );
    expect(saved.ok).toBe(true);
    const paid = await actions.saveInvoicePayment(
      PRIOR,
      post({
        invoiceId: String(saved.invoice!.id),
        businessDate: nextDate(),
        amount: '10.00',
        idempotencyKey: randomUUID(),
      }),
    );
    expect(paid).toEqual({ ok: true });
    const { rows } = await here.owner.query<{ cents: number }>(
      `SELECT coalesce(sum(p.amount_cents), 0)::int AS cents
         FROM deferred_payments p
         JOIN deferred_sales s ON s.id = p.deferred_sale_id
        WHERE s.invoice_id = $1 AND p.voided_at IS NULL`,
      [saved.invoice!.id],
    );
    expect(rows[0]!.cents).toBe(1000);
  });

  it('leaves voiding to an administrator, and keeps the reason', async () => {
    as(member);
    const saved = await actions.saveInvoice(PRIOR, invoiceForm());
    const { version } = await invoiceRow(saved.invoice!.id);
    const voidForm = () =>
      post({
        id: String(saved.invoice!.id),
        version: String(version),
        reason: 'Entered twice by mistake',
      });

    expect(await actions.voidInvoiceAction(PRIOR, voidForm())).toEqual({
      error: 'Only an administrator or the owner can void invoices, so nothing was saved.',
    });
    expect((await invoiceRow(saved.invoice!.id)).voided_at).toBeNull();

    as(admin);
    expect(await actions.voidInvoiceAction(PRIOR, voidForm())).toEqual({ ok: true });
    expect((await invoiceRow(saved.invoice!.id)).voided_at).not.toBeNull();
  });

  it("refuses to void another shop's invoice from this shop's page", async () => {
    as(member);
    const saved = await actions.saveInvoice(PRIOR, invoiceForm());
    const { version } = await invoiceRow(saved.invoice!.id);

    as(admin);
    here.at(south, [north, south]);
    const result = await actions.voidInvoiceAction(
      PRIOR,
      post(
        { id: String(saved.invoice!.id), version: String(version), reason: 'Wrong shop entirely' },
        south,
      ),
    );
    expect(result.error).toBeTruthy();
    expect((await invoiceRow(saved.invoice!.id)).voided_at).toBeNull();
  });
});
