import type { RevenueLine } from '@/lib/revenue/line-amounts';

/**
 * The counter columns of a revenue table, shared by the reports page, the PDF,
 * the CSV and the home page so they cannot disagree.
 *
 * A shop without lines has one, Counter. A shop that counts in lines, say
 * Window and Floor, has one per line in its place: their sum is
 * the counter figure, which the Revenue column already includes, so a Counter
 * column beside them would only say the same thing again.
 */

/** Anything that carries a counter figure and, maybe, its split by line. */
export interface CounterFigures {
  counterRevenueCents: number;
  lineCents?: Record<string, number>;
}

export interface CounterColumn {
  readonly key: string;
  readonly header: string;
  cents(row: CounterFigures): number;
}

export function counterColumns(all: readonly RevenueLine[]): CounterColumn[] {
  // A line held for others, such as tips (migration 0053), is not revenue,
  // so it has no column among the revenue's.
  const lines = all.filter((line) => !line.held);
  if (lines.length === 0) {
    return [{ key: 'counter', header: 'Counter', cents: (row) => row.counterRevenueCents }];
  }
  return lines.map((line) => ({
    key: `line-${line.id}`,
    header: line.name,
    cents: (row) => Number(row.lineCents?.[String(line.id)] ?? 0),
  }));
}
