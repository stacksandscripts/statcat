import { describe, expect, it } from 'vitest';
import { lineField, readCounterLines } from '@/lib/revenue/line-amounts';

/**
 * Reading a day's line amounts from the counter form, as South enters them.
 */

const LINES = [
  { id: 7, name: 'Window' },
  { id: 9, name: 'Floor' },
];

const form = (values: Record<string, string>) => (field: string) => values[field] ?? null;

describe('readCounterLines', () => {
  it('reads every line and adds them up', () => {
    expect(readCounterLines(LINES, form({ 'line-7': '1,200.50', 'line-9': '$99.50' }))).toEqual({
      ok: true,
      amounts: [
        { lineId: 7, amountCents: 120_050 },
        { lineId: 9, amountCents: 9_950 },
      ],
      totalCents: 130_000,
    });
  });

  it('accepts zero, which is how a line with no sales is counted', () => {
    const read = readCounterLines(LINES, form({ 'line-7': '0', 'line-9': '0.00' }));
    expect(read).toMatchObject({ ok: true, totalCents: 0 });
  });

  it('refuses a blank line rather than assuming zero, and says which', () => {
    expect(readCounterLines(LINES, form({ 'line-7': '10' }))).toEqual({
      ok: false,
      fieldErrors: { 'line-9': 'Floor: Enter an amount.' },
    });
  });

  it('refuses a negative or malformed amount in place', () => {
    const read = readCounterLines(LINES, form({ 'line-7': '-5', 'line-9': '1.234' }));
    expect(read).toEqual({
      ok: false,
      fieldErrors: {
        'line-7': 'Window: An amount cannot be negative.',
        'line-9': 'Floor: Enter an amount with at most two decimal places.',
      },
    });
  });

  it('is nothing at all for a shop without lines', () => {
    expect(readCounterLines([], form({}))).toEqual({ ok: true, amounts: [], totalCents: 0 });
  });

  it('names each field by its line', () => {
    expect(lineField(42)).toBe('line-42');
  });
});
