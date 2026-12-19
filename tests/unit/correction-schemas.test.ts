import { describe, expect, it } from 'vitest';
import {
  correctDeferredPaymentInput,
  correctDeferredSaleInput,
  correctExpenseInput,
  correctPackReceiptInput,
  correctBulkSaleInput,
} from '@/lib/revenue/schemas';

/**
 * Corrections all carry the version the form was rendered at — that is what
 * makes a concurrent edit a refusal rather than a silent overwrite — and none
 * of them accept a new business date.
 */

describe('every correction requires id and version', () => {
  const cases: [string, { safeParse: (v: unknown) => { success: boolean } }, object][] = [
    ['expense', correctExpenseInput, { amountCents: '10', categoryId: '1' }],
    [
      'product sale',
      correctBulkSaleInput,
      { productId: '4', sizeId: '2', quantity: '1', unitPriceCents: '10' },
    ],
    [
      'pack receipt',
      correctPackReceiptInput,
      {
        productId: '4',
        sizeId: '2',
        expectedQuantity: '2',
        actualQuantity: '1',
      },
    ],
    ['payment', correctDeferredPaymentInput, { amountCents: '10' }],
  ];

  for (const [name, schema, fields] of cases) {
    it(`refuses a ${name} correction with no version`, () => {
      expect(schema.safeParse({ id: '1', ...fields }).success).toBe(false);
    });
    it(`accepts a ${name} correction carrying one`, () => {
      expect(schema.safeParse({ id: '1', version: '3', ...fields }).success).toBe(true);
    });
  }
});

describe('correctExpenseInput', () => {
  const base = { id: '1', version: '1', categoryId: '2' };
  it('refuses an amount of zero', () => {
    expect(correctExpenseInput.safeParse({ ...base, amountCents: '0' }).success).toBe(false);
  });
  it('requires a category', () => {
    expect(
      correctExpenseInput.safeParse({ ...base, categoryId: '0', amountCents: '5' }).success,
    ).toBe(false);
  });
});

describe('correctDeferredSaleInput', () => {
  const base = {
    id: '1',
    version: '1',
    businessDate: '2026-09-17',
    buyerId: 7,
    productId: '4',
    sizeId: '2',
    quantity: '3',
    unitPriceCents: '3000',
    dueDate: '',
  };

  it('treats an untouched due date as no date agreed', () => {
    expect(correctDeferredSaleInput.parse(base).dueDate).toBeNull();
  });

  it('refuses a due date before the goods went out', () => {
    // businessDate is carried for this check only; it is never written back.
    const result = correctDeferredSaleInput.safeParse({ ...base, dueDate: '2026-09-16' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['dueDate']);
  });

  it('refuses a price of zero, which no payment could ever close', () => {
    expect(correctDeferredSaleInput.safeParse({ ...base, unitPriceCents: '0' }).success).toBe(
      false,
    );
  });
});

describe('correctPackReceiptInput', () => {
  const base = {
    id: '1',
    version: '1',
    productId: '4',
    sizeId: '2',
    expectedQuantity: '10',
  };
  it('accepts zero received, which is a real outcome', () => {
    expect(correctPackReceiptInput.safeParse({ ...base, actualQuantity: '0' }).success).toBe(true);
  });
  it('refuses a negative shortfall', () => {
    expect(correctPackReceiptInput.safeParse({ ...base, actualQuantity: '-1' }).success).toBe(
      false,
    );
  });
});
