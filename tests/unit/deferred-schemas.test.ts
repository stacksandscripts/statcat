import { describe, expect, it } from 'vitest';
import {
  cashLoanInput,
  deferredPaymentInput,
  deferredSaleInput,
  loanRepaymentInput,
} from '@/lib/revenue/schemas';
import { categoryOptionsFor } from '@/lib/categories';

const KEY = '3f1c9a2e-5b7d-4c8a-9e12-6a4b8c0d1e2f'; // gitleaks:allow (an idempotency key, not a secret)

const sale = {
  businessDate: '2026-09-17',
  buyerId: 7,
  productId: '7',
  sizeId: '3',
  quantity: '3',
  unitPriceCents: '3000',
  dueDate: '',
  notes: '',
  idempotencyKey: KEY,
};

describe('deferredSaleInput', () => {
  it('accepts a credit sale with no agreed due date', () => {
    // An untouched date input submits an empty string, which means "no date
    // agreed" rather than a mistake.
    const parsed = deferredSaleInput.parse(sale);
    expect(parsed.dueDate).toBeNull();
    expect(parsed.unitPriceCents).toBe(300000);
    expect(parsed.quantity).toBe(3);
  });

  it('keeps a due date that was given', () => {
    expect(deferredSaleInput.parse({ ...sale, dueDate: '2026-09-30' }).dueDate).toBe('2026-09-30');
  });

  it('refuses a due date before the goods went out', () => {
    const result = deferredSaleInput.safeParse({ ...sale, dueDate: '2026-09-16' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['dueDate']);
  });

  it('allows payment due the same day', () => {
    expect(deferredSaleInput.safeParse({ ...sale, dueDate: '2026-09-17' }).success).toBe(true);
  });

  it('refuses a price of zero', () => {
    // A debt of nothing is not a debt, and no payment could ever close it.
    expect(deferredSaleInput.safeParse({ ...sale, unitPriceCents: '0' }).success).toBe(false);
  });

  it('requires a buyer, since the point is knowing who owes', () => {
    // A debt has to be against somebody on the list. Nothing is no longer a
    // name that could be typed — it is the absence of a choice.
    expect(deferredSaleInput.safeParse({ ...sale, buyerId: '' }).success).toBe(false);
    expect(deferredSaleInput.safeParse({ ...sale, buyerId: 0 }).success).toBe(false);
    expect(deferredSaleInput.safeParse({ ...sale, buyerId: -1 }).success).toBe(false);
  });

  it('refuses a fractional or zero quantity', () => {
    expect(deferredSaleInput.safeParse({ ...sale, quantity: '1.5' }).success).toBe(false);
    expect(deferredSaleInput.safeParse({ ...sale, quantity: '0' }).success).toBe(false);
  });
});

describe('deferredPaymentInput', () => {
  const payment = {
    saleId: '7',
    businessDate: '2026-09-30',
    amountCents: '2,000.50',
    notes: '',
    idempotencyKey: KEY,
  };

  it('reads an amount a person typed', () => {
    expect(deferredPaymentInput.parse(payment).amountCents).toBe(200050);
  });

  it('refuses a payment of nothing', () => {
    expect(deferredPaymentInput.safeParse({ ...payment, amountCents: '0' }).success).toBe(false);
  });

  it('refuses a negative payment, which would be a refund', () => {
    expect(deferredPaymentInput.safeParse({ ...payment, amountCents: '-5' }).success).toBe(false);
  });

  it('requires the sale it settles', () => {
    expect(deferredPaymentInput.safeParse({ ...payment, saleId: '0' }).success).toBe(false);
  });
});

describe('categoryOptionsFor', () => {
  const active = [
    { id: 1, name: 'Premises' },
    { id: 2, name: 'Supplies' },
  ];

  it('leaves the list alone when the expense category is still active', () => {
    expect(categoryOptionsFor(active, 1, 'Premises')).toEqual(active);
  });

  it('keeps a retired category so a correction cannot silently re-file it', () => {
    const options = categoryOptionsFor(active, 9, 'Old Power');
    expect(options).toHaveLength(3);
    expect(options.at(-1)).toEqual({ id: 9, name: 'Old Power (retired)' });
  });
});

describe('cashLoanInput', () => {
  const loan = {
    businessDate: '2026-11-06',
    buyerId: '4',
    principalCents: '500.00',
    interestCents: '',
    dueDate: '',
    notes: '',
    idempotencyKey: KEY,
  };

  it('takes a blank interest as none agreed', () => {
    const parsed = cashLoanInput.parse(loan);
    expect(parsed.principalCents).toBe(50000);
    expect(parsed.interestCents).toBe(0);
    expect(parsed.dueDate).toBeNull();
  });

  it('keeps interest that was agreed', () => {
    expect(cashLoanInput.parse({ ...loan, interestCents: '$50' }).interestCents).toBe(5000);
  });

  it('refuses interest it cannot read, rather than taking it as none', () => {
    const result = cashLoanInput.safeParse({ ...loan, interestCents: 'ten' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['interestCents']);
  });

  it('refuses a loan of nothing', () => {
    expect(cashLoanInput.safeParse({ ...loan, principalCents: '0' }).success).toBe(false);
  });

  it('refuses a repayment date before the money went out', () => {
    const result = cashLoanInput.safeParse({ ...loan, dueDate: '2026-11-05' });
    expect(result.error?.issues[0]?.path).toEqual(['dueDate']);
  });
});

describe('loanRepaymentInput', () => {
  it('refuses a repayment of nothing', () => {
    const repayment = {
      loanId: '3',
      businessDate: '2026-11-06',
      amountCents: '0',
      notes: '',
      idempotencyKey: KEY,
    };
    expect(loanRepaymentInput.safeParse(repayment).success).toBe(false);
    expect(loanRepaymentInput.parse({ ...repayment, amountCents: '25' }).amountCents).toBe(2500);
  });
});
