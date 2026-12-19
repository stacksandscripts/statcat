import { describe, expect, it } from 'vitest';
import {
  closePeriodInput,
  counterRevenueInput,
  expenseInput,
  packReceiptInput,
  voidInput,
  bulkSaleInput,
  productVariantInput,
  renameVariantInput,
} from '@/lib/revenue/schemas';

// A real v4 UUID: zod's uuid check enforces the RFC 9562 version and variant
// bits, which is what crypto.randomUUID() produces in the application.
const KEY = '3f1c9a2e-5b7d-4c8a-9e12-6a4b8c0d1e2f'; // gitleaks:allow (an idempotency key, not a secret)

describe('counterRevenueInput', () => {
  it('accepts a typed figure and converts it to cents', () => {
    const parsed = counterRevenueInput.parse({
      businessDate: '2026-03-01',
      amountCents: '1,234.56',
      notes: '  busy  ',
      idempotencyKey: KEY,
    });
    expect(parsed.amountCents).toBe(123456);
    expect(parsed.notes).toBe('busy');
  });

  it('treats an empty note as absent rather than as an empty string', () => {
    const parsed = counterRevenueInput.parse({
      businessDate: '2026-03-01',
      amountCents: '10',
      notes: '   ',
      idempotencyKey: KEY,
    });
    expect(parsed.notes).toBeNull();
  });

  it('refuses more than two decimal places instead of rounding', () => {
    const result = counterRevenueInput.safeParse({
      businessDate: '2026-03-01',
      amountCents: '10.005',
      idempotencyKey: KEY,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/two decimal places/);
  });

  it('refuses a decimal comma and says how to write the amount', () => {
    const result = counterRevenueInput.safeParse({
      businessDate: '2026-03-01',
      amountCents: '12,50',
      idempotencyKey: KEY,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'Use a point before the cents, like 12.50. A comma can only separate thousands, like 1,250.00.',
    );
  });

  it('refuses a negative figure', () => {
    const result = counterRevenueInput.safeParse({
      businessDate: '2026-03-01',
      amountCents: '-5',
      idempotencyKey: KEY,
    });
    expect(result.success).toBe(false);
  });

  it('refuses a date that does not exist', () => {
    // Date would roll 2026-02-30 forward to March; the schema will not.
    for (const businessDate of ['2026-02-30', '2026-13-01', '01-03-2026', 'yesterday']) {
      expect(
        counterRevenueInput.safeParse({ businessDate, amountCents: '1', idempotencyKey: KEY })
          .success,
      ).toBe(false);
    }
  });

  it('accepts a leap day in a leap year and refuses it otherwise', () => {
    const base = { amountCents: '1', idempotencyKey: KEY };
    expect(counterRevenueInput.safeParse({ ...base, businessDate: '2028-02-29' }).success).toBe(
      true,
    );
    expect(counterRevenueInput.safeParse({ ...base, businessDate: '2026-02-29' }).success).toBe(
      false,
    );
  });

  it('requires a submission key, since it is what makes a retry safe', () => {
    expect(
      counterRevenueInput.safeParse({
        businessDate: '2026-03-01',
        amountCents: '1',
        idempotencyKey: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});

describe('expenseInput', () => {
  it('requires an amount above zero', () => {
    const base = { businessDate: '2026-03-01', categoryId: '1', idempotencyKey: KEY };
    expect(expenseInput.safeParse({ ...base, amountCents: '0' }).success).toBe(false);
    expect(expenseInput.safeParse({ ...base, amountCents: '-1' }).success).toBe(false);
    expect(expenseInput.safeParse({ ...base, amountCents: '0.01' }).success).toBe(true);
  });

  it('requires a category', () => {
    expect(
      expenseInput.safeParse({
        businessDate: '2026-03-01',
        amountCents: '5',
        categoryId: '0',
        idempotencyKey: KEY,
      }).success,
    ).toBe(false);
  });

  it('reads who a salary paid, and nobody from a blank or missing field', () => {
    // The database decides whether a person is required (migration 0032);
    // here a blank select and a form without the field both mean nobody.
    const base = {
      businessDate: '2026-03-01',
      amountCents: '5',
      categoryId: '2',
      idempotencyKey: KEY,
    };
    expect(expenseInput.parse({ ...base, staffId: '7' }).staffId).toBe(7);
    expect(expenseInput.parse({ ...base, staffId: '' }).staffId).toBeNull();
    expect(expenseInput.parse({ ...base, staffId: null }).staffId).toBeNull();
    expect(expenseInput.parse(base).staffId).toBeNull();
    expect(expenseInput.safeParse({ ...base, staffId: 'abc' }).success).toBe(false);
  });

  it('reads who any other expense paid, the same way', () => {
    // Migration 0033: the database decides when a payee is required.
    const base = {
      businessDate: '2026-03-01',
      amountCents: '5',
      categoryId: '2',
      idempotencyKey: KEY,
    };
    expect(expenseInput.parse({ ...base, payeeId: '4' }).payeeId).toBe(4);
    expect(expenseInput.parse({ ...base, payeeId: '' }).payeeId).toBeNull();
    expect(expenseInput.parse(base).payeeId).toBeNull();
    expect(expenseInput.safeParse({ ...base, payeeId: '-1' }).success).toBe(false);
  });
});

describe('bulkSaleInput', () => {
  it('requires a whole positive quantity', () => {
    const base = {
      businessDate: '2026-03-01',
      productId: '7',
      // A size of the product's type. This test is about
      // quantity, so the size only has to be valid enough not to be the
      // reason it fails.
      sizeId: '3',
      unitPriceCents: '35',
      idempotencyKey: KEY,
    };
    expect(bulkSaleInput.safeParse({ ...base, quantity: '0' }).success).toBe(false);
    expect(bulkSaleInput.safeParse({ ...base, quantity: '1.5' }).success).toBe(false);
    expect(bulkSaleInput.safeParse({ ...base, quantity: '2' }).success).toBe(true);
  });

  it('refuses a quantity at a price that comes to more than one line holds', () => {
    const base = {
      businessDate: '2026-03-01',
      productId: '7',
      sizeId: '3',
      idempotencyKey: KEY,
    };
    const most = bulkSaleInput.safeParse({ ...base, quantity: '1000', unitPriceCents: '1000000' });
    expect(most.success).toBe(true);
    const over = bulkSaleInput.safeParse({ ...base, quantity: '1001', unitPriceCents: '1000000' });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]).toMatchObject({
      path: ['quantity'],
      message: 'That quantity at that price comes to more than can be recorded on one line.',
    });
    const typed = bulkSaleInput.safeParse({
      ...base,
      quantity: '1',
      unitPriceCents: '1000000000.01',
    });
    expect(typed.error?.issues[0]?.message).toBe(
      'That amount is too large. The most that can be entered is 1,000,000,000.00.',
    );
  });

  it('takes its brand and name from the product, so typed ones alone are refused', () => {
    // A sale used to carry a typed brand and strain. Since migration 0034 it
    // names a product, and the database copies the product's onto it.
    const result = bulkSaleInput.safeParse({
      businessDate: '2026-03-01',
      brandName: 'Highland Supply',
      varietyName: 'Morning Blend',
      sizeId: '3',
      quantity: '1',
      unitPriceCents: '35',
      idempotencyKey: KEY,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual(['productId']);
  });
});

describe('variants (migration 0009)', () => {
  const sale = {
    businessDate: '2026-03-01',
    productId: '7',
    sizeId: '3',
    quantity: '1',
    unitPriceCents: '35',
    idempotencyKey: KEY,
  };

  it('reads a sale of a variant, and none, blank or missing, as no variant', () => {
    expect(bulkSaleInput.parse({ ...sale, variantId: '12' }).variantId).toBe(12);
    expect(bulkSaleInput.parse({ ...sale, variantId: '' }).variantId).toBeNull();
    expect(bulkSaleInput.parse({ ...sale, variantId: null }).variantId).toBeNull();
    expect(bulkSaleInput.parse(sale).variantId ?? null).toBeNull();
  });

  it('refuses a variant that is not a positive whole number', () => {
    for (const variantId of ['0', '-1', '2.5', 'red']) {
      const result = bulkSaleInput.safeParse({ ...sale, variantId });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('Choose which one.');
    }
  });

  it('needs a label of 1 to 60 characters, trimmed', () => {
    expect(productVariantInput.parse({ productId: '3', label: '  M / Red ' }).label).toBe(
      'M / Red',
    );
    expect(productVariantInput.safeParse({ productId: '3', label: '   ' }).success).toBe(false);
    expect(productVariantInput.safeParse({ productId: '3', label: 'x'.repeat(61) }).success).toBe(
      false,
    );
    expect(renameVariantInput.safeParse({ id: '1', version: '1', label: 'L' }).success).toBe(true);
  });
});

describe('voidInput', () => {
  it('insists on a reason, so the history explains itself', () => {
    expect(voidInput.safeParse({ id: '1', version: '1', reason: '' }).success).toBe(false);
    expect(voidInput.safeParse({ id: '1', version: '1', reason: 'no' }).success).toBe(false);
    expect(voidInput.safeParse({ id: '1', version: '1', reason: 'Wrong day' }).success).toBe(true);
  });

  it('requires the version the entry was read at', () => {
    expect(voidInput.safeParse({ id: '1', reason: 'Wrong day' }).success).toBe(false);
  });
});

describe('closePeriodInput', () => {
  it('accepts a single day and a range', () => {
    expect(
      closePeriodInput.safeParse({ periodStart: '2026-03-01', periodEnd: '2026-03-01' }).success,
    ).toBe(true);
    expect(
      closePeriodInput.safeParse({ periodStart: '2026-03-01', periodEnd: '2026-03-31' }).success,
    ).toBe(true);
  });

  it('refuses a range that ends before it starts', () => {
    const result = closePeriodInput.safeParse({
      periodStart: '2026-03-31',
      periodEnd: '2026-03-01',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['periodEnd']);
  });
});

describe('packReceiptInput', () => {
  const base = {
    businessDate: '2026-03-01',
    productId: '4',
    sizeId: '9',
    expectedQuantity: '32',
    actualQuantity: '31',
    idempotencyKey: KEY,
  };

  it('accepts a receipt that fell short', () => {
    const parsed = packReceiptInput.parse(base);
    expect(parsed).toMatchObject({ expectedQuantity: 32, actualQuantity: 31 });
  });

  it('accepts zero received, which is a real outcome', () => {
    expect(packReceiptInput.safeParse({ ...base, actualQuantity: '0' }).success).toBe(true);
  });

  it('refuses a negative or fractional quantity', () => {
    expect(packReceiptInput.safeParse({ ...base, actualQuantity: '-1' }).success).toBe(false);
    expect(packReceiptInput.safeParse({ ...base, expectedQuantity: '1.5' }).success).toBe(false);
  });

  it('requires an expected quantity above zero', () => {
    const result = packReceiptInput.safeParse({ ...base, expectedQuantity: '0' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/above zero/);
  });

  it('names a product and one of its sizes, not a brand and a weight', () => {
    expect(packReceiptInput.parse(base)).toMatchObject({ productId: 4, sizeId: 9 });
    expect(packReceiptInput.safeParse({ ...base, productId: '' }).success).toBe(false);
    expect(packReceiptInput.safeParse({ ...base, sizeId: '0' }).success).toBe(false);
  });
});
