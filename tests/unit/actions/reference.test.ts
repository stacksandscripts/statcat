import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/revenue/reference-data', async (original) => {
  const real = await original<typeof import('@/lib/revenue/reference-data')>();
  return {
    ...real,
    createReferenceRow: vi.fn(),
    mergeReferenceRows: vi.fn(),
    moveReferenceRow: vi.fn(),
    renameReferenceRow: vi.fn(),
    retireReferenceRow: vi.fn(),
  };
});
vi.mock('@/lib/revenue/buyers', () => ({ addBuyer: vi.fn() }));
vi.mock('@/lib/revenue/stock-categories', () => ({
  setCategoryBuysStock: vi.fn(),
  setCategoryOutsideProfit: vi.fn(),
}));
vi.mock('@/lib/revenue/payees', async (original) => ({
  ...(await original<typeof import('@/lib/revenue/payees')>()),
  addPayee: vi.fn(),
  setPayeeCategories: vi.fn(),
}));

const data = await import('@/lib/revenue/reference-data');
const { addBuyer } = await import('@/lib/revenue/buyers');
const payees = await import('@/lib/revenue/payees');
const { ConcurrentEditError } = await import('@/lib/revenue/errors');
const { setCategoryBuysStock, setCategoryOutsideProfit } =
  await import('@/lib/revenue/stock-categories');
const actions = await import('@/app/reference/actions');

/**
 * Looking after the lists (app/reference/actions.ts): renaming, retiring,
 * merging, reordering, adding, and which categories a payee is paid under.
 */

const PRIOR = {};
const REFRESHED = ['/reference', '/deferred', '/expenses', '/deliveries', '/'];

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('renameAction', () => {
  const valid = () => form({ kind: 'brand', id: '3', version: '2', name: ' New Name ' });

  it('renames a row in the current shop and refreshes every list', async () => {
    const member = signIn('member');
    expect(await actions.renameAction(PRIOR, valid())).toEqual({ notice: 'Renamed.' });
    expect(data.renameReferenceRow).toHaveBeenCalledWith(member, 'brand', 1, 3, 'New Name', 2);
    expect(request.revalidated).toEqual(REFRESHED);
  });

  it('refuses a signed-out visitor, an unknown list, an empty name and the other shop', async () => {
    expect((await actions.renameAction(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    const unknown = await actions.renameAction(
      PRIOR,
      form({ kind: 'planet', id: '3', version: '2', name: 'x' }),
    );
    expect(unknown.fieldErrors?.kind).toBeDefined();
    const empty = await actions.renameAction(
      PRIOR,
      form({ kind: 'brand', id: '3', version: '2', name: ' ' }),
    );
    expect(empty.fieldErrors?.name).toBe('Enter a name.');
    const other = form({ kind: 'brand', id: '3', version: '2', name: 'x' }, '2');
    expect((await actions.renameAction(PRIOR, other)).error).toMatch(/South/);
    expect(data.renameReferenceRow).not.toHaveBeenCalled();
  });

  it.each([
    [() => new data.NameTakenError('brand'), /./],
    [() => new ConcurrentEditError(), /^Someone else changed this/],
    [
      () => Object.assign(new Error('x'), { code: 'SC018' }),
      /cannot be merged into a category that pays staff/,
    ],
    [
      () => Object.assign(new Error('x'), { code: 'SC015' }),
      /only be merged into a category that pays staff/,
    ],
    // Migration 0018: a shared name used in a shop this person does not work at.
    [
      () => Object.assign(new Error('x'), { code: 'SC050' }),
      /^This name is used in shops you do not work at/,
    ],
  ])('explains a refusal (%#)', async (make, message) => {
    signIn('member');
    vi.mocked(data.renameReferenceRow).mockRejectedValueOnce(make());
    expect((await actions.renameAction(PRIOR, valid())).error).toMatch(message);
  });

  it('lets an unexpected failure through', async () => {
    signIn('member');
    vi.mocked(data.renameReferenceRow).mockRejectedValueOnce(new Error('boom'));
    await expect(actions.renameAction(PRIOR, valid())).rejects.toThrow('boom');
  });
});

describe('retireAction', () => {
  it('retires a row from new entries, and puts it back', async () => {
    const member = signIn('member');
    expect(
      await actions.retireAction(
        PRIOR,
        form({ kind: 'variety', id: '3', version: '2', active: 'false' }),
      ),
    ).toEqual({ notice: 'Retired from new entries.' });
    expect(data.retireReferenceRow).toHaveBeenCalledWith(member, 'variety', 1, 3, 2, false);
    expect(
      await actions.retireAction(
        PRIOR,
        form({ kind: 'variety', id: '3', version: '3', active: 'true' }),
      ),
    ).toEqual({ notice: 'Back on the list.' });
  });

  it('refuses a signed-out visitor, a mangled form and the other shop', async () => {
    expect((await actions.retireAction(PRIOR, form({}))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect(
      (
        await actions.retireAction(
          PRIOR,
          form({ kind: 'variety', id: '3', version: '2', active: 'maybe' }),
        )
      ).fieldErrors?.active,
    ).toBeDefined();
    const other = form({ kind: 'variety', id: '3', version: '2', active: 'true' }, '2');
    expect((await actions.retireAction(PRIOR, other)).error).toMatch(/South/);
  });

  it('explains a stale list', async () => {
    signIn('member');
    vi.mocked(data.retireReferenceRow).mockRejectedValueOnce(new ConcurrentEditError());
    const result = await actions.retireAction(
      PRIOR,
      form({ kind: 'variety', id: '3', version: '2', active: 'true' }),
    );
    expect(result.error).toMatch(/so nothing was saved\. Reload the page/);
  });
});

describe('mergeAction', () => {
  const valid = () => form({ kind: 'buyer', sourceId: '3', sourceVersion: '2', targetId: '4' });

  it('is an administrator’s, since it moves entries in closed periods', async () => {
    signIn('member');
    expect((await actions.mergeAction(PRIOR, valid())).error).toMatch(
      /only an administrator or the owner can merge/,
    );
    expect(data.mergeReferenceRows).not.toHaveBeenCalled();
  });

  it('reports how many rows moved', async () => {
    const admin = signIn('admin');
    vi.mocked(data.mergeReferenceRows)
      .mockResolvedValueOnce({ total: 0 } as never)
      .mockResolvedValueOnce({ total: 1 } as never)
      .mockResolvedValueOnce({ total: 5 } as never);
    expect(await actions.mergeAction(PRIOR, valid())).toEqual({
      notice: 'Merged. Nothing pointed at it.',
    });
    expect(await actions.mergeAction(PRIOR, valid())).toEqual({ notice: 'Merged, moving 1 row.' });
    expect(await actions.mergeAction(PRIOR, valid())).toEqual({ notice: 'Merged, moving 5 rows.' });
    expect(data.mergeReferenceRows).toHaveBeenCalledWith(admin, 'buyer', 1, 3, 4, 2);
  });

  it('refuses a mangled form and the other shop, and explains a merge into itself', async () => {
    signIn('admin');
    expect((await actions.mergeAction(PRIOR, form({ kind: 'buyer' }))).fieldErrors).toBeDefined();
    const other = form({ kind: 'buyer', sourceId: '3', sourceVersion: '2', targetId: '4' }, '2');
    expect((await actions.mergeAction(PRIOR, other)).error).toMatch(/South/);
    vi.mocked(data.mergeReferenceRows).mockRejectedValueOnce(new data.MergeIntoSelfError());
    expect((await actions.mergeAction(PRIOR, valid())).error).toBe(
      new data.MergeIntoSelfError().message,
    );
    vi.mocked(data.mergeReferenceRows).mockRejectedValueOnce(
      new data.ProductMergeConflictError('brand'),
    );
    expect((await actions.mergeAction(PRIOR, valid())).error).toBeTruthy();
  });
});

describe('reorderAction', () => {
  const valid = () => form({ kind: 'category', id: '3', version: '2', direction: 'up' });

  it('moves a category, and says so when it is already at the end', async () => {
    const member = signIn('member');
    vi.mocked(data.moveReferenceRow).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await actions.reorderAction(PRIOR, valid())).toEqual({ notice: 'Moved.' });
    expect(await actions.reorderAction(PRIOR, valid())).toEqual({
      notice: 'Already at the end of the list.',
    });
    expect(data.moveReferenceRow).toHaveBeenCalledWith(member, 'category', 3, 2, 'up');
  });

  it('refuses a signed-out visitor, a sideways move and the other shop, and explains an unordered list', async () => {
    expect((await actions.reorderAction(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect(
      (
        await actions.reorderAction(
          PRIOR,
          form({ kind: 'category', id: '3', version: '2', direction: 'left' }),
        )
      ).fieldErrors?.direction,
    ).toBeDefined();
    const other = form({ kind: 'category', id: '3', version: '2', direction: 'up' }, '2');
    expect((await actions.reorderAction(PRIOR, other)).error).toMatch(/South/);
    vi.mocked(data.moveReferenceRow).mockRejectedValueOnce(new data.NotOrderableError('buyers'));
    expect((await actions.reorderAction(PRIOR, valid())).error).toBeTruthy();
  });
});

describe('createAction', () => {
  it('adds a buyer through the buyer list, to this shop', async () => {
    const member = signIn('member');
    vi.mocked(addBuyer).mockResolvedValueOnce({ created: true } as never);
    expect(await actions.createAction(PRIOR, form({ kind: 'buyer', name: 'Invented' }))).toEqual({
      notice: 'Added.',
    });
    expect(addBuyer).toHaveBeenCalledWith(member, 1, 'Invented');
    vi.mocked(addBuyer).mockResolvedValueOnce({ created: false } as never);
    expect(
      (await actions.createAction(PRIOR, form({ kind: 'buyer', name: 'Invented' }))).error,
    ).toMatch(/Invented/);
  });

  it('adds a payee with the categories ticked, and asks for one if none is', async () => {
    const member = signIn('member');
    vi.mocked(payees.addPayee).mockResolvedValueOnce({ created: true } as never);
    expect(
      await actions.createAction(
        PRIOR,
        form({ kind: 'payee', name: 'Invented Payee', categoryId: ['3', '5'] }),
      ),
    ).toEqual({ notice: 'Added.' });
    expect(payees.addPayee).toHaveBeenCalledWith(member, 1, 'Invented Payee', [3, 5]);
    expect(
      await actions.createAction(PRIOR, form({ kind: 'payee', name: 'x', categoryId: 'abc' })),
    ).toEqual({ error: 'Choose the categories this payee is paid under.' });
    vi.mocked(payees.addPayee).mockResolvedValueOnce({ created: false } as never);
    expect(
      (await actions.createAction(PRIOR, form({ kind: 'payee', name: 'Again', categoryId: '3' })))
        .error,
    ).toMatch(/Again/);
  });

  it('adds any other list’s row, saying when it is already there', async () => {
    const member = signIn('member');
    vi.mocked(data.createReferenceRow)
      .mockResolvedValueOnce({ created: true } as never)
      .mockResolvedValueOnce({ created: false } as never);
    expect(await actions.createAction(PRIOR, form({ kind: 'category', name: 'Repairs' }))).toEqual({
      notice: 'Added.',
    });
    expect(data.createReferenceRow).toHaveBeenCalledWith(member, 'category', 1, 'Repairs');
    expect(
      (await actions.createAction(PRIOR, form({ kind: 'category', name: 'Repairs' }))).error,
    ).toMatch(/Repairs/);
  });

  it('refuses a signed-out visitor, an empty name and the other shop', async () => {
    expect((await actions.createAction(PRIOR, form({ kind: 'brand', name: 'x' }))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect(
      (await actions.createAction(PRIOR, form({ kind: 'brand', name: '' }))).fieldErrors?.name,
    ).toBe('Enter a name.');
    expect(
      (await actions.createAction(PRIOR, form({ kind: 'brand', name: 'x' }, '2'))).error,
    ).toMatch(/South/);
  });

  it('explains a name already taken', async () => {
    signIn('member');
    vi.mocked(data.createReferenceRow).mockRejectedValueOnce(new data.NameTakenError('brand'));
    expect((await actions.createAction(PRIOR, form({ kind: 'brand', name: 'x' }))).error).toBe(
      new data.NameTakenError('brand').message,
    );
  });
});

describe('payeeCategoriesAction', () => {
  it('saves which categories a payee is paid under', async () => {
    const member = signIn('member');
    expect(
      await actions.payeeCategoriesAction(PRIOR, form({ id: '8', categoryId: ['3', '4'] })),
    ).toEqual({ notice: 'Saved.' });
    expect(payees.setPayeeCategories).toHaveBeenCalledWith(member, 8, [3, 4]);
  });

  it('refuses a signed-out visitor, a mangled form and the other shop', async () => {
    expect((await actions.payeeCategoriesAction(PRIOR, form({ id: '8' }))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect(
      (await actions.payeeCategoriesAction(PRIOR, form({ id: 'x', categoryId: '3' }))).error,
    ).toBe('Choose the categories this payee is paid under.');
    expect(
      (await actions.payeeCategoriesAction(PRIOR, form({ id: '8', categoryId: '3' }, '2'))).error,
    ).toMatch(/South/);
  });

  it('explains a category the payee still has expenses under', async () => {
    signIn('member');
    vi.mocked(payees.setPayeeCategories).mockRejectedValueOnce(
      new payees.PayeeCategoryError('Still in use.'),
    );
    expect(await actions.payeeCategoriesAction(PRIOR, form({ id: '8', categoryId: '3' }))).toEqual({
      error: 'Still in use.',
    });
  });
});

describe('categoryStockAction', () => {
  const valid = (buysStock = 'true') => form({ id: '4', version: '3', buysStock });

  it('lets the owner count a category as stock bought, and back', async () => {
    const owner = signIn('owner');
    expect(await actions.categoryStockAction(PRIOR, valid())).toEqual({
      notice: 'Profit and loss now counts these expenses as stock bought.',
    });
    expect(setCategoryBuysStock).toHaveBeenCalledWith(owner, 4, 3, true);
    expect(request.revalidated).toEqual([...REFRESHED, '/profit']);
    expect((await actions.categoryStockAction(PRIOR, valid('false'))).notice).toMatch(
      /running costs/,
    );
    expect(setCategoryBuysStock).toHaveBeenLastCalledWith(owner, 4, 3, false);
  });

  it('refuses anyone but the owner, a bad form and the other shop', async () => {
    signIn('admin');
    expect((await actions.categoryStockAction(PRIOR, valid())).error).toBe(
      'Only the owner says which categories buy stock.',
    );
    signIn('owner');
    expect(
      (await actions.categoryStockAction(PRIOR, valid('maybe'))).fieldErrors?.buysStock,
    ).toBeDefined();
    const other = form({ id: '4', version: '3', buysStock: 'true' }, '2');
    expect((await actions.categoryStockAction(PRIOR, other)).error).toMatch(/South/);
    expect(setCategoryBuysStock).not.toHaveBeenCalled();
  });

  it('says why the database refused', async () => {
    signIn('owner');
    vi.mocked(setCategoryBuysStock).mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'SC069' }),
    );
    expect((await actions.categoryStockAction(PRIOR, valid())).error).toMatch(
      /^Only the owner says which categories buy stock, and a category that pays staff/,
    );
    vi.mocked(setCategoryBuysStock).mockRejectedValueOnce(new ConcurrentEditError());
    expect((await actions.categoryStockAction(PRIOR, valid())).error).toMatch(
      /^Someone else changed this/,
    );
  });
});

describe('categoryOutsideProfitAction', () => {
  const valid = (outsideProfit = 'true') => form({ id: '4', version: '3', outsideProfit });

  it('lets the owner mark a category as not a business cost, and back', async () => {
    const owner = signIn('owner');
    expect(await actions.categoryOutsideProfitAction(PRIOR, valid())).toEqual({
      notice: 'Profit and loss now leaves these expenses out of the costs.',
    });
    expect(setCategoryOutsideProfit).toHaveBeenCalledWith(owner, 4, 3, true);
    expect(request.revalidated).toEqual([...REFRESHED, '/profit']);
    expect((await actions.categoryOutsideProfitAction(PRIOR, valid('false'))).notice).toMatch(
      /running costs/,
    );
    expect(setCategoryOutsideProfit).toHaveBeenLastCalledWith(owner, 4, 3, false);
  });

  it('refuses anyone but the owner, a bad form and the other shop', async () => {
    signIn('admin');
    expect((await actions.categoryOutsideProfitAction(PRIOR, valid())).error).toBe(
      'Only the owner says which categories are not a cost of the business.',
    );
    signIn('owner');
    expect(
      (await actions.categoryOutsideProfitAction(PRIOR, valid('maybe'))).fieldErrors?.outsideProfit,
    ).toBeDefined();
    const other = form({ id: '4', version: '3', outsideProfit: 'true' }, '2');
    expect((await actions.categoryOutsideProfitAction(PRIOR, other)).error).toMatch(/South/);
    expect(setCategoryOutsideProfit).not.toHaveBeenCalled();
  });

  it('says why the database refused', async () => {
    signIn('owner');
    vi.mocked(setCategoryOutsideProfit).mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'SC085' }),
    );
    expect((await actions.categoryOutsideProfitAction(PRIOR, valid())).error).toMatch(
      /^Only the owner says which categories are not a cost of the business, and a category that buys stock/,
    );
    vi.mocked(setCategoryOutsideProfit).mockRejectedValueOnce(new ConcurrentEditError());
    expect((await actions.categoryOutsideProfitAction(PRIOR, valid())).error).toMatch(
      /^Someone else changed this/,
    );
  });
});
