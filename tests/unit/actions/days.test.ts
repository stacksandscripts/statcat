import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/revenue/lines', () => ({ listRevenueLines: vi.fn(async () => []) }));

const mutations = await import('@/lib/revenue/mutations');
const { listRevenueLines } = await import('@/lib/revenue/lines');
const errors = await import('@/lib/revenue/errors');
const days = await import('@/app/days/actions');
const packs = await import('@/app/deliveries/actions');

/**
 * The daily workflow's server actions (app/days, app/deliveries): each refuses
 * someone without the capability, refuses a form from the other shop, turns
 * invalid input into field messages, turns the ledger's refusals into a
 * sentence, and revalidates what it changed. The mutations themselves are
 * tested against the database elsewhere.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
  vi.mocked(listRevenueLines).mockResolvedValue([]);
});

describe('saveCounterRevenue', () => {
  const valid = () =>
    form({ businessDate: '2090-03-04', amount: '1,234.50', notes: ' ', idempotencyKey: KEY });

  it('records the day in the current shop and refreshes the day and overview', async () => {
    const member = signIn('member');
    expect(await days.saveCounterRevenue(PRIOR, valid())).toEqual({ ok: true });
    expect(mutations.recordCounterRevenue).toHaveBeenCalledWith(
      member,
      1,
      { businessDate: '2090-03-04', amountCents: 123450, notes: null, idempotencyKey: KEY },
      [],
    );
    expect(request.revalidated).toEqual(['/days/2090-03-04', '/']);
  });

  it('refuses someone who is not signed in, and writes nothing', async () => {
    expect(await days.saveCounterRevenue(PRIOR, valid())).toEqual({
      error: 'You are signed out, so nothing was saved. Sign in again, then try again.',
    });
    expect(mutations.recordCounterRevenue).not.toHaveBeenCalled();
  });

  it('refuses a form opened for the other shop', async () => {
    signIn('member');
    const result = await days.saveCounterRevenue(
      PRIOR,
      form({ businessDate: '2090-03-04', amount: '1' }, '2'),
    );
    expect(result.error).toMatch(/opened for South/);
    expect(mutations.recordCounterRevenue).not.toHaveBeenCalled();
  });

  it('is rejected outright when the post came from another site', async () => {
    signIn('member');
    request.crossOrigin = true;
    await expect(days.saveCounterRevenue(PRIOR, valid())).rejects.toThrow('Cross-origin');
    expect(mutations.recordCounterRevenue).not.toHaveBeenCalled();
  });

  it('sums the lines of a shop that counts in lines, and names a bad one', async () => {
    signIn('member');
    vi.mocked(listRevenueLines).mockResolvedValue([
      { id: 7, name: 'Till', sortOrder: 1 },
      { id: 8, name: 'Card', sortOrder: 2 },
    ] as never);

    const bad = await days.saveCounterRevenue(
      PRIOR,
      form({ businessDate: '2090-03-04', 'line-7': '10', 'line-8': 'ten', idempotencyKey: KEY }),
    );
    expect(Object.values(bad.fieldErrors ?? {})).toEqual([expect.stringMatching(/^Card: /)]);

    await days.saveCounterRevenue(
      PRIOR,
      form({ businessDate: '2090-03-04', 'line-7': '10', 'line-8': '2.50', idempotencyKey: KEY }),
    );
    expect(vi.mocked(mutations.recordCounterRevenue).mock.calls[0]![2].amountCents).toBe(1250);
    expect(vi.mocked(mutations.recordCounterRevenue).mock.calls[0]![3]).toEqual([
      { lineId: 7, amountCents: 1000 },
      { lineId: 8, amountCents: 250 },
    ]);
  });

  it('gives each field its own message', async () => {
    signIn('member');
    const result = await days.saveCounterRevenue(
      PRIOR,
      form({ businessDate: '2090-02-30', amount: '-5', idempotencyKey: 'nope' }),
    );
    expect(result.fieldErrors).toEqual({
      businessDate: 'That date does not exist.',
      amountCents: 'Revenue cannot be negative.',
      idempotencyKey: 'Missing or malformed submission key.',
    });
  });

  it.each([
    [() => new errors.DuplicateDateError('2090-03-04'), /^Sat 4 Mar 2090 already has/],
    [() => new errors.ConcurrentEditError(), /^Someone else changed this entry/],
    [() => new errors.ClosedPeriodError('2090-03-04'), /can reopen it under Periods/],
    [() => new errors.EntryInAnotherShopError(), /./],
    [() => new errors.LedgerRefusalError('insufficient_stock'), /not enough of that product/],
  ])('explains a refusal from the ledger (%#)', async (make, message) => {
    signIn('member');
    vi.mocked(mutations.recordCounterRevenue).mockRejectedValueOnce(make());
    const result = await days.saveCounterRevenue(PRIOR, valid());
    expect(result.error).toMatch(message);
    expect(request.revalidated).toEqual([]);
  });

  it('lets an unexpected failure through rather than reassuring anyone', async () => {
    signIn('member');
    vi.mocked(mutations.recordCounterRevenue).mockRejectedValueOnce(new Error('disk full'));
    await expect(days.saveCounterRevenue(PRIOR, valid())).rejects.toThrow('disk full');
  });
});

describe('saveExpense', () => {
  const valid = () =>
    form({
      businessDate: '2090-03-04',
      amount: '12',
      categoryId: '3',
      payeeId: '9',
      staffId: '',
      idempotencyKey: KEY,
    });

  it('records the expense and refreshes the expense view', async () => {
    signIn('member');
    expect(await days.saveExpense(PRIOR, valid())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addExpense).mock.calls[0]![2]).toMatchObject({
      amountCents: 1200,
      categoryId: 3,
      payeeId: 9,
      staffId: null,
    });
    expect(request.revalidated).toContain('/expenses');
  });

  it('refuses an expense of nothing, and someone signed out', async () => {
    signIn('member');
    const zero = await days.saveExpense(
      PRIOR,
      form({ ...Object.fromEntries(valid()), amount: '0' }),
    );
    expect(zero.fieldErrors?.amountCents).toBe('An expense must be greater than zero.');
    request.principal = null;
    expect((await days.saveExpense(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
  });

  it('explains a payee the category does not use', async () => {
    signIn('member');
    vi.mocked(mutations.addExpense).mockRejectedValueOnce(
      new errors.LedgerRefusalError('payee_not_for_category'),
    );
    expect((await days.saveExpense(PRIOR, valid())).error).toMatch(/not paid under this category/);
  });

  it('refuses when the session has no shop', async () => {
    signIn('member');
    request.shop = null;
    expect((await days.saveExpense(PRIOR, valid())).error).toMatch(/^Choose the shop/);
  });
});

describe('saveBulkSale', () => {
  const valid = () =>
    form({
      businessDate: '2090-03-04',
      productId: '5',
      sizeId: '3',
      quantity: '2',
      unitPrice: '100',
      idempotencyKey: KEY,
    });

  it('records the sale and refreshes stock', async () => {
    signIn('member');
    expect(await days.saveBulkSale(PRIOR, valid())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addBulkSale).mock.calls[0]![2]).toMatchObject({
      productId: 5,
      sizeId: 3,
      quantity: 2,
      unitPriceCents: 10000,
    });
    expect(request.revalidated).toContain('/stock');
  });

  it('asks for a product and one of its sizes', async () => {
    signIn('member');
    const result = await days.saveBulkSale(
      PRIOR,
      form({ ...Object.fromEntries(valid()), productId: '', sizeId: '3kg' }),
    );
    expect(result.fieldErrors).toMatchObject({
      productId: 'Choose a product.',
      sizeId: 'Choose a size.',
    });
  });

  it('refuses a signed-out visitor and explains a retired product', async () => {
    expect((await days.saveBulkSale(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    vi.mocked(mutations.addBulkSale).mockRejectedValueOnce(
      new errors.LedgerRefusalError('product_retired'),
    );
    expect((await days.saveBulkSale(PRIOR, valid())).error).toMatch(/has been retired/);
  });

  it('refuses a form from the other shop', async () => {
    signIn('member');
    expect((await days.saveBulkSale(PRIOR, form({}, '2'))).error).toMatch(/opened for South/);
  });
});

describe('closing and reopening a period', () => {
  const closing = () =>
    form({ periodStart: '2090-01-01', periodEnd: '2090-01-31', note: 'January done' });

  it('is refused to a member', async () => {
    signIn('member');
    expect((await days.closeAccountingPeriod(PRIOR, closing())).error).toBe(
      'Only an administrator or the owner can close a period, so nothing was saved.',
    );
    expect((await days.reopenAccountingPeriod(PRIOR, form({ id: '4' }))).error).toBe(
      'Only an administrator or the owner can reopen a period, so nothing was saved.',
    );
    expect(mutations.closePeriod).not.toHaveBeenCalled();
    expect(mutations.reopenPeriod).not.toHaveBeenCalled();
  });

  it('closes a range for an administrator', async () => {
    const admin = signIn('admin');
    expect(await days.closeAccountingPeriod(PRIOR, closing())).toEqual({ ok: true });
    expect(mutations.closePeriod).toHaveBeenCalledWith(
      admin,
      1,
      '2090-01-01',
      '2090-01-31',
      'January done',
    );
    expect(request.revalidated).toEqual(['/periods', '/']);
  });

  it('refuses a range that ends before it starts', async () => {
    signIn('admin');
    const result = await days.closeAccountingPeriod(
      PRIOR,
      form({ periodStart: '2090-02-01', periodEnd: '2090-01-01' }),
    );
    expect(result.fieldErrors?.periodEnd).toBe('The end date cannot be before the start date.');
  });

  it('explains an overlap with a closed period, and lets anything else through', async () => {
    signIn('admin');
    vi.mocked(mutations.closePeriod).mockRejectedValueOnce(
      Object.assign(new Error('overlap'), { constraint: 'closed_periods_no_overlap' }),
    );
    expect((await days.closeAccountingPeriod(PRIOR, closing())).error).toBe(
      'That range overlaps a period that is already closed.',
    );
    vi.mocked(mutations.closePeriod).mockRejectedValueOnce(new Error('other'));
    await expect(days.closeAccountingPeriod(PRIOR, closing())).rejects.toThrow('other');
  });

  it('refuses a closing form from the other shop', async () => {
    signIn('admin');
    expect((await days.closeAccountingPeriod(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await days.reopenAccountingPeriod(PRIOR, form({}, '2'))).error).toMatch(/South/);
  });

  it('reopens a period by id, and names an unknown one', async () => {
    signIn('admin');
    expect(await days.reopenAccountingPeriod(PRIOR, form({ id: '4' }))).toEqual({ ok: true });
    expect(vi.mocked(mutations.reopenPeriod).mock.calls[0]![2]).toBe(4);
    expect(await days.reopenAccountingPeriod(PRIOR, form({ id: 'x' }))).toEqual({
      error: 'That period was not found, so nothing was changed. Reload the page.',
    });
  });

  it('explains a period already reopened, or in another shop', async () => {
    signIn('admin');
    vi.mocked(mutations.reopenPeriod).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await days.reopenAccountingPeriod(PRIOR, form({ id: '4' }))).error).toMatch(
      /already open/,
    );
    vi.mocked(mutations.reopenPeriod).mockRejectedValueOnce(new errors.EntryInAnotherShopError());
    expect((await days.reopenAccountingPeriod(PRIOR, form({ id: '4' }))).error).toBe(
      new errors.EntryInAnotherShopError().message,
    );
    vi.mocked(mutations.reopenPeriod).mockRejectedValueOnce(new Error('boom'));
    await expect(days.reopenAccountingPeriod(PRIOR, form({ id: '4' }))).rejects.toThrow('boom');
  });
});

describe('savePackReceipt', () => {
  const valid = () =>
    form({
      businessDate: '2090-03-04',
      productId: '7',
      sizeId: '3',
      expectedQuantity: '4',
      actualQuantity: '0',
      idempotencyKey: KEY,
    });

  it('records a receipt, where nothing arriving is a real outcome', async () => {
    signIn('member');
    expect(await packs.savePackReceipt(PRIOR, valid())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addPackReceipt).mock.calls[0]![2]).toMatchObject({
      expectedQuantity: 4,
      actualQuantity: 0,
    });
    expect(request.revalidated).toEqual(['/deliveries', '/']);
  });

  it('refuses a signed-out visitor, a form from the other shop, and a fractional count', async () => {
    expect((await packs.savePackReceipt(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await packs.savePackReceipt(PRIOR, form({}, '2'))).error).toMatch(/South/);
    const result = await packs.savePackReceipt(
      PRIOR,
      form({ ...Object.fromEntries(valid()), expectedQuantity: '1.5' }),
    );
    expect(result.fieldErrors?.expectedQuantity).toBeDefined();
  });

  it('explains a closed period and lets anything else through', async () => {
    signIn('member');
    vi.mocked(mutations.addPackReceipt).mockRejectedValueOnce(
      new errors.ClosedPeriodError('2090-03-04'),
    );
    expect((await packs.savePackReceipt(PRIOR, valid())).error).toMatch(
      /^Sat 4 Mar 2090 is in a closed period/,
    );
    vi.mocked(mutations.addPackReceipt).mockRejectedValueOnce(new Error('boom'));
    await expect(packs.savePackReceipt(PRIOR, valid())).rejects.toThrow('boom');
  });
});
