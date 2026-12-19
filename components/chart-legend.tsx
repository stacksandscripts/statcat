'use client';

/**
 * A chart legend written out rather than generated.
 *
 * The library builds its legend from the order series happen to register in,
 * which puts the secondary series first whenever the primary one is drawn as an
 * area. Naming the entries here keeps the legend in the order a reader expects
 * and keeps its markup ours, so it inherits the page's type rather than the
 * library's inline styles.
 */

export interface LegendEntry {
  label: string;
  color: string;
  /** A filled swatch reads as an area or a bar; a bar reads as a line. */
  shape?: 'area' | 'line';
}

export function ChartLegend({ entries }: { entries: LegendEntry[] }) {
  return (
    <ul className="chart-legend">
      {entries.map((entry) => (
        <li key={entry.label}>
          <span
            className={entry.shape === 'line' ? 'chart-swatch is-line' : 'chart-swatch'}
            style={{ background: entry.color }}
            aria-hidden="true"
          />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}
