import { describe, expect, it } from 'vitest';
import { discountCents, discountProblem, discountText, parseDiscount } from '@/lib/discount';
import { savedPrice } from '@/lib/products';

/**
 * Line discounts (migration 0027) as a form reads and shows them. The
 * database works a percent out the same way; these keep the form's figure
 * equal to the one that will be saved.
 */
describe('parseDiscount', () => {
  it('reads blank as none, an amount as cents, and a percent as typed', () => {
    expect(parseDiscount('')).toEqual({ ok: true, discount: null });
    expect(parseDiscount('  ')).toEqual({ ok: true, discount: null });
    expect(parseDiscount('0')).toEqual({ ok: true, discount: null });
    expect(parseDiscount('2.50')).toEqual({ ok: true, discount: { cents: 250 } });
    expect(parseDiscount('10%')).toEqual({ ok: true, discount: { percent: '10' } });
    expect(parseDiscount('12.5 %')).toEqual({ ok: true, discount: { percent: '12.5' } });
    expect(parseDiscount('100%')).toEqual({ ok: true, discount: { percent: '100' } });
  });

  it('refuses what it cannot read exactly, rather than guessing', () => {
    for (const typed of ['0%', '101%', '1.234%', 'ten%', '-2.00', 'abc', '%']) {
      expect(parseDiscount(typed).ok, typed).toBe(false);
    }
  });
});

describe('discountCents', () => {
  it('rounds a percent half up to the cent, as the database does', () => {
    // 10% of $10.05 is 100.5 cents.
    expect(discountCents(10_05, { percent: '10' })).toBe(1_01);
    // 12.5% of $0.04 is 0.5 cents.
    expect(discountCents(4, { percent: '12.5' })).toBe(1);
    expect(discountCents(4, { percent: '12.49' })).toBe(0);
    expect(discountCents(19_99, { percent: '100' })).toBe(19_99);
  });

  it('takes an amount as given, and nothing for none', () => {
    expect(discountCents(10_00, { cents: 2_50 })).toBe(2_50);
    expect(discountCents(10_00, null)).toBe(0);
  });
});

describe('discountProblem', () => {
  it('allows up to the whole line on a cash sale, and less than it on credit', () => {
    expect(discountProblem(10_00, { cents: 10_00 }, false)).toBeNull();
    expect(discountProblem(10_00, { cents: 10_01 }, false)).not.toBeNull();
    expect(discountProblem(10_00, { percent: '100' }, true)).not.toBeNull();
    expect(discountProblem(10_00, { cents: 9_99 }, true)).toBeNull();
  });
});

describe('discountText', () => {
  it('gives the discount back as it was typed', () => {
    expect(discountText('10.00', 1_01)).toBe('10%');
    expect(discountText('12.50', 1)).toBe('12.5%');
    expect(discountText(null, 2_50)).toBe('2.50');
    expect(discountText(null, 0)).toBe('');
  });
});

describe('savedPrice', () => {
  it('finds the price for a size, or per unit of weight', () => {
    const product = {
      prices: [
        { sizeId: 4, priceCents: 25_00, version: 1 },
        { sizeId: null, priceCents: 30, version: 2 },
        { sizeId: 5, priceCents: null, version: 3 },
      ],
    };
    expect(savedPrice(product, 4)).toBe(25_00);
    expect(savedPrice(product, null)).toBe(30);
    expect(savedPrice(product, 5)).toBeNull();
    expect(savedPrice(product, 6)).toBeNull();
    expect(savedPrice(undefined, 4)).toBeNull();
  });
});
