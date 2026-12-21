import { describe, expect, it } from 'vitest';
import { centsToDecimal } from '@/lib/money';
import { centsToDecimal as fromCsv } from '@/lib/reporting/csv';
import { discountText } from '@/lib/discount';

/**
 * One way to write cents as a plain decimal (lib/money.ts), for money fields
 * and spreadsheets alike. The forms each had their own, some through a float
 * and some that wrote "-1.-50" for a negative amount.
 */
describe('centsToDecimal', () => {
  it('writes whole units, a point and two places', () => {
    expect(centsToDecimal(0)).toBe('0.00');
    expect(centsToDecimal(5)).toBe('0.05');
    expect(centsToDecimal(123450)).toBe('1234.50');
    expect(centsToDecimal(100_000_000_000)).toBe('1000000000.00');
  });

  it('keeps the sign in front, once', () => {
    expect(centsToDecimal(-150)).toBe('-1.50');
    expect(centsToDecimal(-5)).toBe('-0.05');
  });

  it('refuses anything but whole cents rather than rounding it', () => {
    expect(() => centsToDecimal(12.5)).toThrow(TypeError);
    expect(() => centsToDecimal(Number.NaN)).toThrow(TypeError);
  });

  it('is the one the exports and the forms use', () => {
    expect(fromCsv).toBe(centsToDecimal);
    expect(discountText(null, 250)).toBe('2.50');
    expect(discountText(null, 0)).toBe('');
    expect(discountText('10.00', 0)).toBe('10%');
  });
});
