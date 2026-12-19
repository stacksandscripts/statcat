import { describe, expect, it } from 'vitest';
import { counterColumns } from '@/lib/reporting/counter-columns';

/**
 * The counter columns every revenue table shares: Counter for a shop without
 * lines, one per line in its place for a shop that counts in lines.
 */

describe('counterColumns', () => {
  it('is one Counter column for a shop without lines', () => {
    const [counter, ...rest] = counterColumns([]);
    expect(rest).toEqual([]);
    expect(counter!.header).toBe('Counter');
    expect(counter!.cents({ counterRevenueCents: 4_200 })).toBe(4_200);
  });

  it("is one column per line, in the shop's order, for a shop that counts in lines", () => {
    const columns = counterColumns([
      { id: 7, name: 'Window' },
      { id: 9, name: 'Floor' },
    ]);
    expect(columns.map((column) => [column.key, column.header])).toEqual([
      ['line-7', 'Window'],
      ['line-9', 'Floor'],
    ]);
    const row = { counterRevenueCents: 1_300, lineCents: { '7': 1_000, '9': 300 } };
    expect(columns.map((column) => column.cents(row))).toEqual([1_000, 300]);
  });

  it('reads a line with nothing recorded as zero', () => {
    const [windowLine] = counterColumns([{ id: 7, name: 'Window' }]);
    expect(windowLine!.cents({ counterRevenueCents: 0, lineCents: {} })).toBe(0);
    expect(windowLine!.cents({ counterRevenueCents: 0 })).toBe(0);
  });
});
