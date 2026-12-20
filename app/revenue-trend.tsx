'use client';

import { useBusinessFormat } from '@/components/business-format';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartLegend } from '@/components/chart-legend';
import { formatCents } from '@/lib/money';
import { moneyAxis } from '@/lib/reporting/axis';
import { formatDay } from '@/lib/reporting/days';

/**
 * Revenue and spend across the recent window.
 *
 * Both series are money, so they share one axis. That is the whole reason this
 * chart is allowed to carry two series at all: a second y-scale would let the
 * two be drawn to whatever relative height flattered the day, which is the
 * surest way to make a chart lie.
 *
 * Each day is a pair of bars, revenue beside spend. A day is a separate
 * count, not a point on a curve: drawn as a line, a day the shop was shut
 * pulled the line down to nothing and back, and one rent payment drew a
 * mountain across the days either side of it. A day with nothing recorded has
 * no bars at all, so a gap reads as a gap.
 */

export interface TrendPoint {
  /** ISO date, used for the tooltip heading. */
  date: string;
  /** Short axis label. The full date is in the tooltip. */
  label: string;
  /** Whether anything was recorded that day. */
  recorded: boolean;
  revenue: number;
  expenses: number;
}

function TooltipContent({
  active,
  payload,
}: {
  active?: boolean | undefined;
  payload?: readonly { payload?: TrendPoint }[] | undefined;
}) {
  const money = useBusinessFormat();
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const net = point.revenue - point.expenses;

  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{formatDay(point.date)}</p>
      <p className="chart-tooltip-row">
        <span
          className="chart-swatch"
          style={{ background: 'var(--series-1)' }}
          aria-hidden="true"
        />
        Revenue<span className="numeric">{formatCents(point.revenue, money)}</span>
      </p>
      <p className="chart-tooltip-row">
        <span
          className="chart-swatch"
          style={{ background: 'var(--series-2)' }}
          aria-hidden="true"
        />
        Expenses<span className="numeric">{formatCents(point.expenses, money)}</span>
      </p>
      <p className="chart-tooltip-row chart-tooltip-total">
        Net<span className="numeric">{formatCents(net, money)}</span>
      </p>
    </div>
  );
}

export function RevenueTrend({ data }: { data: TrendPoint[] }) {
  const peak = data.reduce((max, point) => Math.max(max, point.revenue, point.expenses), 0);
  const money = useBusinessFormat();
  const { top, ticks, format } = moneyAxis(peak, money);

  return (
    <div
      className="chart"
      role="img"
      aria-label="Revenue and expenses for each recent day. The same figures are in the table below."
    >
      <ChartLegend
        entries={[
          { label: 'Revenue', color: 'var(--series-1)' },
          { label: 'Expenses', color: 'var(--series-2)' },
        ]}
      />
      <ResponsiveContainer width="100%" height={260}>
        <ComposedChart
          data={data}
          margin={{ top: 8, right: 12, bottom: 0, left: 4 }}
          barGap={2}
          barCategoryGap="28%"
        >
          {/* Horizontal only: vertical rules add ink without aiding comparison. */}
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: 'var(--chart-muted)', fontSize: 11 }}
            axisLine={{ stroke: 'var(--chart-axis)' }}
            tickLine={false}
            interval="preserveStartEnd"
            minTickGap={20}
          />
          <YAxis
            domain={[0, top]}
            ticks={ticks}
            tickFormatter={format}
            tick={{ fill: 'var(--chart-muted)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={56}
          />
          <Tooltip
            content={<TooltipContent />}
            cursor={{ fill: 'var(--chart-cursor)' }}
            wrapperStyle={{ outline: 'none' }}
          />
          {/* Animation is off throughout. This is a console someone checks on
              the way past, and a chart that draws itself in over a second and a
              half is a chart that is wrong for the first second and a half. */}
          <Bar
            dataKey={(point: TrendPoint) => (point.recorded ? point.revenue : null)}
            name="Revenue"
            fill="var(--series-1)"
            radius={[3, 3, 0, 0]}
            maxBarSize={18}
            isAnimationActive={false}
          />
          <Bar
            dataKey={(point: TrendPoint) => (point.recorded ? point.expenses : null)}
            name="Expenses"
            fill="var(--series-2)"
            radius={[3, 3, 0, 0]}
            maxBarSize={18}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
