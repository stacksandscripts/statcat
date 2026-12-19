import { describe, expect, it } from 'vitest';
import { refundFor } from '@/lib/revenue/refund';

/**
 * The refund a return form shows must be the one the database records
 * (enforce_sale_return): each return's share of the line, rounded half up on
 * the running total, so every return of the whole line adds up to it exactly.
 */
describe('refundFor', () => {
  const none = { quantity: 0, refundCents: 0, refundTaxCents: 0 };

  it('rounds the running share half up', () => {
    const line = { quantity: 3, totalCents: 29_99, taxCents: 3_00 };
    expect(refundFor(line, none, 1)).toEqual({ cents: 10_00, taxCents: 1_00 });
    expect(refundFor(line, { quantity: 1, refundCents: 10_00, refundTaxCents: 1_00 }, 1)).toEqual({
      cents: 9_99,
      taxCents: 1_00,
    });
    expect(refundFor(line, { quantity: 2, refundCents: 19_99, refundTaxCents: 2_00 }, 1)).toEqual({
      cents: 10_00,
      taxCents: 1_00,
    });
  });

  it('rounds an exact half up', () => {
    expect(refundFor({ quantity: 2, totalCents: 5, taxCents: 1 }, none, 1)).toEqual({
      cents: 3,
      taxCents: 1,
    });
  });

  it('gives the whole line back when everything comes back', () => {
    const line = { quantity: 7, totalCents: 1_000_003, taxCents: 70_001 };
    expect(refundFor(line, none, 7)).toEqual({ cents: 1_000_003, taxCents: 70_001 });
  });
});
