import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/revenue/bills', async (original) => ({
  ...(await original<typeof import('@/lib/revenue/bills')>()),
  addSupplierBill: vi.fn(),
  payBill: vi.fn(),
  paySupplier: vi.fn(),
  voidSupplierBill: vi.fn(),
}));

const bills = await import('@/lib/revenue/bills');
const errors = await import('@/lib/revenue/errors');
const actions = await import('@/app/bills/actions');

/**
 * Supplier bills' server actions (app/bills): recording a bill, paying it and
 * voiding one entered by mistake.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('saveSupplierBill', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2026-03-02',
      dueDate: '2026-04-01',
      categoryId: '3',
      payeeId: '7',
      reference: ' INV-1 ',
      amount: '1,250.50',
      notes: '',
      idempotencyKey: KEY,
      ...extra,
    });

  it('records a bill in the current shop for anyone who records expenses', async () => {
    const member = signIn('member');
    expect(await actions.saveSupplierBill(PRIOR, valid())).toEqual({ ok: true });
    expect(bills.addSupplierBill).toHaveBeenCalledWith(member, 1, {
      businessDate: '2026-03-02',
      dueDate: '2026-04-01',
      categoryId: 3,
      payeeId: 7,
      reference: 'INV-1',
      amountCents: 125_050,
      notes: null,
      idempotencyKey: KEY,
    });
    expect(request.revalidated).toEqual(['/']);
  });

  it('refuses a bill due before its date, a signed-out visitor and the other shop', async () => {
    expect((await actions.saveSupplierBill(PRIOR, valid())).error).toMatch(
      /^You are signed out, so nothing was saved/,
    );
    signIn('member');
    const early = await actions.saveSupplierBill(PRIOR, valid({ dueDate: '2026-03-01' }));
    expect(early.fieldErrors?.dueDate).toBe('A bill is due on or after its date.');
    const other = form({ amount: '1.00' }, '2');
    expect((await actions.saveSupplierBill(PRIOR, other)).error).toMatch(/South/);
    expect(bills.addSupplierBill).not.toHaveBeenCalled();
  });

  it('says why the database refused', async () => {
    signIn('member');
    vi.mocked(bills.addSupplierBill).mockRejectedValueOnce(
      new errors.LedgerRefusalError('bill_payee'),
    );
    expect((await actions.saveSupplierBill(PRIOR, valid())).error).toMatch(
      /^That supplier is not paid under this category/,
    );
  });
});

describe('payBillAction', () => {
  const valid = () =>
    form({ billId: '9', businessDate: '2026-03-10', amount: '50', idempotencyKey: KEY });

  it('pays a bill and says when a payment does not fit', async () => {
    const member = signIn('member');
    expect(await actions.payBillAction(PRIOR, valid())).toEqual({ ok: true });
    expect(bills.payBill).toHaveBeenCalledWith(member, 1, {
      billId: 9,
      businessDate: '2026-03-10',
      amountCents: 5_000,
      notes: null,
      idempotencyKey: KEY,
    });
    vi.mocked(bills.payBill).mockRejectedValueOnce(new errors.LedgerRefusalError('bill_payment'));
    expect((await actions.payBillAction(PRIOR, valid())).error).toMatch(/^That payment does not/);
  });
});

describe('voidBillAction', () => {
  const valid = () =>
    form({ id: '9', version: '2', reason: 'Entered twice', businessDate: '2026-03-02' });

  it('is for an administrator or the owner', async () => {
    signIn('member');
    expect((await actions.voidBillAction(PRIOR, valid())).error).toBe(
      'Only an administrator or the owner can void a bill.',
    );
    const admin = signIn('admin');
    expect(await actions.voidBillAction(PRIOR, valid())).toEqual({ ok: true });
    expect(bills.voidSupplierBill).toHaveBeenCalledWith(
      admin,
      1,
      9,
      2,
      'Entered twice',
      '2026-03-02',
    );
  });
});

describe('paySupplierAction', () => {
  const valid = () =>
    form({ payeeId: '7', businessDate: '2026-03-10', amount: '80.00', idempotencyKey: KEY });

  it('pays toward a supplier, and says when it is more than they are owed', async () => {
    const member = signIn('member');
    expect(await actions.paySupplierAction(PRIOR, valid())).toEqual({ ok: true });
    expect(bills.paySupplier).toHaveBeenCalledWith(member, 1, {
      payeeId: 7,
      businessDate: '2026-03-10',
      amountCents: 8_000,
      notes: null,
      idempotencyKey: KEY,
    });
    vi.mocked(bills.paySupplier).mockRejectedValueOnce(
      new bills.SupplierPaymentError('That is more than is owed.'),
    );
    expect((await actions.paySupplierAction(PRIOR, valid())).error).toBe(
      'That is more than is owed.',
    );
  });
});
