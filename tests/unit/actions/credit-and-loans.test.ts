import { beforeEach, describe, expect, it, vi } from 'vitest';
import { form, KEY, request, reset, signIn } from './harness';

vi.mock('next/cache', () => import('./harness'));
vi.mock('next/navigation', () => import('./harness'));
vi.mock('@/lib/auth/current', () => import('./harness'));
vi.mock('@/lib/shops/current', () => import('./harness'));
vi.mock('@/lib/features', () => import('./harness'));
vi.mock('@/lib/revenue/mutations');
vi.mock('@/lib/revenue/buyers');
vi.mock('@/lib/reporting/today', () => ({ businessToday: () => '2090-06-15' }));

const mutations = await import('@/lib/revenue/mutations');
const buyers = await import('@/lib/revenue/buyers');
const errors = await import('@/lib/revenue/errors');
const credit = await import('@/app/deferred/actions');
const loans = await import('@/app/loans/actions');

/**
 * The credit ledger's and cash loans' server actions (app/deferred, app/loans).
 * Loans are for administrators and the owner; credit for anyone who records.
 */

const PRIOR = {};

beforeEach(() => {
  reset();
  vi.clearAllMocks();
});

describe('saveBuyer', () => {
  it('adds a buyer to this shop’s list', async () => {
    const member = signIn('member');
    vi.mocked(buyers.addBuyer).mockResolvedValueOnce({ id: 1, created: true } as never);
    expect(await credit.saveBuyer(PRIOR, form({ name: ' Invented Buyer ' }))).toEqual({ ok: true });
    expect(buyers.addBuyer).toHaveBeenCalledWith(member, 1, 'Invented Buyer');
  });

  it('says so when the buyer is already listed, rather than adding a second', async () => {
    signIn('member');
    vi.mocked(buyers.addBuyer).mockResolvedValueOnce({ id: 1, created: false } as never);
    const result = await credit.saveBuyer(PRIOR, form({ name: 'Invented Buyer' }));
    expect(result.error).toMatch(/Invented Buyer/);
  });

  it('refuses a signed-out visitor, the other shop and an empty name', async () => {
    expect((await credit.saveBuyer(PRIOR, form({ name: 'x' }))).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await credit.saveBuyer(PRIOR, form({ name: 'x' }, '2'))).error).toMatch(/South/);
    expect((await credit.saveBuyer(PRIOR, form({ name: '  ' }))).fieldErrors?.name).toBe(
      'Enter a name.',
    );
  });

  it('explains a refusal and lets anything else through', async () => {
    signIn('member');
    vi.mocked(buyers.addBuyer).mockRejectedValueOnce(new errors.ConcurrentEditError());
    expect((await credit.saveBuyer(PRIOR, form({ name: 'x' }))).error).toMatch(/Reload the page/);
    vi.mocked(buyers.addBuyer).mockRejectedValueOnce(new Error('boom'));
    await expect(credit.saveBuyer(PRIOR, form({ name: 'x' }))).rejects.toThrow('boom');
  });
});

describe('saveDeferredSale', () => {
  const valid = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2090-03-04',
      buyerId: '4',
      productId: '5',
      sizeId: '3',
      quantity: '1',
      unitPrice: '500',
      dueDate: '2090-04-01',
      notes: '',
      idempotencyKey: KEY,
      ...extra,
    });

  it('records the debt and refreshes the ledger and the day', async () => {
    signIn('member');
    expect(await credit.saveDeferredSale(PRIOR, valid())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addDeferredSale).mock.calls[0]![2]).toMatchObject({
      buyerId: 4,
      productId: 5,
      sizeId: 3,
      unitPriceCents: 50000,
      dueDate: '2090-04-01',
    });
    expect(request.revalidated).toEqual([
      '/deferred',
      '/stock',
      '/',
      '/reports',
      '/days/2090-03-04',
    ]);
  });

  it('refuses a debt due before the goods went out, or of nothing', async () => {
    signIn('member');
    expect(
      (await credit.saveDeferredSale(PRIOR, valid({ dueDate: '2090-03-01' }))).fieldErrors?.dueDate,
    ).toBe('Payment cannot be due before the goods went out.');
    expect(
      (await credit.saveDeferredSale(PRIOR, valid({ unitPrice: '0' }))).fieldErrors?.unitPriceCents,
    ).toBe('Enter a price above zero.');
  });

  it.each([
    [() => new errors.ClosedPeriodError('2090-03-04'), /can reopen it under Periods/],
    [() => new errors.LedgerRefusalError('buyer_not_in_shop'), /not on this shop's list/],
    [() => new errors.EntryInAnotherShopError(), /./],
    [() => new errors.ConcurrentEditError(), /^Someone else changed this entry/],
  ])('explains a refusal (%#)', async (make, message) => {
    signIn('member');
    vi.mocked(mutations.addDeferredSale).mockRejectedValueOnce(make());
    expect((await credit.saveDeferredSale(PRIOR, valid())).error).toMatch(message);
  });

  it('refuses a signed-out visitor and the other shop', async () => {
    expect((await credit.saveDeferredSale(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
    signIn('member');
    expect((await credit.saveDeferredSale(PRIOR, form({}, '2'))).error).toMatch(/South/);
  });
});

describe('saveDeferredPayment', () => {
  const valid = () =>
    form({ saleId: '9', businessDate: '2090-03-10', amount: '50', idempotencyKey: KEY });

  it('records a payment against the sale', async () => {
    signIn('member');
    expect(await credit.saveDeferredPayment(PRIOR, valid())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addDeferredPayment).mock.calls[0]![2]).toMatchObject({
      saleId: 9,
      amountCents: 5000,
    });
  });

  it('explains an overpayment, and refuses the signed out, the other shop and nothing', async () => {
    signIn('member');
    vi.mocked(mutations.addDeferredPayment).mockRejectedValueOnce(
      new errors.LedgerRefusalError('overpayment'),
    );
    expect((await credit.saveDeferredPayment(PRIOR, valid())).error).toBeTruthy();
    expect((await credit.saveDeferredPayment(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect(
      (
        await credit.saveDeferredPayment(
          PRIOR,
          form({ ...Object.fromEntries(valid()), amount: '0' }),
        )
      ).fieldErrors?.amountCents,
    ).toBe('Enter an amount above zero.');
    request.principal = null;
    expect((await credit.saveDeferredPayment(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
  });
});

describe('writeOffSale', () => {
  const valid = () =>
    form({ id: '9', version: '2', reason: 'buyer moved away', businessDate: '2090-05-01' });

  it('writes the debt off on the date given', async () => {
    const admin = signIn('admin');
    expect(await credit.writeOffSale(PRIOR, valid())).toEqual({ ok: true });
    expect(mutations.writeOffDeferredSale).toHaveBeenCalledWith(
      admin,
      1,
      9,
      2,
      'buyer moved away',
      '2090-05-01',
    );
  });

  it('refuses a member: a write-off is an administrator’s or the owner’s', async () => {
    signIn('member');
    expect((await credit.writeOffSale(PRIOR, valid())).error).toBe(
      'Only an administrator or the owner can write off debts, so nothing was saved.',
    );
    expect(mutations.writeOffDeferredSale).not.toHaveBeenCalled();
    signIn('owner');
    expect(await credit.writeOffSale(PRIOR, valid())).toEqual({ ok: true });
  });

  it('asks for a reason and refuses the signed out and the other shop', async () => {
    signIn('admin');
    expect(
      (await credit.writeOffSale(PRIOR, form({ id: '9', version: '2', reason: 'no' }))).fieldErrors
        ?.reason,
    ).toMatch(/short reason/);
    expect((await credit.writeOffSale(PRIOR, form({}, '2'))).error).toMatch(/South/);
    request.principal = null;
    expect((await credit.writeOffSale(PRIOR, valid())).error).toBe(
      'You are signed out, so nothing was saved. Sign in again, then try again.',
    );
  });

  it('explains a stale form', async () => {
    signIn('admin');
    vi.mocked(mutations.writeOffDeferredSale).mockRejectedValueOnce(
      new errors.ConcurrentEditError(),
    );
    expect((await credit.writeOffSale(PRIOR, valid())).error).toMatch(/^Someone else changed/);
  });
});

describe('cash loans', () => {
  const loan = (extra: Record<string, string> = {}) =>
    form({
      businessDate: '2090-03-04',
      buyerId: '4',
      principal: '200',
      interest: '20',
      dueDate: '',
      notes: 'short loan',
      idempotencyKey: KEY,
      ...extra,
    });
  const repayment = () =>
    form({ loanId: '3', businessDate: '2090-03-20', amount: '220', idempotencyKey: KEY });
  const writeOff = () => form({ id: '3', version: '1', reason: 'never coming back' });

  it('are refused to a member, at every step', async () => {
    signIn('member');
    const refused = 'Only an administrator or the owner can manage cash loans.';
    expect((await loans.saveCashLoan(PRIOR, loan())).error).toBe(refused);
    expect((await loans.saveLoanRepayment(PRIOR, repayment())).error).toBe(refused);
    expect((await loans.writeOffLoan(PRIOR, writeOff())).error).toBe(refused);
    expect(mutations.addCashLoan).not.toHaveBeenCalled();
    expect(mutations.addLoanRepayment).not.toHaveBeenCalled();
    expect(mutations.writeOffCashLoan).not.toHaveBeenCalled();
  });

  it('lends, takes a repayment, and refreshes wherever interest shows', async () => {
    signIn('admin');
    expect(await loans.saveCashLoan(PRIOR, loan())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addCashLoan).mock.calls[0]![2]).toMatchObject({
      principalCents: 20000,
      interestCents: 2000,
      dueDate: null,
    });
    expect(request.revalidated).toEqual([
      '/loans',
      '/',
      '/reports',
      '/expenses',
      '/days/2090-03-04',
    ]);
    expect(await loans.saveLoanRepayment(PRIOR, repayment())).toEqual({ ok: true });
    expect(vi.mocked(mutations.addLoanRepayment).mock.calls[0]![2]).toMatchObject({
      loanId: 3,
      amountCents: 22000,
    });
  });

  it('writes a loan off today, booking the bad debt on that day', async () => {
    const admin = signIn('admin');
    expect(await loans.writeOffLoan(PRIOR, writeOff())).toEqual({ ok: true });
    expect(mutations.writeOffCashLoan).toHaveBeenCalledWith(
      admin,
      1,
      3,
      1,
      'never coming back',
      '2090-06-15',
    );
    expect(request.revalidated).toContain('/days/2090-06-15');
  });

  it('refuses a repayment due before the loan, and forms from the other shop', async () => {
    signIn('owner');
    expect(
      (await loans.saveCashLoan(PRIOR, loan({ dueDate: '2090-03-01' }))).fieldErrors?.dueDate,
    ).toBe('Repayment cannot be due before the money went out.');
    expect((await loans.saveCashLoan(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await loans.saveLoanRepayment(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await loans.writeOffLoan(PRIOR, form({}, '2'))).error).toMatch(/South/);
    expect((await loans.saveLoanRepayment(PRIOR, form({ loanId: 'x' }))).fieldErrors).toBeDefined();
    expect((await loans.writeOffLoan(PRIOR, form({ id: '3' }))).fieldErrors).toBeDefined();
  });

  it.each([
    [() => new errors.ClosedPeriodError('2090-03-04'), /can reopen it under Periods/],
    [() => new errors.ConcurrentEditError(), /changed this loan/],
    [() => new errors.LedgerRefusalError('overpayment'), /./],
    [() => new errors.EntryInAnotherShopError(), /./],
  ])('explains a refusal (%#)', async (make, message) => {
    signIn('admin');
    vi.mocked(mutations.addLoanRepayment).mockRejectedValueOnce(make());
    expect((await loans.saveLoanRepayment(PRIOR, repayment())).error).toMatch(message);
  });

  it('lets an unexpected failure through on every step', async () => {
    signIn('admin');
    vi.mocked(mutations.addCashLoan).mockRejectedValueOnce(new Error('a'));
    vi.mocked(mutations.writeOffCashLoan).mockRejectedValueOnce(new Error('b'));
    await expect(loans.saveCashLoan(PRIOR, loan())).rejects.toThrow('a');
    await expect(loans.writeOffLoan(PRIOR, writeOff())).rejects.toThrow('b');
  });
});
