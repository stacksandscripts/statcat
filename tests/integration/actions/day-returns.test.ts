import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { addBulkSale } from '@/lib/revenue/mutations';
import { addProduct, receiveStock } from '@/lib/revenue/products';
import { bulkSaleInput } from '@/lib/revenue/schemas';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { testType, type TestType } from '../products';
import { scene } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));

const actions = await import('@/app/days/return-actions');

/**
 * Returns from a day's page (app/days/return-actions.ts) against the real
 * ledger: the database works out the refund and puts the goods back on the
 * shelf, refuses more back than was sold, and a return is voided only by an
 * administrator, with a reason. Every product and figure is invented.
 */

const here = scene('Return Actions');
const PRIOR = {};

let harbour: Shop;
let mill: Shop;
let member: Principal;
let admin: Principal;
let coffee: TestType;
let productId: number;

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2240, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });
const post = (fields: Record<string, string>, shop = harbour) => form(fields, String(shop.id));

/** Three quarter-size packs at 20.00 each, sold today in the harbour shop. */
async function sale(): Promise<{ id: number; date: string }> {
  const date = nextDate();
  const id = await addBulkSale(
    member,
    harbour.id,
    bulkSaleInput.parse({
      businessDate: date,
      productId,
      sizeId: coffee.sizes.qp!,
      quantity: '3',
      unitPriceCents: '20.00',
      discount: '',
      idempotencyKey: randomUUID(),
    }),
  );
  return { id, date };
}

function returnForm(
  saleId: number,
  date: string,
  fields: Record<string, string> = {},
  shop = harbour,
) {
  return post(
    {
      saleKind: 'bulk',
      saleId: String(saleId),
      businessDate: date,
      quantity: '1',
      refundMethod: 'cash',
      restock: 'on',
      reason: 'Bag split on the way home',
      idempotencyKey: randomUUID(),
      ...fields,
    },
    shop,
  );
}

async function returnsOf(saleId: number) {
  const { rows } = await here.owner.query<{
    id: number;
    shop_id: number;
    quantity: number;
    refund_cents: number;
    restock: boolean;
    version: number;
    voided: boolean;
  }>(
    `SELECT id::int, shop_id::int, quantity, refund_cents::int, restock, version,
            voided_at IS NOT NULL AS voided
       FROM sale_returns WHERE bulk_sale_id = $1 ORDER BY id`,
    [saleId],
  );
  return rows;
}

async function onHand(): Promise<number> {
  const { rows } = await here.owner.query<{ amount: string }>(
    'SELECT on_hand::text AS amount FROM shop_stock WHERE product_id = $1 AND shop_id = $2',
    [productId, harbour.id],
  );
  return Number(rows[0]?.amount ?? 0);
}

beforeAll(async () => {
  harbour = await here.shop('Harbour');
  mill = await here.shop('Mill');
  member = await here.account('member');
  admin = await here.account('admin');
  coffee = await testType(admin, 'weight');
  productId = (
    await addProduct(admin, {
      typeId: coffee.id,
      brandName: `Return Action Brand ${randomUUID().slice(0, 8)}`,
      varietyName: 'House',
      costCents: null,
    })
  ).id;
  await receiveStock(admin, harbour.id, {
    businessDate: '2240-01-01',
    productId,
    amount: '10000',
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
});

beforeEach(() => {
  reset();
  here.at(harbour, [harbour, mill]);
});

describe('saveSaleReturn', () => {
  it('refunds what one pack cost and puts it back on the shelf', async () => {
    const { id, date } = await sale();
    as(member);
    const before = await onHand();
    expect(await actions.saveSaleReturn(PRIOR, returnForm(id, date))).toEqual({ ok: true });

    expect(await returnsOf(id)).toEqual([
      expect.objectContaining({
        shop_id: harbour.id,
        quantity: 1,
        refund_cents: 2000,
        restock: true,
      }),
    ]);
    expect((await onHand()) - before).toBe(112);
    expect(request.revalidated).toEqual(['/']);
  });

  it('leaves stock alone when the goods are not fit to sell again', async () => {
    const { id, date } = await sale();
    as(member);
    const before = await onHand();
    const unticked = returnForm(id, date);
    unticked.delete('restock');
    expect(await actions.saveSaleReturn(PRIOR, unticked)).toEqual({ ok: true });
    expect(await onHand()).toBe(before);
  });

  it('refuses more back than was sold, as the database does', async () => {
    const { id, date } = await sale();
    as(member);
    const result = await actions.saveSaleReturn(PRIOR, returnForm(id, date, { quantity: '4' }));
    expect(result.error).toBeTruthy();
    expect(await returnsOf(id)).toEqual([]);
  });

  it('refuses someone signed out, and a form opened for the other shop', async () => {
    const { id, date } = await sale();
    expect(await actions.saveSaleReturn(PRIOR, returnForm(id, date))).toEqual({
      error: 'You are signed out, so nothing was saved. Sign in again, then try again.',
    });
    as(member);
    const other = await actions.saveSaleReturn(PRIOR, returnForm(id, date, {}, mill));
    expect(other.error).toMatch(new RegExp(`opened for ${mill.name}`));
    expect(await returnsOf(id)).toEqual([]);
  });

  it("will not take back another shop's sale from this shop's page", async () => {
    const { id, date } = await sale();
    as(member);
    here.at(mill, [harbour, mill]);
    const result = await actions.saveSaleReturn(PRIOR, returnForm(id, date, {}, mill));
    expect(result.error).toBeTruthy();
    expect(await returnsOf(id)).toEqual([]);
  });

  it('gives each field its own message', async () => {
    const { id, date } = await sale();
    as(member);
    const result = await actions.saveSaleReturn(
      PRIOR,
      returnForm(id, date, { quantity: '0', refundMethod: 'voucher', reason: ' ' }),
    );
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual([
      'quantity',
      'reason',
      'refundMethod',
    ]);
  });
});

describe('voidSaleReturnAction', () => {
  it('is for an administrator, keeps the reason, and takes the goods back off the shelf', async () => {
    const { id, date } = await sale();
    as(member);
    await actions.saveSaleReturn(PRIOR, returnForm(id, date));
    const [made] = await returnsOf(id);
    const voidForm = () =>
      post({
        id: String(made!.id),
        version: String(made!.version),
        reason: 'Recorded against the wrong sale',
        businessDate: date,
      });

    expect(await actions.voidSaleReturnAction(PRIOR, voidForm())).toEqual({
      error: 'Only an administrator or the owner can void a return.',
    });
    expect((await returnsOf(id))[0]!.voided).toBe(false);

    as(admin);
    const before = await onHand();
    expect(await actions.voidSaleReturnAction(PRIOR, voidForm())).toEqual({ ok: true });
    expect((await returnsOf(id))[0]!.voided).toBe(true);
    expect(before - (await onHand())).toBe(112);
  });

  it('refuses a void over a newer version, and one without a reason', async () => {
    const { id, date } = await sale();
    as(member);
    await actions.saveSaleReturn(PRIOR, returnForm(id, date));
    const [made] = await returnsOf(id);

    as(admin);
    expect(
      (
        await actions.voidSaleReturnAction(
          PRIOR,
          post({ id: String(made!.id), version: String(made!.version), reason: '' }),
        )
      ).fieldErrors?.reason,
    ).toBeTruthy();
    const stale = await actions.voidSaleReturnAction(
      PRIOR,
      post({
        id: String(made!.id),
        version: String(made!.version + 1),
        reason: 'Recorded against the wrong sale',
        businessDate: date,
      }),
    );
    expect(stale.error).toMatch(/^Someone else changed this return/);
    expect((await returnsOf(id))[0]!.voided).toBe(false);
  });
});
