import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/products');

const products = await import('@/lib/revenue/products');
const errors = await import('@/lib/revenue/errors');
const stock = await import('@/app/stock/actions');

/**
 * The product catalog's server actions (app/stock): who may add a product
 * type, a size, or a product, set its cost, retire it, and receive or adjust
 * its stock.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('saveProduct', () => {
  const valid = () =>
    form({ typeId: '4', brandName: 'Invented', varietyName: 'Example', cost: '' });

  it('adds a product for anyone who records sales, and hands it back to the form', async () => {
    signIn('member');
    vi.mocked(products.addProduct).mockResolvedValueOnce({ id: 11, created: true } as never);
    expect(await stock.saveProduct(PRIOR, valid())).toEqual({
      ok: true,
      product: { id: 11, created: true },
    });
    expect(vi.mocked(products.addProduct).mock.calls[0]![1]).toEqual({
      typeId: 4,
      brandName: 'Invented',
      varietyName: 'Example',
      costCents: null,
    });
    expect(request.revalidated).toEqual([
      '/stock',
      '/days/[date]',
      '/deferred',
      '/invoices',
      '/reports',
      '/stock/count',
    ]);
  });

  it('refuses a signed-out visitor, the other shop, and a missing name', async () => {
    expect((await stock.saveProduct(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await stock.saveProduct(PRIOR, form({}, '2'))).error).toMatch(/South/);
    const missing = await stock.saveProduct(
      PRIOR,
      form({ typeId: '4', brandName: '', varietyName: 'x' }),
    );
    expect(missing.fieldErrors?.brandName).toBeDefined();
  });

  it('explains a concurrent change and lets anything else through', async () => {
    signIn('member');
    vi.mocked(products.addProduct).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await stock.saveProduct(PRIOR, valid())).error).toMatch(/^Someone else changed/);
    vi.mocked(products.addProduct).mockRejectedValueOnce(new Error('boom'));
    await expect(stock.saveProduct(PRIOR, valid())).rejects.toThrow('boom');
  });
});

describe('saveProductCost', () => {
  const valid = () => form({ id: '11', version: '2', cost: '800' });

  it('is the owner’s alone', async () => {
    signIn('admin');
    expect((await stock.saveProductCost(PRIOR, valid())).error).toBe(
      'Only the owner can set what a product costs.',
    );
    expect(products.setProductCost).not.toHaveBeenCalled();
  });

  it('sets the cost for the owner', async () => {
    const owner = signIn('owner');
    expect(await stock.saveProductCost(PRIOR, valid())).toEqual({ ok: true });
    expect(products.setProductCost).toHaveBeenCalledWith(owner, {
      id: 11,
      version: 2,
      costCents: 80000,
    });
  });

  it('refuses a negative cost, the other shop, and explains a stale form', async () => {
    signIn('owner');
    expect(
      (await stock.saveProductCost(PRIOR, form({ id: '11', version: '2', cost: '-1' }))).fieldErrors
        ?.costCents,
    ).toBe('Cost cannot be negative.');
    expect((await stock.saveProductCost(PRIOR, form({}, '2'))).error).toMatch(/South/);
    vi.mocked(products.setProductCost).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await stock.saveProductCost(PRIOR, valid())).error).toMatch(/Reload the page/);
  });
});

describe('saveProductActive', () => {
  it('retires or restores a product for anyone who edits the lists', async () => {
    const member = signIn('member');
    expect(
      await stock.saveProductActive(PRIOR, form({ id: '11', version: '3', active: 'false' })),
    ).toEqual({ ok: true });
    expect(products.setProductActive).toHaveBeenCalledWith(member, 11, 3, false);
    await stock.saveProductActive(PRIOR, form({ id: '11', version: '4', active: 'true' }));
    expect(products.setProductActive).toHaveBeenLastCalledWith(member, 11, 4, true);
  });

  it('refuses a signed-out visitor, the other shop and a mangled form', async () => {
    expect((await stock.saveProductActive(PRIOR, form({}))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await stock.saveProductActive(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await stock.saveProductActive(PRIOR, form({ id: '1.5', version: 'x' }))).error).toBe(
      'This page is out of date, so nothing was saved. Reload it and try again.',
    );
  });

  it('explains a refusal from the catalog', async () => {
    signIn('member');
    vi.mocked(products.setProductActive).mockRejectedValueOnce(
      new errors.EntryInAnotherShopError(),
    );
    expect((await stock.saveProductActive(PRIOR, form({ id: '1', version: '1' }))).error).toBe(
      new errors.EntryInAnotherShopError().message,
    );
  });
});

describe('receiving and adjusting stock', () => {
  const receipt = () =>
    form({ businessDate: '2090-03-04', productId: '11', amount: '453.592', idempotencyKey: KEY });
  const adjustment = () =>
    form({
      businessDate: '2090-03-04',
      productId: '11',
      amount: '-2.5',
      reason: 'damaged',
      notes: 'recount',
      idempotencyKey: KEY,
    });

  it('receives stock into the current shop', async () => {
    const member = signIn('member');
    expect(await stock.saveStockReceipt(PRIOR, receipt())).toEqual({ ok: true });
    expect(products.receiveStock).toHaveBeenCalledWith(member, 1, {
      businessDate: '2090-03-04',
      productId: 11,
      variantId: null,
      amount: '453.592',
      costCents: null,
      notes: null,
      idempotencyKey: KEY,
    });
  });

  it('refuses a receipt of nothing or less, and an amount with too many decimals', async () => {
    signIn('member');
    const negative = await stock.saveStockReceipt(
      PRIOR,
      form({ ...Object.fromEntries(receipt()), amount: '-5' }),
    );
    expect(negative.fieldErrors?.amount).toBe('Enter the amount received.');
    const precise = await stock.saveStockReceipt(
      PRIOR,
      form({ ...Object.fromEntries(receipt()), amount: '1.2345' }),
    );
    expect(precise.fieldErrors?.amount).toMatch(/at most three decimals/);
  });

  it('adjusts stock down with a reason, and explains a count that would go below nothing', async () => {
    signIn('member');
    expect(await stock.saveStockAdjustment(PRIOR, adjustment())).toEqual({ ok: true });
    expect(vi.mocked(products.adjustStock).mock.calls[0]![2]).toMatchObject({
      amount: '-2.5',
      reason: 'damaged',
      notes: 'recount',
    });
    vi.mocked(products.adjustStock).mockRejectedValueOnce(
      new errors.LedgerRefusalError('insufficient_stock'),
    );
    expect((await stock.saveStockAdjustment(PRIOR, adjustment())).error).toMatch(/not enough/);
  });

  it('refuses either from a signed-out visitor or the other shop', async () => {
    expect((await stock.saveStockReceipt(PRIOR, receipt())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    expect((await stock.saveStockAdjustment(PRIOR, adjustment())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await stock.saveStockReceipt(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await stock.saveStockAdjustment(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect(
      (await stock.saveStockAdjustment(PRIOR, form({ amount: '0' }))).fieldErrors,
    ).toBeDefined();
  });

  it('explains a retired product on a receipt', async () => {
    signIn('member');
    vi.mocked(products.receiveStock).mockRejectedValueOnce(
      new errors.LedgerRefusalError('product_unknown'),
    );
    expect((await stock.saveStockReceipt(PRIOR, receipt())).error).toMatch(/not in the catalog/);
  });

  it('explains a receipt dated in a closed period, rather than failing', async () => {
    signIn('admin');
    vi.mocked(products.receiveStock).mockRejectedValueOnce(
      new errors.ClosedPeriodError('2090-03-04'),
    );
    expect((await stock.saveStockReceipt(PRIOR, receipt())).error).toMatch(
      /is in a closed period, so nothing was saved\. An administrator or the owner can reopen it under Periods/,
    );
  });
});

describe('moving stock to another shop', () => {
  const transfer = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2090-03-04',
      productId: '11',
      toShopId: '2',
      amount: '3',
      idempotencyKey: KEY,
      ...extra,
    });

  it('moves stock out of the current shop, to the shop chosen', async () => {
    const member = signIn('member');
    expect(await stock.saveStockTransfer(PRIOR, transfer())).toEqual({ ok: true });
    expect(products.transferStock).toHaveBeenCalledWith(member, 1, {
      businessDate: '2090-03-04',
      productId: 11,
      variantId: null,
      toShopId: 2,
      amount: '3',
      notes: null,
      idempotencyKey: KEY,
    });
    expect(request.revalidated).toContain('/stock');
  });

  it('refuses a signed-out visitor, the other shop, no shop to go to and nothing to move', async () => {
    expect((await stock.saveStockTransfer(PRIOR, transfer())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await stock.saveStockTransfer(PRIOR, form({}, '2'))).error).toMatch(/South/);
    const noShop = await stock.saveStockTransfer(PRIOR, transfer({ toShopId: '' }));
    expect(noShop.fieldErrors?.toShopId).toBe('Choose the shop it goes to.');
    const nothing = await stock.saveStockTransfer(PRIOR, transfer({ amount: '0' }));
    expect(nothing.fieldErrors?.amount).toMatch(/^Enter an? amount/);
    expect(products.transferStock).not.toHaveBeenCalled();
  });

  it('explains a move to the same shop, and more than the shop has', async () => {
    signIn('member');
    vi.mocked(products.transferStock).mockRejectedValueOnce(
      new errors.LedgerRefusalError('transfer_same_shop'),
    );
    expect((await stock.saveStockTransfer(PRIOR, transfer())).error).toMatch(/another shop/);
    vi.mocked(products.transferStock).mockRejectedValueOnce(
      new errors.LedgerRefusalError('insufficient_stock'),
    );
    expect((await stock.saveStockTransfer(PRIOR, transfer())).error).toMatch(
      /in stock at this shop/,
    );
  });
});

describe('product types and sizes', () => {
  it('adds a type for anyone who keeps the lists, saying how it is sold', async () => {
    const member = signIn('member');
    vi.mocked(products.addProductType).mockResolvedValueOnce({ id: 5, created: true });
    expect(
      await stock.saveProductType(PRIOR, form({ name: ' Candle ', unitKind: 'count' })),
    ).toEqual({ ok: true });
    expect(products.addProductType).toHaveBeenCalledWith(member, {
      name: 'Candle',
      unitKind: 'count',
    });
  });

  it('refuses a signed-out visitor, a unit it does not know, and a name already taken', async () => {
    expect((await stock.saveProductType(PRIOR, form({ name: 'Candle' }))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect(
      (await stock.saveProductType(PRIOR, form({ name: 'Candle', unitKind: 'litres' }))).fieldErrors
        ?.unitKind,
    ).toBe('Choose how this type is measured.');
    vi.mocked(products.addProductType).mockResolvedValueOnce({ id: 5, created: false });
    expect(
      (await stock.saveProductType(PRIOR, form({ name: 'Candle', unitKind: 'count' }))).error,
    ).toBe('A product type with that name already exists.');
  });

  it('adds a size, and explains part of a unit on a counted type', async () => {
    const member = signIn('member');
    vi.mocked(products.addProductSize).mockResolvedValueOnce({ id: 9, created: true });
    expect(
      await stock.saveProductSize(PRIOR, form({ typeId: '5', label: 'QP', amount: '112' })),
    ).toEqual({ ok: true });
    expect(products.addProductSize).toHaveBeenCalledWith(member, {
      typeId: 5,
      label: 'QP',
      amount: '112',
    });
    vi.mocked(products.addProductSize).mockRejectedValueOnce(
      new errors.LedgerRefusalError('whole_units'),
    );
    expect(
      (await stock.saveProductSize(PRIOR, form({ typeId: '5', label: 'Half', amount: '0.5' })))
        .error,
    ).toBe('This product is counted in whole units. Enter a whole number.');
  });

  it('retires a type or a size, and nothing else', async () => {
    const member = signIn('member');
    expect(
      await stock.saveCatalogRowActive(
        PRIOR,
        form({ table: 'product_sizes', id: '9', version: '2', active: 'false' }),
      ),
    ).toEqual({ ok: true });
    expect(products.setCatalogRowActive).toHaveBeenCalledWith(member, 'product_sizes', 9, 2, false);
    expect(
      (
        await stock.saveCatalogRowActive(
          PRIOR,
          form({ table: 'products', id: '9', version: '2', active: 'false' }),
        )
      ).error,
    ).toBe('This page is out of date, so nothing was saved. Reload it and try again.');
    expect(products.setCatalogRowActive).toHaveBeenCalledTimes(1);
  });
});
