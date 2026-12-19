import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/revenue/money-in', async (original) => ({
  ...(await original<typeof import('@/lib/revenue/money-in')>()),
  addMoneyIn: vi.fn(),
  voidMoneyIn: vi.fn(),
}));

const moneyIn = await import('@/lib/revenue/money-in');
const errors = await import('@/lib/revenue/errors');
const actions = await import('@/app/money-in/actions');

/**
 * The server actions for money in that is not revenue (app/money-in):
 * recording an entry, and voiding one recorded by mistake.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('saveMoneyIn', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2026-03-02',
      kind: 'capital',
      amount: '2,500.00',
      notes: ' From savings ',
      idempotencyKey: KEY,
      ...extra,
    });

  it('records what the owner put in, with no supplier or category', async () => {
    const admin = signIn('admin');
    expect(await actions.saveMoneyIn(PRIOR, valid())).toEqual({ ok: true });
    expect(moneyIn.addMoneyIn).toHaveBeenCalledWith(admin, 1, {
      businessDate: '2026-03-02',
      kind: 'capital',
      amountCents: 250_000,
      categoryId: null,
      payeeId: null,
      notes: 'From savings',
      idempotencyKey: KEY,
    });
    expect(request.revalidated).toEqual(['/money-in', '/profit']);
  });

  it('records a refund with its supplier and category, and asks for both', async () => {
    signIn('owner');
    const refund = valid({ kind: 'refund', categoryId: '3', payeeId: '7' });
    expect(await actions.saveMoneyIn(PRIOR, refund)).toEqual({ ok: true });
    expect(vi.mocked(moneyIn.addMoneyIn).mock.calls[0]![2]).toMatchObject({
      kind: 'refund',
      categoryId: 3,
      payeeId: 7,
    });
    const bare = await actions.saveMoneyIn(PRIOR, valid({ kind: 'refund' }));
    expect(bare.fieldErrors?.categoryId).toBe('Choose the category the refund is for.');
    expect(bare.fieldErrors?.payeeId).toBe('Choose the supplier.');
  });

  it('refuses a member, a kind it does not know, nothing or less, and the other shop', async () => {
    signIn('member');
    expect((await actions.saveMoneyIn(PRIOR, valid())).error).toMatch(
      /^Only an administrator or the owner/,
    );
    signIn('admin');
    expect((await actions.saveMoneyIn(PRIOR, valid({ kind: 'sale' }))).fieldErrors?.kind).toBe(
      'Choose what kind of money this is.',
    );
    expect(
      (await actions.saveMoneyIn(PRIOR, valid({ amount: '0' }))).fieldErrors?.amountCents,
    ).toBe('The amount must be greater than zero.');
    const other = form({ amount: '1.00' }, '2');
    expect((await actions.saveMoneyIn(PRIOR, other)).error).toMatch(/South/);
    expect(moneyIn.addMoneyIn).not.toHaveBeenCalled();
  });

  it('says why the database refused', async () => {
    signIn('admin');
    vi.mocked(moneyIn.addMoneyIn).mockRejectedValueOnce(
      new errors.LedgerRefusalError('money_in_rules'),
    );
    expect((await actions.saveMoneyIn(PRIOR, valid())).error).toMatch(
      /^Money in is fixed once recorded/,
    );
    vi.mocked(moneyIn.addMoneyIn).mockRejectedValueOnce(new errors.ClosedPeriodError('2026-03-02'));
    expect((await actions.saveMoneyIn(PRIOR, valid())).error).toMatch(/closed/i);
  });
});

describe('voidMoneyInAction', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({ id: '12', version: '1', reason: 'Entered twice', ...extra });

  it('voids an entry in the current shop, with the reason', async () => {
    const admin = signIn('admin');
    expect(await actions.voidMoneyInAction(PRIOR, valid())).toEqual({ ok: true });
    expect(moneyIn.voidMoneyIn).toHaveBeenCalledWith(admin, 1, 12, 1, 'Entered twice');
  });

  it('refuses a member, a missing reason and a stale page', async () => {
    signIn('member');
    expect((await actions.voidMoneyInAction(PRIOR, valid())).error).toMatch(
      /^Only an administrator or the owner/,
    );
    signIn('admin');
    expect(
      (await actions.voidMoneyInAction(PRIOR, valid({ reason: '' }))).fieldErrors?.reason,
    ).toBeDefined();
    vi.mocked(moneyIn.voidMoneyIn).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await actions.voidMoneyInAction(PRIOR, valid())).error).toMatch(
      /^Someone else changed this entry/,
    );
  });
});
