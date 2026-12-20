'use client';

import { useBusinessFormat } from '@/components/business-format';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatCents } from '@/lib/money';
import { moneyAxis } from '@/lib/reporting/axis';

/**
 * Spend per period.
 *
 * One series, so it is a magnitude comparison rather than an identity one: a
 * single hue, with the category split left to the table beneath. Colouring ten
 * categories here would need ten hues that nobody could tell apart, and would
 * bury the thing the chart is for, which is whether spend is rising.
 */

export interface TrendPoint {
  /** Short, for the axis. */
  label: string;
  /** The period's full name, for the tooltip. */
  title: string;
  total: number;
}

function TooltipContent({
  active,
  payload,
  label,
}: {
  active?: boolean | undefined;
  payload?: readonly { value?: number; payload?: TrendPoint }[] | undefined;
  label?: string | undefined;
}) {
  const money = useBusinessFormat();
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{payload[0]?.payload?.title ?? label}</p>
      <p className="chart-tooltip-row">
        Spend<span className="numeric">{formatCents(payload[0]?.value ?? 0, money)}</span>
      </p>
    </div>
  );
}

export function ExpenseTrend({ data }: { data: TrendPoint[] }) {
  const peak = data.reduce((max, point) => Math.max(max, point.total), 0);
  const money = useBusinessFormat();
  const { top, ticks, format } = moneyAxis(peak, money);

  if (data.every((point) => point.total === 0)) {
    return (
      <div className="chart-empty">
        <p>No expenses to chart in this range.</p>
      </div>
    );
  }

  return (
    <div
      className="chart"
      role="img"
      aria-label="Expenses per period. The same figures are in the tables below."
    >
      <ResponsiveContainer width="100%" height={200}>
        <BarChart
          data={data}
          margin={{ top: 4, right: 8, bottom: 0, left: 4 }}
          barCategoryGap="24%"
          maxBarSize={56}
        >
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: 'var(--chart-muted)', fontSize: 11 }}
            axisLine={{ stroke: 'var(--chart-axis)' }}
            tickLine={false}
            interval="preserveStartEnd"
            minTickGap={16}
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
          <Bar
            dataKey="total"
            fill="var(--series-1)"
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
