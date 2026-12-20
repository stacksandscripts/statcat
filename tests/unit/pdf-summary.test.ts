import { describe, expect, it } from 'vitest';
import {
  busiestWeekday,
  categoriesWithBefore,
  change,
  closedDays,
  pdfGrouping,
  fractionText,
  previousRange,
  productTypes,
  topProducts,
} from '@/lib/reporting/pdf-summary';
import type { DaySummaryPoint } from '@/lib/reporting/summary';
import type { ProductSalesRow } from '@/lib/reporting/queries';

function day(businessDate: string, counterCents: number, closed = false): DaySummaryPoint {
  return {
    businessDate,
    revenueCents: counterCents,
    counterCents,
    expensesCents: 0,
    netCents: counterCents,
    traded: counterCents > 0,
    hasCounterEntry: true,
    hasEntry: true,
    notes: null,
    ...(closed ? { traded: false } : {}),
  };
}

function product(name: string, cents: number, typeName = 'Tea'): ProductSalesRow {
  return {
    brandName: 'Invented',
    varietyName: name,
    typeName,
    unitKind: 'count',
    quantity: 1,
    amount: 1,
    amountCents: cents,
  };
}

describe('how the PDF groups a range', () => {
  it('runs by day up to a month, by week to six months, then by month', () => {
    expect(pdfGrouping('2026-11-01', '2026-11-30', 'day')).toBe('day');
    expect(pdfGrouping('2026-10-01', '2026-11-30', 'day')).toBe('week');
    expect(pdfGrouping('2025-12-01', '2026-11-30', 'day')).toBe('month');
    expect(pdfGrouping('2020-01-01', '2026-11-30', 'day')).toBe('quarter');
  });

  it('keeps a coarser choice than it needs', () => {
    expect(pdfGrouping('2026-11-01', '2026-11-30', 'week')).toBe('week');
    expect(pdfGrouping('2026-10-01', '2026-11-30', 'month')).toBe('month');
  });

  it('compares with the same number of days just before', () => {
    expect(previousRange('2026-09-01', '2026-11-30')).toEqual({
      from: '2026-06-02',
      to: '2026-08-31',
    });
  });
});

describe('the summary’s figures', () => {
  it('gives a change only when there is something to compare with', () => {
    expect(change(108_40, 100_00)).toBeCloseTo(0.084);
    expect(change(50, 0)).toBeNull();
    expect(change(50, null)).toBeNull();
    // A loss that shrank is a rise.
    expect(change(-50_00, -100_00)).toBeCloseTo(0.5);
    expect(fractionText(0.084)).toBe('8.4%');
    expect(fractionText(-0.1234)).toBe('12%');
  });

  it('finds the busiest weekday over days the counter took money, twice or more', () => {
    const days = [
      day('2026-11-02', 100_00), // Monday
      day('2026-11-09', 120_00), // Monday
      day('2026-11-07', 300_00), // Saturday
      day('2026-11-14', 280_00), // Saturday
      day('2026-11-15', 900_00), // a single Sunday is not a pattern
    ];
    expect(busiestWeekday(days)).toEqual({ name: 'Saturday', averageCents: 290_00, days: 2 });
  });

  it('notices the weekday a shop shuts on, once it is a habit', () => {
    const sundays = ['2026-11-01', '2026-11-08', '2026-11-15'].map((d) => day(d, 0, true));
    expect(closedDays([...sundays, day('2026-11-03', 0, true)], '2026-12-01')).toEqual({
      total: 4,
      weekday: 'Sunday',
      onWeekday: 3,
    });
    expect(closedDays(sundays.slice(0, 2), '2026-12-01').weekday).toBeNull();
  });

  it('keeps the top products and adds up the rest', () => {
    const rows = Array.from({ length: 20 }, (_, i) => product(`P${i}`, (i + 1) * 100));
    const { top, rest, totalCents } = topProducts(rows, 15);
    expect(top.map((line) => line.product.varietyName).slice(0, 2)).toEqual(['P19', 'P18']);
    expect(top).toHaveLength(15);
    expect(rest).toEqual({ count: 5, cents: (1 + 2 + 3 + 4 + 5) * 100 });
    expect(totalCents).toBe(21_000);
  });

  it('adds product sales up by type', () => {
    expect(
      productTypes([product('A', 100), product('B', 300, 'Coffee'), product('C', 50)]),
    ).toEqual([
      { typeName: 'Coffee', products: 1, cents: 300 },
      { typeName: 'Tea', products: 2, cents: 150 },
    ]);
  });

  it('sets each category beside what it was before, a new one at nothing', () => {
    const rows = categoriesWithBefore(
      [
        { categoryName: 'Rent', amountCents: 500, entryCount: 1 },
        { categoryName: 'Repairs', amountCents: 900, entryCount: 2 },
      ],
      [{ categoryName: 'Rent', amountCents: 500, entryCount: 1 }],
    );
    expect(rows.map((row) => [row.categoryName, row.beforeCents])).toEqual([
      ['Repairs', 0],
      ['Rent', 500],
    ]);
    expect(categoriesWithBefore(rows, null)[0]!.beforeCents).toBeNull();
  });
});
