'use client';

import { useEffect, useRef } from 'react';
import { useBusinessFormat } from '@/components/business-format';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChartLegend } from '@/components/chart-legend';
import { formatCents } from '@/lib/money';
import { moneyAxis } from '@/lib/reporting/axis';

/**
 * Revenue by period, split into its two streams.
 *
 * Stacked rather than grouped because counter revenue and product sales are
 * parts of one total, not competing series. There is deliberately no second
 * y-axis: expenses live in the table below rather than being overlaid on a
 * different scale, which is the surest way to make a chart lie.
 *
 * Colors come from CSS custom properties so light and dark are each chosen
 * against their own surface rather than one being an automatic flip of the
 * other.
 */

export interface ChartPoint {
  /** Short, for the axis. */
  label: string;
  /** The period's full name, for the tooltip. */
  title: string;
  counter: number;
  weight: number;
  credit: number;
  /** Interest received on cash loans. Drawn only when a period has any. */
  interest: number;
  isPartial: boolean;
}

function TooltipContent({
  active,
  payload,
  label,
}: {
  active?: boolean | undefined;
  payload?:
    readonly { name?: string; value?: number; color?: string; payload?: ChartPoint }[] | undefined;
  label?: string | undefined;
}) {
  const money = useBusinessFormat();
  if (!active || !payload?.length) return null;
  const total = payload.reduce((sum, entry) => sum + (entry.value ?? 0), 0);

  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{payload[0]?.payload?.title ?? label}</p>
      {payload.map((entry) => (
        <p key={entry.name} className="chart-tooltip-row">
          <span className="chart-swatch" style={{ background: entry.color }} aria-hidden="true" />
          {entry.name}
          <span className="numeric">{formatCents(entry.value ?? 0, money)}</span>
        </p>
      ))}
      <p className="chart-tooltip-row chart-tooltip-total">
        Total<span className="numeric">{formatCents(total, money)}</span>
      </p>
    </div>
  );
}

export function RevenueChart({ data }: { data: ChartPoint[] }) {
  const peak = data.reduce(
    (max, point) => Math.max(max, point.counter + point.weight + point.credit + point.interest),
    0,
  );
  // Most shops never lend, and a fourth series of zeros would only add a
  // legend entry that never appears in the bars.
  const hasInterest = data.some((point) => point.interest > 0);
  const money = useBusinessFormat();
  const { top, ticks, format } = moneyAxis(peak, money);
  // A range too long to fit opens on its newest periods, the ones a reader
  // came for; the earlier ones are a scroll back to the left.
  const scroller = useRef<HTMLDivElement>(null);
  const last = data.at(-1)?.label;
  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [data.length, last]);

  return (
    <div className="chart">
      <ChartLegend
        entries={[
          { label: 'Counter revenue', color: 'var(--series-1)' },
          { label: 'Product sales', color: 'var(--series-2)' },
          { label: 'Credit received', color: 'var(--series-3)' },
          ...(hasInterest ? [{ label: 'Other income', color: 'var(--series-4)' }] : []),
        ]}
      />
      {data.length > 8 ? (
        <p className="chart-scroll-hint muted small">
          The newest periods are on the right; scroll back for earlier ones.
        </p>
      ) : null}
      <div
        ref={scroller}
        className="chart-scroll"
        role="region"
        aria-label="Scrollable revenue chart"
        tabIndex={data.length > 8 ? 0 : undefined}
      >
        <div
          className="chart-plot"
          style={{ minWidth: data.length > 8 ? data.length * 36 + 80 : undefined }}
          role="img"
          aria-label={`Revenue by period, split into counter revenue, product sales${hasInterest ? ', credit payments received and other income' : ' and credit payments received'}. The same figures are in the table below.`}
        >
          <ResponsiveContainer width="100%" height={280}>
            <BarChart
              data={data}
              margin={{ top: 8, right: 8, bottom: 0, left: 8 }}
              barCategoryGap="20%"
              maxBarSize={56}
            >
              {/* Horizontal only: vertical rules add ink without aiding comparison. */}
              <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: 'var(--chart-muted)', fontSize: 12 }}
                axisLine={{ stroke: 'var(--chart-axis)' }}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={16}
              />
              <YAxis
                domain={[0, top]}
                ticks={ticks}
                tickFormatter={format}
                tick={{ fill: 'var(--chart-muted)', fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                width={64}
              />
              <Tooltip
                content={<TooltipContent />}
                cursor={{ fill: 'var(--chart-cursor)' }}
                wrapperStyle={{ outline: 'none' }}
              />
              {/* A 2px surface stroke separates the stacked segments. */}
              <Bar
                dataKey="counter"
                name="Counter revenue"
                stackId="revenue"
                fill="var(--series-1)"
                stroke="var(--chart-surface)"
                strokeWidth={2}
                isAnimationActive={false}
              />
              <Bar
                dataKey="weight"
                name="Product sales"
                stackId="revenue"
                fill="var(--series-2)"
                stroke="var(--chart-surface)"
                strokeWidth={2}
                isAnimationActive={false}
              />
              <Bar
                dataKey="credit"
                name="Credit received"
                stackId="revenue"
                fill="var(--series-3)"
                stroke="var(--chart-surface)"
                strokeWidth={2}
                radius={hasInterest ? 0 : [4, 4, 0, 0]}
                isAnimationActive={false}
              />
              {hasInterest ? (
                <Bar
                  dataKey="interest"
                  name="Other income"
                  stackId="revenue"
                  fill="var(--series-4)"
                  stroke="var(--chart-surface)"
                  strokeWidth={2}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
              ) : null}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
