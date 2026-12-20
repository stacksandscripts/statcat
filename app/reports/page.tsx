import { countOf } from '@/lib/count';
import Link from 'next/link';
import { getBusinessSettings } from '@/lib/settings/business';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { getBulkProfit } from '@/lib/reporting/bulk-profit';
import { getStockAdjustments } from '@/lib/reporting/stock-adjustments';

import { getFirstRecordedDate, getReport } from '@/lib/reporting/queries';
import { getRangeBreakdown } from '@/lib/reporting/summary';
import { matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import {
  axisLabel,
  countDays,
  dayStatus,
  dayStatusLabel,
  formatDay,
  periodName,
} from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { ADJUSTMENT_REASON_TEXT, amountText } from '@/lib/products';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { percentText } from '@/lib/revenue/invoice-text';
import { RevenueChart, type ChartPoint } from './revenue-chart';
import { RangePicker } from '@/components/range-picker';
import { currentShop } from '@/lib/shops/current';
import { counterColumns } from '@/lib/reporting/counter-columns';
import { LISTINGS, offeredLedgerKinds } from '@/lib/reporting/ledger-export';
import { listTillChecks } from '@/lib/revenue/till-check';
import { tillVerdictText } from '@/lib/revenue/till-verdict';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Reports' };

/** Says what a bar covers, so the chart does not rely on the axis labels
    alone to explain its buckets. */
const GROUPING_NOTE: Record<string, string> = {
  day: 'One bar per day',
  week: 'One bar per ISO week, Monday to Sunday',
  month: 'One bar per month',
  quarter: 'One bar per quarter',
  year: 'One bar per year',
};

const GROUPINGS = [
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly (ISO, Mon–Sun)' },
  { value: 'month', label: 'Monthly' },
  { value: 'quarter', label: 'Quarterly' },
  { value: 'year', label: 'Yearly' },
] as const;

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; group?: string }>;
}) {
  const business = await getBusinessSettings();
  const user = await requireCapability('revenue:read', '/reports');

  const params = await searchParams;
  const today = await businessToday();
  const shopId = (await currentShop()).id;
  // Where "All time" starts, and how far back any range may reach.
  const firstRecorded = await getFirstRecordedDate(shopId);
  const range = resolveRange(params, today, firstRecorded);
  // Profit on product sales is the owner's to see, as cost is (migration 0034).
  const seesCost = can(user, 'cost:read');
  const [report, breakdown, bulkProfit, adjustments, tillChecks] = await Promise.all([
    getReport(shopId, range.from, range.to, range.grouping),
    getRangeBreakdown(shopId, range.from, range.to),
    seesCost ? getBulkProfit(shopId, range.from, range.to) : null,
    // Stock counted up or down, by why (migration 0030); valued for the owner.
    getStockAdjustments(shopId, range.from, range.to, {
      withCost: seesCost,
      gramsPerOunce: business.gramsPerOunce,
    }),
    // The days the till was checked (migration 0047), and how each came out.
    listTillChecks(shopId, range.from, range.to),
  ]);
  const tillNetCents = tillChecks.reduce((sum, check) => sum + check.differenceCents, 0);
  const money = (cents: number) => formatCents(cents, business);

  const chartData: ChartPoint[] = report.periods.map((period) => ({
    label: axisLabel(period.bucketStart, range.grouping),
    title: periodName(period, range.grouping),
    counter: period.counterRevenueCents,
    weight: period.bulkRevenueCents,
    credit: period.deferredRevenueCents,
    interest: period.otherIncomeCents,
    isPartial: period.isPartial,
  }));

  const query = `from=${range.from}&to=${range.to}&group=${range.grouping}`;
  const exportHref = `/api/reports/export?${query}`;
  // The books entry by entry, for the accountant: an administrator's or the
  // owner's to download (books:export).
  const ledgerKinds = can(user, 'books:export') ? offeredLedgerKinds(business.features) : [];
  const ledgerQuery = `from=${range.from}&to=${range.to}`;
  const presets = presetsFor(today, firstRecorded);
  const counts = countDays(breakdown.days, today);
  const daysByDate = new Map(breakdown.days.map((day) => [day.businessDate, day]));
  const dayNotes = [
    counts.closed > 0 ? `${counts.closed} closed` : null,
    counts.noSales > 0 ? `${counts.noSales} with no sales` : null,
    counts.notRecorded > 0 ? `${counts.notRecorded} not recorded` : null,
  ].filter(Boolean);
  const largestCategory = report.categories[0]?.amountCents ?? 0;
  const largestProduct = Math.max(0, ...report.products.map((product) => product.amountCents));
  const largestPeriod = Math.max(0, ...report.periods.map((period) => period.totalRevenueCents));
  const hasRevenue = report.totals.totalRevenueCents !== 0;
  /** A figure that is nothing, set quietly so the eye lands on what happened. */
  const quiet = (cents: number) =>
    cents === 0 ? (
      <span className="is-zero">{formatCents(cents, business)}</span>
    ) : (
      formatCents(cents, business)
    );

  // Period names now say which dates they cover ("27 Oct – 2 Nov 2026",
  // "October 2026"), so a separate dates column would only repeat them. Daily
  // rows carry the day's status and note instead.
  const isDaily = range.grouping === 'day';

  // Revenue only: expenses are in their own table below, by category, which
  // says what was spent on rather than crowding this one with two more columns.
  // A shop that counts in lines has a column per line in place of Counter.
  const counter = counterColumns(report.lines);
  const hasInterest = report.totals.otherIncomeCents !== 0;
  const periodColumns: Column[] = [
    { key: 'period', header: isDaily ? 'Day' : 'Period', lead: true },
    ...counter.map((column) => ({ key: column.key, header: column.header, numeric: true })),
    { key: 'weight', header: 'Product sales', numeric: true },
    { key: 'credit', header: 'Credit', numeric: true },
    // Only for a range with other income (loan interest, rent received and
    // the like, migration 0054); otherwise a column of
    // zeros on every report.
    ...(hasInterest ? [{ key: 'interest', header: 'Other income', numeric: true }] : []),
    { key: 'revenue', header: 'Revenue', numeric: true },
    ...(isDaily ? [{ key: 'status', header: 'Status' }] : []),
  ];

  return (
    <AppShell user={user}>
      <main className="page report-page">
        <header className="page-head report-heading">
          <p className="page-eyebrow">Analysis</p>
          <h1>Reports</h1>
          <a href="#report-options" className="button secondary">
            Report options
          </a>
          <p>
            {range.from === range.to
              ? formatDay(range.from)
              : `${formatDay(range.from)} to ${formatDay(range.to)}`}
            <span className="report-grouping">
              {' '}
              · {GROUPINGS.find((option) => option.value === range.grouping)?.label}
            </span>
          </p>
        </header>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        <RangePicker
          action="/reports"
          label="Report range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, range)}
          firstRecorded={firstRecorded}
          grouping={{ value: range.grouping, options: GROUPINGS, followsPreset: true }}
        />

        <section className="stats headline-totals" aria-label="Totals for the selected range">
          <Stat label="Revenue" cents={report.totals.totalRevenueCents} />
          <Stat label="Expenses" cents={report.totals.expensesCents} />
          <Stat label="Net" cents={report.totals.netCents} lead />
        </section>

        <section className="panel report-trend" aria-labelledby="report-chart-title">
          <div className="panel-head">
            <h2 id="report-chart-title">Revenue by period</h2>
            <span className="muted small">{GROUPING_NOTE[range.grouping]}</span>
          </div>
          <div className="panel-body">
            {hasRevenue ? (
              <RevenueChart data={chartData} />
            ) : (
              <p className="chart-empty">
                {report.totals.expensesCents === 0
                  ? 'Nothing was recorded in this range.'
                  : 'No revenue was recorded in this range.'}
              </p>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="report-options">
          <div className="panel-head">
            <h2 id="report-options" className="shortcut-target" tabIndex={-1}>
              Report options
            </h2>
            <div className="report-downloads">
              {/* A plain GET form, so "Include every day" needs no script. */}
              <form
                action="/api/reports/pdf"
                method="get"
                className="report-pdf-form"
                aria-label="Download the report as a PDF"
              >
                <input type="hidden" name="from" value={range.from} />
                <input type="hidden" name="to" value={range.to} />
                <input type="hidden" name="group" value={range.grouping} />
                <label className="small report-pdf-days" htmlFor="report-pdf-days">
                  <input id="report-pdf-days" type="checkbox" name="days" value="1" /> Include every
                  day
                </label>
                <button type="submit" className="secondary">
                  Download PDF
                </button>
              </form>
              <a href={exportHref} className="button secondary" download>
                Export CSV
              </a>
            </div>
          </div>
        </section>

        {ledgerKinds.length > 0 ? (
          <section className="panel" aria-labelledby="report-ledger">
            <div className="panel-head">
              <div>
                <h2 id="report-ledger">For your accountant</h2>
                <p className="muted small">
                  Every entry in this range as a CSV file, one row per entry. Each download is
                  recorded.
                </p>
              </div>
            </div>
            <ul className="panel-body ledger-files">
              {ledgerKinds.map((kind) => (
                <li key={kind}>
                  <a
                    href={`/api/exports/${kind}?${ledgerQuery}`}
                    className="button secondary"
                    download
                  >
                    {LISTINGS[kind].title}
                  </a>
                </li>
              ))}
              <li>
                <a
                  href={`/api/expenses/export?${ledgerQuery}`}
                  className="button secondary"
                  download
                >
                  Expenses
                </a>
              </li>
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="report-revenue-detail" className="report-details">
          <h2 id="report-revenue-detail">Revenue detail</h2>
          <div className="stats stats-secondary">
            {counter.map((column) => (
              <Stat key={column.key} label={column.header} cents={column.cents(report.totals)} />
            ))}
            <Stat label="Product sales" cents={report.totals.bulkRevenueCents} />
            {bulkProfit && bulkProfit.costedRevenueCents + bulkProfit.costCents > 0 ? (
              <Stat
                label="Bulk profit"
                cents={bulkProfit.profitCents}
                note={
                  bulkProfit.uncostedSales > 0
                    ? `${countOf(bulkProfit.uncostedSales, 'sale')} without a cost left out`
                    : 'price less cost'
                }
              />
            ) : null}
            <Stat
              label="Credit"
              cents={report.totals.deferredRevenueCents}
              note="payments received"
            />
            {hasInterest ? (
              <Stat
                label="Other income"
                cents={report.totals.otherIncomeCents}
                note="interest, rent, fees and the like"
              />
            ) : null}
          </div>
        </section>

        <section className="report-details">
          <h2>Operating metrics</h2>
          {/* An ordinary day at the counter: counter revenue over the days it
            took money. Product sales, credit and interest come in lumps at other
            price points and would skew it; they are in the totals above. */}
          <section className="stats stats-secondary" aria-label="Breakdown for the selected range">
            <Stat
              label="Average counter day"
              cents={breakdown.averageCounterDayCents}
              note={[
                `${breakdown.tradingDays} of ${breakdown.calendarDays} days traded`,
                `${breakdown.counterDays} with counter sales`,
                ...dayNotes,
              ].join(' · ')}
            />
            <Stat label="Median counter day" cents={breakdown.medianCounterDayCents} />
            <Stat
              label="Best counter day"
              cents={breakdown.bestCounterDay?.counterCents ?? 0}
              note={
                breakdown.bestCounterDay
                  ? formatDay(breakdown.bestCounterDay.businessDate)
                  : undefined
              }
            />
            <Stat
              label="Weakest counter day"
              cents={breakdown.weakestCounterDay?.counterCents ?? 0}
              note={
                breakdown.weakestCounterDay
                  ? formatDay(breakdown.weakestCounterDay.businessDate)
                  : undefined
              }
            />
            <Stat
              label="Expense ratio"
              value={
                breakdown.expenseRatio === null
                  ? '—'
                  : `${Math.round(breakdown.expenseRatio * 100)}%`
              }
              note="of revenue"
            />
          </section>
        </section>

        <section>
          <DataTable
            title="Period breakdown"
            caption={`Revenue for each period between ${range.from} and ${range.to}`}
            columns={periodColumns}
            // On a phone, a line per period with its revenue, so a long range
            // stays a short page.
            ledger={{ figure: 'revenue', noun: isDaily ? 'days' : 'periods', newestFirst: true }}
            rows={report.periods.map((period) => {
              const day = isDaily ? daysByDate.get(period.bucketStart) : undefined;
              const status = day ? dayStatus(day, today) : 'traded';
              // A word for what the day was. Its own note is on its page,
              // which the row links to, not repeated down the report.
              const remark = day ? dayStatusLabel(day, today) : null;
              return {
                key: period.bucketStart,
                share: largestPeriod === 0 ? 0 : period.totalRevenueCents / largestPeriod,
                ...(isDaily
                  ? { href: `/days/${period.bucketStart}`, hrefLabel: 'Open this day' }
                  : {}),
                label: (
                  <>
                    {periodName(period, range.grouping)}
                    {period.isPartial ? <span className="muted"> · partial</span> : null}
                    {remark ? <span className="ledger-note">{remark}</span> : null}
                  </>
                ),
                // Greyed when the day was not an ordinary trading day, so a
                // closed Sunday does not read as a terrible one.
                quiet: status !== 'traded' && status !== 'upcoming',
                cells: {
                  period: (
                    <>
                      {isDaily ? (
                        <Link href={`/days/${period.bucketStart}`}>
                          {periodName(period, range.grouping)}
                        </Link>
                      ) : (
                        periodName(period, range.grouping)
                      )}
                      {period.isPartial ? <span className="muted"> · partial</span> : null}
                    </>
                  ),
                  ...Object.fromEntries(
                    counter.map((column) => [column.key, quiet(column.cents(period))]),
                  ),
                  weight: quiet(period.bulkRevenueCents),
                  credit: quiet(period.deferredRevenueCents),
                  interest: quiet(period.otherIncomeCents),
                  revenue: quiet(period.totalRevenueCents),
                  status: remark ?? '',
                },
              };
            })}
            footer={{
              period: 'Total',
              ...Object.fromEntries(
                counter.map((column) => [
                  column.key,
                  formatCents(column.cents(report.totals), business),
                ]),
              ),
              weight: formatCents(report.totals.bulkRevenueCents, business),
              credit: formatCents(report.totals.deferredRevenueCents, business),
              interest: formatCents(report.totals.otherIncomeCents, business),
              revenue: formatCents(report.totals.totalRevenueCents, business),
            }}
          />
        </section>

        {report.tax.length > 0 ? (
          <section>
            <DataTable
              title="Sales tax collected"
              caption={`Sales tax collected between ${range.from} and ${range.to}, not counted as revenue`}
              columns={[
                { key: 'tax', header: 'Tax', lead: true },
                { key: 'rate', header: 'Rate', numeric: true },
                { key: 'amount', header: 'Collected', numeric: true },
              ]}
              rows={report.tax.map((row) => ({
                key: `${row.name}-${row.percent}`,
                cells: {
                  tax: row.name,
                  rate: percentText(row.percent),
                  amount: formatCents(row.cents, business),
                },
              }))}
              footer={{
                tax: 'Held for the tax office, apart from revenue',
                amount: formatCents(
                  report.tax.reduce((sum, row) => sum + row.cents, 0),
                  business,
                ),
              }}
            />
          </section>
        ) : null}

        {report.held && report.held.length > 0 ? (
          <section>
            <DataTable
              title="Held for others"
              caption={`Takings held for others between ${range.from} and ${range.to}, such as tips, not counted as revenue`}
              columns={[
                { key: 'line', header: 'Counter line', lead: true },
                { key: 'amount', header: 'Taken in', numeric: true },
              ]}
              rows={report.held.map((row) => ({
                key: String(row.lineId),
                cells: { line: row.name, amount: formatCents(row.cents, business) },
              }))}
              footer={{
                line: 'In the till for others, apart from revenue',
                amount: formatCents(
                  report.held.reduce((sum, row) => sum + row.cents, 0),
                  business,
                ),
              }}
            />
          </section>
        ) : null}

        {tillChecks.length > 0 ? (
          <section>
            <DataTable
              title="Till checks"
              caption={`Till checks between ${range.from} and ${range.to}: the cash counted against what the till should have held`}
              columns={[
                { key: 'day', header: 'Day', lead: true },
                { key: 'expected', header: 'Should be in the till', numeric: true },
                { key: 'counted', header: 'Counted', numeric: true },
                { key: 'result', header: 'Result', numeric: true },
              ]}
              rows={tillChecks.map((check) => ({
                key: String(check.id),
                cells: {
                  day: (
                    <Link href={`/days/${check.businessDate}`}>
                      {formatDay(check.businessDate)}
                    </Link>
                  ),
                  expected: money(check.expectedCents),
                  counted: money(check.countedCents),
                  result: tillVerdictText(check.differenceCents, money),
                },
              }))}
              footer={{
                day: `${countOf(tillChecks.length, 'check')}, ${countOf(
                  tillChecks.filter((check) => check.differenceCents !== 0).length,
                  'day',
                )} over or short`,
                result: tillVerdictText(tillNetCents, money),
              }}
            />
          </section>
        ) : null}

        {report.categories.length > 0 ? (
          <section>
            <DataTable
              title="Expenses by category"
              action={
                <Link href={`/expenses?from=${range.from}&to=${range.to}`} className="small">
                  Full expense view
                </Link>
              }
              caption={`Expenses by category between ${range.from} and ${range.to}`}
              columns={[
                { key: 'category', header: 'Category', lead: true },
                { key: 'amount', header: 'Amount', numeric: true, slip: 'figure' },
                { key: 'count', header: 'Entries', numeric: true, slip: 'meta' },
                { key: 'bar', header: '', className: 'bar-cell' },
              ]}
              rows={report.categories.map((category) => ({
                key: category.categoryName,
                cells: {
                  category: category.categoryName,
                  amount: formatCents(category.amountCents, business),
                  count: category.entryCount,
                  bar: (
                    <span className="bar-track" aria-hidden="true">
                      <span
                        className="bar"
                        style={{
                          width: `${largestCategory === 0 ? 0 : (category.amountCents / largestCategory) * 100}%`,
                        }}
                      />
                    </span>
                  ),
                },
              }))}
            />
          </section>
        ) : null}

        {adjustments.length > 0 ? (
          <section>
            <DataTable
              title="Stock counted up or down"
              action={
                <Link href="/stock/count" className="small">
                  Count stock
                </Link>
              }
              caption={`Stock adjustments by reason between ${range.from} and ${range.to}`}
              columns={[
                { key: 'reason', header: 'Reason', lead: true },
                { key: 'entries', header: 'Entries', numeric: true, slip: 'meta' },
                ...(seesCost ? [{ key: 'value', header: 'At cost', numeric: true }] : []),
              ]}
              rows={adjustments.map((each) => ({
                key: each.reason,
                cells: {
                  reason:
                    each.reason === 'unexplained'
                      ? 'No reason given'
                      : ADJUSTMENT_REASON_TEXT[each.reason],
                  entries: each.entries,
                  ...(each.valueCents === null
                    ? {}
                    : {
                        value: (
                          <>
                            {formatCents(each.valueCents, business)}
                            {each.uncosted > 0 ? (
                              <span className="muted small figure-note">
                                <span className="figure-note-dot"> · </span>
                                {countOf(each.uncosted, 'entry', 'entries')} without a cost
                              </span>
                            ) : null}
                          </>
                        ),
                      }),
                },
              }))}
            />
          </section>
        ) : null}

        {report.products.length > 0 ? (
          <section>
            <DataTable
              title="Product sales by product"
              caption={`Product sales revenue by product between ${range.from} and ${range.to}`}
              columns={[
                { key: 'product', header: 'Product', lead: true },
                { key: 'type', header: 'Type', slip: 'plain' },
                { key: 'units', header: 'Items', numeric: true, slip: 'meta' },
                { key: 'amount', header: 'Amount', numeric: true },
                { key: 'revenue', header: 'Revenue', numeric: true },
              ]}
              ledger={{ figure: 'revenue', noun: 'products', preview: 8 }}
              rows={report.products.map((product) => ({
                // Brand, name and type together name one product.
                key: `${product.brandName}|${product.varietyName}|${product.typeName}`,
                share: largestProduct === 0 ? 0 : product.amountCents / largestProduct,
                label: (
                  <>
                    {product.varietyName}
                    <span className="ledger-note">
                      {product.brandName} · {product.typeName}
                    </span>
                  </>
                ),
                cells: {
                  product: `${product.brandName} · ${product.varietyName}`,
                  type: product.typeName,
                  units: product.quantity,
                  // In the product's own unit: grams and units are never added.
                  amount: amountText(product.amount, product, business),
                  revenue: formatCents(product.amountCents, business),
                },
              }))}
            />
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
