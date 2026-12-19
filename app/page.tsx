import Link from 'next/link';
import { getBusinessSettings } from '@/lib/settings/business';
import { shortNameOf } from '@/lib/branding';
import { requireCapability } from '@/lib/auth/current';
import { getRecentDays, type DaySummary } from '@/lib/revenue/queries';
import { businessToday } from '@/lib/reporting/today';
import { compare } from '@/lib/reporting/compare';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable } from '@/components/data-table';
import { DayPicker } from '@/components/day-picker';
import { RevenueTrend, type TrendPoint } from './revenue-trend';
import { homeColumns } from './home-columns';
import { currentShop } from '@/lib/shops/current';
import { counterColumns, type CounterColumn } from '@/lib/reporting/counter-columns';
import { listRevenueLines } from '@/lib/revenue/lines';
import {
  formatDayMonth,
  formatLongDate,
  formatShortDay,
  formatSpan,
  weekdayName,
} from '@/lib/reporting/days';

export const dynamic = 'force-dynamic';

/** Days in the window on show. The same length again is fetched behind it to
    compare against, which is what makes the trend chips meaningful. */
const WINDOW = 14;

function totalsOf(days: DaySummary[], counter: CounterColumn[]) {
  const totals = days.reduce(
    (sum, day) => ({
      weight: sum.weight + day.bulkRevenueCents,
      revenue: sum.revenue + day.totalRevenueCents,
      credit: sum.credit + day.deferredRevenueCents,
      interest: sum.interest + day.interestRevenueCents,
      expenses: sum.expenses + day.expensesCents,
      net: sum.net + day.netCents,
    }),
    { weight: 0, revenue: 0, credit: 0, interest: 0, expenses: 0, net: 0 },
  );
  const counterTotals = Object.fromEntries(
    counter.map((column) => [column.key, days.reduce((sum, day) => sum + column.cents(day), 0)]),
  );
  return { ...totals, counter: counterTotals };
}

/** A figure that is nothing, set quietly so the eye lands on what happened. */
function quiet(cents: number, text: string) {
  return cents === 0 ? <span className="is-zero">{text}</span> : text;
}

/**
 * Named as in the menu, so the tab is not just the business's name. The root
 * layout's title template reaches only pages below it, so this one is whole.
 */
export async function generateMetadata(): Promise<{ title: { absolute: string } }> {
  return { title: { absolute: `Days — ${shortNameOf(await getBusinessSettings())}` } };
}

export default async function HomePage() {
  const business = await getBusinessSettings();
  /** What the chip beside a figure is measured against: the fortnight before, as the
      page's opening line says. Short, so it stays on one line on a phone. */
  const before = (cents: number) => `${formatCents(cents, business)} before`;
  const user = await requireCapability('revenue:read', '/');
  const shopId = (await currentShop()).id;

  // One query covering both windows. Rows come back newest first.
  const today = await businessToday();
  const all = await getRecentDays(shopId, WINDOW * 2, today);
  // Trading lines, and any retired since that counted a day in the windows.
  const lines = await listRevenueLines(shopId, {
    from: all.at(-1)?.businessDate ?? today,
    to: today,
  });
  const counter = counterColumns(lines);
  const days = all.slice(0, WINDOW);
  const previous = all.slice(WINDOW);

  const totals = totalsOf(days, counter);
  const previousTotals = totalsOf(previous, counter);

  // Traded, not merely recorded: the same rule as the reports page and PDF.
  const trading = days.filter((day) => day.traded).length;
  const largestDay = Math.max(0, ...days.map((day) => day.totalRevenueCents));
  const previousTrading = previous.filter((day) => day.traded).length;

  // Charts and sparklines read left to right in time; the table reads newest
  // first. Same rows, reversed once here rather than in four places.
  const oldestFirst = [...days].reverse();

  const chartData: TrendPoint[] = oldestFirst.map((day) => ({
    date: day.businessDate,
    label: formatDayMonth(day.businessDate),
    // A day with nothing recorded has no bar, rather than a bar of nothing.
    recorded: day.hasEntry,
    revenue: day.totalRevenueCents,
    expenses: day.expensesCents,
  }));

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">
              {weekdayName(today)} · {formatLongDate(today)}
            </p>
            <h1>Last fourteen days</h1>
            <p>
              {formatSpan(
                days[days.length - 1]?.businessDate ?? today,
                days[0]?.businessDate ?? today,
              )}
              , compared with the fortnight before
            </p>
          </div>
          <DayPicker />
        </div>

        <section className="stats" aria-label="Totals for the last fourteen days">
          <Stat
            label="Revenue"
            cents={totals.revenue}
            lead
            delta={compare(totals.revenue, previousTotals.revenue)}
            deltaLabel="the previous fortnight"
            note={before(previousTotals.revenue)}
            spark={oldestFirst.map((day) => day.totalRevenueCents)}
          />
          <Stat
            label="Expenses"
            cents={totals.expenses}
            delta={compare(totals.expenses, previousTotals.expenses)}
            deltaLabel="the previous fortnight"
            // Spending more than last fortnight is not an improvement, so the
            // chip's colours are the other way round here.
            upIsGood={false}
            note={before(previousTotals.expenses)}
            spark={oldestFirst.map((day) => day.expensesCents)}
            sparkTone="series-2"
          />
          <Stat
            label="Net"
            cents={totals.net}
            lead
            delta={compare(totals.net, previousTotals.net)}
            deltaLabel="the previous fortnight"
            note={before(previousTotals.net)}
            spark={oldestFirst.map((day) => day.netCents)}
            sparkTone="series-3"
          />
          <Stat
            label="Days traded"
            value={`${trading} of ${days.length}`}
            note={`${previousTrading} before`}
            // A mark for each day, oldest first: filled if the shop traded. The
            // count above says the same thing in words.
            extra={
              <span className="day-marks" aria-hidden="true">
                {oldestFirst.map((day) => (
                  <span key={day.businessDate} className={day.traded ? 'is-traded' : undefined} />
                ))}
              </span>
            }
          />
        </section>

        <section>
          <div className="panel">
            <div className="panel-head">
              <h2>Revenue and spend</h2>
              <span className="small muted">Daily, last {WINDOW} days</span>
            </div>
            <div className="panel-body">
              {chartData.some((point) => point.revenue !== 0 || point.expenses !== 0) ? (
                <RevenueTrend data={chartData} />
              ) : (
                <div className="chart-empty">
                  <p>Nothing recorded in the last 14 days.</p>
                </div>
              )}
            </div>
          </div>
        </section>

        <section>
          <div className="panel">
            <div className="panel-head">
              <h2>Daily breakdown</h2>
            </div>

            <DataTable
              caption="Revenue, expenses and net for each of the last fourteen days"
              columns={homeColumns(counter, days)}
              // On a phone, a line per day with its revenue; fourteen lines
              // are short enough to show them all.
              ledger={{ figure: 'revenue', noun: 'days', preview: days.length }}
              rows={days.map((day) => ({
                key: day.businessDate,
                share: largestDay === 0 ? 0 : day.totalRevenueCents / largestDay,
                label: (
                  <>
                    <time dateTime={day.businessDate}>{formatShortDay(day.businessDate)}</time>
                    {day.hasEntry ? null : (
                      <span className="ledger-note">
                        {day.businessDate === today ? 'Not recorded yet' : 'Nothing recorded'}
                      </span>
                    )}
                  </>
                ),
                href: `/days/${day.businessDate}`,
                hrefLabel: 'Open this day',
                // A day with nothing recorded still appears, so a gap is visible
                // rather than silently absent.
                // Today is not a gap yet, only a day still to be recorded.
                quiet: !day.hasEntry && day.businessDate !== today,
                cells: {
                  day: (
                    <Link href={`/days/${day.businessDate}`}>
                      <time dateTime={day.businessDate}>{formatShortDay(day.businessDate)}</time>
                      {day.hasEntry ? null : (
                        <span className="muted">
                          {day.businessDate === today
                            ? ' · not recorded yet'
                            : ' · nothing recorded'}
                        </span>
                      )}
                    </Link>
                  ),
                  ...Object.fromEntries(
                    counter.map((column) => [
                      column.key,
                      quiet(column.cents(day), formatCents(column.cents(day), business)),
                    ]),
                  ),
                  weight: quiet(day.bulkRevenueCents, formatCents(day.bulkRevenueCents, business)),
                  credit: quiet(
                    day.deferredRevenueCents,
                    formatCents(day.deferredRevenueCents, business),
                  ),
                  interest: quiet(
                    day.interestRevenueCents,
                    formatCents(day.interestRevenueCents, business),
                  ),
                  revenue: quiet(
                    day.totalRevenueCents,
                    formatCents(day.totalRevenueCents, business),
                  ),
                  expenses: quiet(day.expensesCents, formatCents(day.expensesCents, business)),
                  net:
                    day.netCents < 0 ? (
                      <span className="is-negative">{formatCents(day.netCents, business)}</span>
                    ) : (
                      quiet(day.netCents, formatCents(day.netCents, business))
                    ),
                },
              }))}
              footer={{
                day: 'Total',
                ...Object.fromEntries(
                  counter.map((column) => [
                    column.key,
                    formatCents(totals.counter[column.key]!, business),
                  ]),
                ),
                weight: formatCents(totals.weight, business),
                credit: formatCents(totals.credit, business),
                interest: formatCents(totals.interest, business),
                revenue: formatCents(totals.revenue, business),
                expenses: formatCents(totals.expenses, business),
                net: formatCents(totals.net, business),
              }}
            />
          </div>
        </section>
      </main>
    </AppShell>
  );
}
