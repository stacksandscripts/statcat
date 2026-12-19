import { describe, expect, it } from 'vitest';
import { formatCents, parseMoneyToCents, sumCents } from '@/lib/money';

describe('parseMoneyToCents', () => {
  it('parses plain decimals', () => {
    expect(parseMoneyToCents('12.34')).toEqual({ ok: true, cents: 1234 });
    expect(parseMoneyToCents('0.05')).toEqual({ ok: true, cents: 5 });
    expect(parseMoneyToCents('7')).toEqual({ ok: true, cents: 700 });
  });

  it('pads a single decimal place', () => {
    expect(parseMoneyToCents('12.3')).toEqual({ ok: true, cents: 1230 });
  });

  it('strips currency symbols, separators and whitespace', () => {
    expect(parseMoneyToCents(' $1,234.56 ')).toEqual({ ok: true, cents: 123456 });
    expect(parseMoneyToCents('£10')).toEqual({ ok: true, cents: 1000 });
  });

  it('refuses a comma that is not a thousands separator, rather than dropping it', () => {
    // "12,50" written with a decimal comma used to be read as 1,250.00.
    for (const typed of ['12,50', '1,25', '12,5', '1,2,3', '1,2345', ',50', '12,', '1,234,5']) {
      expect(parseMoneyToCents(typed), typed).toEqual({ ok: false, reason: 'misplaced_separator' });
    }
  });

  it('refuses spaces inside a number unless they group thousands', () => {
    expect(parseMoneyToCents('12 50')).toEqual({ ok: false, reason: 'misplaced_separator' });
    expect(parseMoneyToCents('1 000')).toEqual({ ok: true, cents: 100000 });
    expect(parseMoneyToCents('$ 12')).toEqual({ ok: true, cents: 1200 });
  });

  it('accepts commas that group thousands', () => {
    expect(parseMoneyToCents('1,250')).toEqual({ ok: true, cents: 125000 });
    expect(parseMoneyToCents('12,345,678.90')).toEqual({ ok: true, cents: 1234567890 });
    expect(parseMoneyToCents('-1,000.5')).toEqual({ ok: true, cents: -100050 });
    expect(parseMoneyToCents('(1,234.56)')).toEqual({ ok: true, cents: -123456 });
  });

  it('refuses mixing commas and spaces as separators', () => {
    expect(parseMoneyToCents('1,000 000')).toEqual({ ok: false, reason: 'misplaced_separator' });
  });

  it('reads accounting parentheses as negative', () => {
    expect(parseMoneyToCents('(12.34)')).toEqual({ ok: true, cents: -1234 });
    expect(parseMoneyToCents('($1,000.00)')).toEqual({ ok: true, cents: -100000 });
  });

  it('rejects a doubled negative sign', () => {
    expect(parseMoneyToCents('(-12.34)')).toEqual({ ok: false, reason: 'not_a_number' });
  });

  it('rejects more than two decimal places rather than rounding', () => {
    expect(parseMoneyToCents('12.345')).toEqual({
      ok: false,
      reason: 'too_many_decimal_places',
    });
  });

  it('rejects empty and non-numeric input', () => {
    expect(parseMoneyToCents('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMoneyToCents('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMoneyToCents('$')).toEqual({ ok: false, reason: 'empty' });
    expect(parseMoneyToCents('n/a')).toEqual({ ok: false, reason: 'not_a_number' });
    expect(parseMoneyToCents('12.34.56')).toEqual({ ok: false, reason: 'not_a_number' });
  });

  it('accepts numeric cells', () => {
    expect(parseMoneyToCents(12.34)).toEqual({ ok: true, cents: 1234 });
    expect(parseMoneyToCents(0)).toEqual({ ok: true, cents: 0 });
    expect(parseMoneyToCents(-5.5)).toEqual({ ok: true, cents: -550 });
  });

  it('rejects non-finite numbers', () => {
    expect(parseMoneyToCents(Number.NaN)).toEqual({ ok: false, reason: 'not_a_number' });
    expect(parseMoneyToCents(Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      reason: 'not_a_number',
    });
  });

  it('does not silently round float noise into a total', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in binary floating point. A parser that
    // rounded would hide the fact that the source value was never exact.
    expect(parseMoneyToCents(0.1 + 0.2)).toEqual({
      ok: false,
      reason: 'too_many_decimal_places',
    });
  });

  it('refuses an amount past the most that can be recorded', () => {
    expect(parseMoneyToCents('1,000,000,000.00')).toEqual({ ok: true, cents: 100_000_000_000 });
    expect(parseMoneyToCents('1,000,000,000.01')).toEqual({ ok: false, reason: 'out_of_range' });
    expect(parseMoneyToCents('(1000000000.01)')).toEqual({ ok: false, reason: 'out_of_range' });
  });
});

describe('sumCents', () => {
  it('adds integer cents exactly', () => {
    // The float equivalent, 0.1 + 0.2 + 0.3, does not equal 0.6.
    expect(sumCents([10, 20, 30])).toBe(60);
  });

  it('handles an empty range', () => {
    expect(sumCents([])).toBe(0);
  });

  it('refuses non-integer input rather than coercing', () => {
    expect(() => sumCents([1.5])).toThrow(TypeError);
  });
});

describe('formatCents', () => {
  const USD = { currency: 'USD', locale: 'en-US' };

  it('formats positive and negative values', () => {
    expect(formatCents(123456, USD)).toBe('$1,234.56');
    expect(formatCents(0, USD)).toBe('$0.00');
    expect(formatCents(-1234, USD)).toBe('-$12.34');
  });

  it('writes the business’s currency, not dollars', () => {
    // Phase 1: the currency and locale come from the business settings. Every
    // amount used to be dollars, whatever the business traded in.
    expect(formatCents(123456, { currency: 'EUR', locale: 'en-IE' })).toBe('€1,234.56');
    expect(formatCents(-1234, { currency: 'GBP', locale: 'en-GB' })).toBe('-£12.34');
    expect(formatCents(123456, { currency: 'CAD', locale: 'en-CA' })).toBe('$1,234.56');
    expect(formatCents(123456, { currency: 'CAD', locale: 'en-US' })).toBe('CA$1,234.56');
    expect(formatCents(12345678, { currency: 'INR', locale: 'en-IN' })).toBe('₹1,23,456.78');
  });

  it('can write the currency’s code where its sign cannot be printed', () => {
    expect(formatCents(123456, { currency: 'INR', locale: 'en-IN' }, 'code')).toMatch(
      /^INR\s1,234\.56$/,
    );
  });

  it('refuses fractional cents', () => {
    expect(() => formatCents(12.5, USD)).toThrow(TypeError);
  });
});
