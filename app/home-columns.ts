import type { Column } from '@/components/data-table';
import type { CounterColumn } from '@/lib/reporting/counter-columns';

/** What a day contributes to the choice of columns. */
type DayFigures = {
  bulkRevenueCents: number;
  deferredRevenueCents: number;
  interestRevenueCents: number;
};

/**
 * The columns of the Days table: a column per line for a shop that counts in
 * lines, then each other kind of revenue the fortnight actually has.
 *
 * A kind of revenue none of the days has is left out rather than drawn as a
 * column of zeros, and returns the day one is recorded. Revenue still adds
 * every kind up, so nothing is hidden from the total. A shop with one counter
 * figure and nothing else shows Revenue alone.
 */
export function homeColumns(counter: CounterColumn[], days: readonly DayFigures[]): Column[] {
  const any = (figure: keyof DayFigures) => days.some((day) => day[figure] !== 0);
  const others =
    any('bulkRevenueCents') || any('deferredRevenueCents') || any('interestRevenueCents');
  // One counter figure and no other kind of revenue: Revenue is that figure,
  // so the same column twice would say nothing.
  const counted = counter.length === 1 && !others ? [] : counter;
  return [
    { key: 'day', header: 'Day', lead: true },
    ...counted.map((column) => ({ key: column.key, header: column.header, numeric: true })),
    ...(any('bulkRevenueCents') ? [{ key: 'weight', header: 'Product sales', numeric: true }] : []),
    ...(any('deferredRevenueCents') ? [{ key: 'credit', header: 'Credit', numeric: true }] : []),
    ...(any('interestRevenueCents')
      ? [{ key: 'interest', header: 'Loan interest', numeric: true }]
      : []),
    { key: 'revenue', header: 'Revenue', numeric: true },
    { key: 'expenses', header: 'Expenses', numeric: true },
    { key: 'net', header: 'Net', numeric: true },
  ];
}
