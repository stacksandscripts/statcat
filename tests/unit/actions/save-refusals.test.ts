import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/revenue/lines', () => ({ listRevenueLines: vi.fn(async () => []) }));
vi.mock('@/lib/reporting/today', () => ({ businessToday: () => '2090-06-15' }));

const mutations = await import('@/lib/revenue/mutations');
const { listRevenueLines } = await import('@/lib/revenue/lines');
const errors = await import('@/lib/revenue/errors');
const days = await import('@/app/days/actions');
const credit = await import('@/app/deferred/actions');
const loans = await import('@/app/loans/actions');
const packs = await import('@/app/deliveries/actions');

/**
 * Every save explains the same refusals in the same words (refusalText in
 * lib/revenue/errors.ts). Each actions file used to keep its own list, and the
 * lists drifted: a double submit whose first entry could not be found was
 * explained on bills and stock, but reached an error page from a day's
 * entries, credit, loans and deliveries. Every amount here is invented.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
  vi.mocked(listRevenueLines).mockResolvedValue([]);
});

const saves = [
  {
    name: "a day's revenue",
    mutation: () => vi.mocked(mutations.recordCounterRevenue),
    save: () =>
      days.saveCounterRevenue(
        PRIOR,
        form({ businessDate: '2090-03-04', amount: '120.00', notes: '', idempotencyKey: KEY }),
      ),
  },
  {
    name: 'a credit payment',
    mutation: () => vi.mocked(mutations.addDeferredPayment),
    save: () =>
      credit.saveDeferredPayment(
        PRIOR,
        form({ saleId: '9', businessDate: '2090-03-10', amount: '50', idempotencyKey: KEY }),
      ),
  },
  {
    name: 'a delivery check',
    mutation: () => vi.mocked(mutations.addPackReceipt),
    save: () =>
      packs.savePackReceipt(
        PRIOR,
        form({
          businessDate: '2090-03-04',
          productId: '7',
          sizeId: '3',
          expectedQuantity: '4',
          actualQuantity: '4',
          idempotencyKey: KEY,
        }),
      ),
  },
];

describe('a double submit whose first entry cannot be found', () => {
  it.each(saves)('is explained on $name, not an error page', async ({ mutation, save }) => {
    signIn('admin');
    const lost = new errors.EntryNotFoundAfterRetryError('entry');
    mutation().mockRejectedValueOnce(lost);
    expect(await save()).toEqual({ error: lost.message });
  });
});

describe('the same refusal', () => {
  it.each(saves)('reads the same on $name', async ({ mutation, save }) => {
    signIn('admin');
    mutation().mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await save()).error).toBe(errors.editConflict('entry'));
  });

  it('leaves anything unexpected to the error page', async () => {
    signIn('admin');
    vi.mocked(mutations.recordCounterRevenue).mockRejectedValueOnce(new Error('boom'));
    await expect(saves[0]!.save()).rejects.toThrow('boom');
  });
});

describe('a cash loan', () => {
  it('explains a lost double submit too', async () => {
    signIn('admin');
    const lost = new errors.EntryNotFoundAfterRetryError('cash loan');
    vi.mocked(mutations.addCashLoan).mockRejectedValueOnce(lost);
    const result = await loans.saveCashLoan(
      PRIOR,
      form({
        businessDate: '2090-03-04',
        buyerId: '4',
        principal: '200',
        interest: '20',
        dueDate: '',
        notes: '',
        idempotencyKey: KEY,
      }),
    );
    expect(result).toEqual({ error: lost.message });
  });
});
