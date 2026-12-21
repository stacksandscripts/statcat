'use client';

import { formatCents } from '@/lib/money';
import { useBusinessFormat } from './business-format';

export interface ChartTooltipRow {
  readonly label: string;
  readonly cents: number;
  /** The series colour beside the label, as a CSS colour; none for a single series. */
  readonly swatch?: string | undefined;
}

/**
 * What a money chart shows over a point: its title, a row for each series
 * with its amount in the business's currency, and a total under them where
 * the rows add up to something. The three money charts each drew this for
 * themselves; a chart now only says what its rows are.
 */
export function ChartTooltip({
  title,
  rows,
  total,
}: {
  title: string | undefined;
  rows: readonly ChartTooltipRow[];
  total?: { readonly label: string; readonly cents: number } | undefined;
}) {
  const money = useBusinessFormat();
  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{title}</p>
      {rows.map((row) => (
        <p key={row.label} className="chart-tooltip-row">
          {row.swatch ? (
            <span className="chart-swatch" style={{ background: row.swatch }} aria-hidden="true" />
          ) : null}
          {row.label}
          <span className="numeric">{formatCents(row.cents, money)}</span>
        </p>
      ))}
      {total ? (
        <p className="chart-tooltip-row chart-tooltip-total">
          {total.label}
          <span className="numeric">{formatCents(total.cents, money)}</span>
        </p>
      ) : null}
    </div>
  );
}
