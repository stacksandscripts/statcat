import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/revenue/lines', () => ({ listRevenueLines: vi.fn(async () => []) }));
vi.mock('@/lib/revenue/till-check', () => ({
  recordTillCheck: vi.fn(),
  voidTillCheck: vi.fn(),
}));

const till = await import('@/lib/revenue/till-check');
const errors = await import('@/lib/revenue/errors');
const days = await import('@/app/days/actions');

/**
 * The till check's server actions (app/days/actions.ts, migration 0047):
 * anyone who records a day records its check, and an administrator or the
 * owner voids one.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('saveTillCheck', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2090-03-04',
      float: '100.00',
      cashIn: '1,450.00',
      cashOut: '',
      counted: '1,548.00',
      notes: ' Coins short ',
      idempotencyKey: KEY,
      ...extra,
    });

  it('records the check in the current shop, a blank figure as nothing', async () => {
    const member = signIn('member');
    expect(await days.saveTillCheck(PRIOR, valid())).toEqual({ ok: true });
    expect(till.recordTillCheck).toHaveBeenCalledWith(member, 1, {
      businessDate: '2090-03-04',
      floatCents: 100_00,
      cashInCents: 1450_00,
      cashOutCents: 0,
      countedCents: 1548_00,
      notes: 'Coins short',
      idempotencyKey: KEY,
    });
    expect(request.revalidated).toEqual(['/days/2090-03-04', '/reports']);
  });

  it('asks for the cash taken and the cash counted, and refuses less than nothing', async () => {
    signIn('member');
    expect(
      (await days.saveTillCheck(PRIOR, valid({ counted: '' }))).fieldErrors?.countedCents,
    ).toBeDefined();
    expect(
      (await days.saveTillCheck(PRIOR, valid({ cashIn: '' }))).fieldErrors?.cashInCents,
    ).toBeDefined();
    expect(
      (await days.saveTillCheck(PRIOR, valid({ cashOut: '-5.00' }))).fieldErrors?.cashOutCents,
    ).toBe('An amount of cash cannot be negative.');
    expect(till.recordTillCheck).not.toHaveBeenCalled();
  });

  it('refuses the other shop, and says why the database refused', async () => {
    signIn('member');
    expect((await days.saveTillCheck(PRIOR, form({ cashIn: '1.00' }, '2'))).error).toMatch(/South/);
    vi.mocked(till.recordTillCheck).mockRejectedValueOnce(
      new errors.LedgerRefusalError('till_check_rules'),
    );
    expect((await days.saveTillCheck(PRIOR, valid())).error).toMatch(
      /^A day’s till is checked once/,
    );
    vi.mocked(till.recordTillCheck).mockRejectedValueOnce(
      new errors.ClosedPeriodError('2090-03-04'),
    );
    expect((await days.saveTillCheck(PRIOR, valid())).error).toMatch(/closed/i);
  });
});

describe('voidTillCheckAction', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({
      id: '12',
      version: '1',
      reason: 'Counted the wrong drawer',
      businessDate: '2090-03-04',
      ...extra,
    });

  it('voids a check in the current shop, with the reason', async () => {
    const admin = signIn('admin');
    expect(await days.voidTillCheckAction(PRIOR, valid())).toEqual({ ok: true });
    expect(till.voidTillCheck).toHaveBeenCalledWith(admin, 1, 12, 1, 'Counted the wrong drawer');
    expect(request.revalidated).toEqual(['/days/2090-03-04', '/reports']);
  });

  it('refuses a member, a missing reason and a stale page', async () => {
    signIn('member');
    expect((await days.voidTillCheckAction(PRIOR, valid())).error).toBeDefined();
    expect(till.voidTillCheck).not.toHaveBeenCalled();
    signIn('admin');
    expect(
      (await days.voidTillCheckAction(PRIOR, valid({ reason: '' }))).fieldErrors?.reason,
    ).toBeDefined();
    vi.mocked(till.voidTillCheck).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await days.voidTillCheckAction(PRIOR, valid())).error).toBeDefined();
  });
});
