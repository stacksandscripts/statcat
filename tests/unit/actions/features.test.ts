import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, reset, signIn, switchOff } from './harness';
import { FEATURE_OFF_MESSAGE } from '@/lib/settings/options';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/revenue/products');
vi.mock('@/lib/settings/business', async (original) => ({
  ...(await original<typeof import('@/lib/settings/business')>()),
  saveFeatures: vi.fn(),
}));
vi.mock('@/lib/reporting/today', () => ({ businessToday: () => '2090-06-15' }));

const mutations = await import('@/lib/revenue/mutations');
const products = await import('@/lib/revenue/products');
const settings = await import('@/lib/settings/business');
const packs = await import('@/app/deliveries/actions');
const days = await import('@/app/days/actions');
const stock = await import('@/app/stock/actions');
const credit = await import('@/app/deferred/actions');
const loans = await import('@/app/loans/actions');
const settingsActions = await import('@/app/settings/actions');

/**
 * Features the owner switched off: every action that would
 * record something new in one refuses before reaching the database, which
 * refuses all the same (SC033, tests/integration/features.test.ts).
 */

const PRIOR = {};
const OFF = { error: FEATURE_OFF_MESSAGE };

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('a switched-off feature', () => {
  it('takes no pack receipt', async () => {
    signIn('admin');
    switchOff('packs');
    const result = await packs.savePackReceipt(
      PRIOR,
      form({
        businessDate: '2090-03-04',
        productId: '7',
        sizeId: '3',
        expectedQuantity: '4',
        actualQuantity: '4',
        idempotencyKey: KEY,
      }),
    );
    expect(result).toEqual(OFF);
    expect(mutations.addPackReceipt).not.toHaveBeenCalled();
  });

  it('takes no product sale, product, type, size or stock movement', async () => {
    signIn('owner');
    switchOff('stock', 'credit');
    const sale = form({
      businessDate: '2090-03-04',
      productId: '5',
      sizeId: '3',
      quantity: '2',
      unitPrice: '100',
      idempotencyKey: KEY,
    });
    expect(await days.saveBulkSale(PRIOR, sale)).toEqual(OFF);
    expect(mutations.addBulkSale).not.toHaveBeenCalled();

    const movement = form({
      businessDate: '2090-03-04',
      productId: '11',
      amount: '2',
      notes: 'recount',
      idempotencyKey: KEY,
    });
    expect(await stock.saveStockReceipt(PRIOR, movement)).toEqual(OFF);
    expect(await stock.saveStockAdjustment(PRIOR, movement)).toEqual(OFF);
    expect(
      await stock.saveProduct(PRIOR, form({ typeId: '1', brandName: 'B', varietyName: 'N' })),
    ).toEqual(OFF);
    expect(await stock.saveProductCost(PRIOR, form({ id: '1', cost: '10' }))).toEqual(OFF);
    expect(await stock.saveProductActive(PRIOR, form({ id: '1', active: 'false' }))).toEqual(OFF);
    expect(await stock.saveProductType(PRIOR, form({ name: 'T', unitKind: 'count' }))).toEqual(OFF);
    expect(await stock.saveProductSize(PRIOR, form({ typeId: '1', label: 'S' }))).toEqual(OFF);
    expect(await stock.saveCatalogRowActive(PRIOR, form({ id: '1', active: 'false' }))).toEqual(
      OFF,
    );
    for (const call of Object.values(products)) {
      if (vi.isMockFunction(call)) expect(call).not.toHaveBeenCalled();
    }
  });

  it('takes no credit sale or payment', async () => {
    signIn('member');
    switchOff('credit');
    const sale = form({
      businessDate: '2090-03-04',
      buyerId: '4',
      productId: '5',
      sizeId: '3',
      quantity: '1',
      unitPrice: '500',
      idempotencyKey: KEY,
    });
    expect(await credit.saveDeferredSale(PRIOR, sale)).toEqual(OFF);
    const payment = form({
      saleId: '9',
      businessDate: '2090-03-10',
      amount: '50',
      idempotencyKey: KEY,
    });
    expect(await credit.saveDeferredPayment(PRIOR, payment)).toEqual(OFF);
    expect(mutations.addDeferredSale).not.toHaveBeenCalled();
    expect(mutations.addDeferredPayment).not.toHaveBeenCalled();
  });

  it('takes no loan or repayment', async () => {
    signIn('admin');
    switchOff('loans');
    const loan = form({
      businessDate: '2090-03-04',
      buyerId: '4',
      principal: '200',
      interest: '0',
      idempotencyKey: KEY,
    });
    expect(await loans.saveCashLoan(PRIOR, loan)).toEqual(OFF);
    const repayment = form({
      loanId: '3',
      businessDate: '2090-03-20',
      amount: '200',
      idempotencyKey: KEY,
    });
    expect(await loans.saveLoanRepayment(PRIOR, repayment)).toEqual(OFF);
    expect(mutations.addCashLoan).not.toHaveBeenCalled();
    expect(mutations.addLoanRepayment).not.toHaveBeenCalled();
  });

  it('leaves the features that are on alone', async () => {
    signIn('admin');
    switchOff('packs', 'credit');
    const loan = form({
      businessDate: '2090-03-04',
      buyerId: '4',
      principal: '200',
      interest: '0',
      idempotencyKey: KEY,
    });
    expect(await loans.saveCashLoan(PRIOR, loan)).toEqual({ ok: true });
    expect(mutations.addCashLoan).toHaveBeenCalledTimes(1);
  });
});

describe('saveFeaturesAction', () => {
  const choose = (...on: string[]) =>
    form({ version: '3', ...Object.fromEntries(on.map((key) => [`feature-${key}`, 'on'])) });

  it('saves the ticked boxes as on and the rest as off, for the owner', async () => {
    const owner = signIn('owner');
    expect(await settingsActions.saveFeaturesAction(PRIOR, choose('stock', 'loans'))).toEqual({
      notice: 'Features saved.',
    });
    expect(settings.saveFeatures).toHaveBeenCalledWith(
      owner,
      { packs: false, stock: true, credit: false, loans: true },
      3,
    );
  });

  it('refuses Credit without Products & stock before asking the database', async () => {
    signIn('owner');
    const result = await settingsActions.saveFeaturesAction(PRIOR, choose('credit'));
    expect(result.error).toMatch(/Credit needs Products & stock/);
    expect(settings.saveFeatures).not.toHaveBeenCalled();
  });

  it('refuses Packs without Products & stock too: pack receipts name products', async () => {
    signIn('owner');
    const result = await settingsActions.saveFeaturesAction(PRIOR, choose('packs', 'loans'));
    expect(result.error).toMatch(/Delivery checks need Products & stock/);
    expect(result.fieldErrors).toEqual({ 'feature-packs': result.error });
    expect(settings.saveFeatures).not.toHaveBeenCalled();
  });

  it('is the owner’s alone', async () => {
    signIn('admin');
    expect((await settingsActions.saveFeaturesAction(PRIOR, choose())).error).toMatch(/owner/);
    expect(settings.saveFeatures).not.toHaveBeenCalled();
  });

  it('explains what the database refused', async () => {
    signIn('owner');
    vi.mocked(settings.saveFeatures).mockRejectedValueOnce(
      new settings.SettingsRefusedError('balance_open'),
    );
    expect((await settingsActions.saveFeaturesAction(PRIOR, choose('stock'))).error).toMatch(
      /still owed/,
    );
  });
});
