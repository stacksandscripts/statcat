import Link from 'next/link';
import { getBusinessSettings } from '@/lib/settings/business';
import { requireCapability } from '@/lib/auth/current';
import {
  getProfitAndLoss,
  MONEY_IN_LINE_LABELS,
  CREDIT_SALES_LABEL,
  TIMING_NOTE,
  entriesLabel,
  stockNote,
  type ExpenseLine,
} from '@/lib/reporting/profit';
import { getFirstRecordedDate } from '@/lib/reporting/queries';
import { addDays, matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import { formatDay, formatSpan } from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { RangePicker } from '@/components/range-picker';
import { currentShop } from '@/lib/shops/current';
import {
  countShops,
  getBusinessProfit,
  getFirstRecordedDateAnyShop,
  NOT_COSTS,
  NOT_COSTS_NOTE,
  PAID_IN,
  PAID_IN_NOTE,
  REFUND_NOTE,
} from '@/lib/reporting/profit-business';
import { BusinessStatement } from './business-statement';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Profit and loss' };

/**
 * Profit and loss for the shop over a range (migration 0031).
 *
 * Revenue, less the cost of the goods sold, is gross profit; less the running
 * costs, net profit. Cost of goods is worked out from stock: what was on the
 * shelf at the start, plus what was bought, less what is left at the end.
 * The owner's alone, as every figure at cost is (cost:read).
 */
export default async function ProfitPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; shops?: string }>;
}) {
  const user = await requireCapability('cost:read', '/profit');
  const business = await getBusinessSettings();
  const params = await searchParams;
  const today = await businessToday();
  const shop = await currentShop();
  // With more than one shop the owner may read the whole business: every
  // shop side by side and their total (lib/reporting/profit-business.ts).
  const manyShops = (await countShops()) > 1;
  const allShops = manyShops && params.shops === 'all';
  const firstRecorded = allShops
    ? await getFirstRecordedDateAnyShop()
    : await getFirstRecordedDate(shop.id);
  const range = resolveRange(params, today, firstRecorded);
  const options = { gramsPerOunce: business.gramsPerOunce };
  const whole = allShops ? await getBusinessProfit(range.from, range.to, options) : null;
  const pl = whole ? whole.total : await getProfitAndLoss(shop.id, range.from, range.to, options);
  const scope = allShops ? '&shops=all' : '';
  const dates = `from=${range.from}&to=${range.to}`;
  const presets = presetsFor(today, firstRecorded);

  const money = (cents: number) => formatCents(cents, business);
  const start = formatDay(range.from);
  const end = formatDay(range.to);
  const dayBefore = formatDay(addDays(range.from, -1));
  const margin =
    pl.grossMargin === null
      ? null
      : new Intl.NumberFormat(business.locale, {
          style: 'percent',
          maximumFractionDigits: 1,
        }).format(pl.grossMargin);

  const revenueLines: [string, number][] = [
    ['Counter sales', pl.counterCents],
    ['Product sales', pl.productSalesCents],
    [CREDIT_SALES_LABEL, pl.creditCents],
    ...(pl.otherIncomeCents !== 0
      ? [['Other income', pl.otherIncomeCents] as [string, number]]
      : []),
  ];
  const lines = (rows: readonly ExpenseLine[]) =>
    rows.map((row) => (
      <tr key={row.categoryName}>
        <th scope="row">
          {row.categoryName}
          <span className="pl-count">
            {entriesLabel(row)}
            {row.refundCents ? `, less ${money(row.refundCents)} refunded` : ''}
          </span>
        </th>
        <td>{money(row.amountCents)}</td>
      </tr>
    ));
  const refunded = [...pl.purchases, ...pl.expenses, ...pl.notCosts].some((row) => row.refundCents);
  const notes = [
    stockNote(`the start`, pl.openingStock),
    stockNote(`the end`, pl.closingStock),
  ].filter(Boolean);

  return (
    <AppShell user={user}>
      <main className="page profit-page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Profit and loss</h1>
            <p>
              {formatSpan(range.from, range.to)} · {allShops ? 'all shops' : shop.name} · only you
              can see this
            </p>
          </div>
          <div className="head-actions">
            {/* The PDF is one shop's statement; the whole business exports as CSV. */}
            {allShops ? null : (
              <a href={`/api/profit/pdf?${dates}`} className="button secondary" download>
                Download PDF
              </a>
            )}
            <a href={`/api/profit/csv?${dates}${scope}`} className="button secondary" download>
              Export CSV
            </a>
          </div>
        </div>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        {!pl.hasStockCategory ? (
          <p className="notice" role="status">
            No expense category counts as stock bought yet, so what you paid for stock is shown with
            the running costs. Open the category you file stock under in{' '}
            <Link href="/reference?kind=category">Lists</Link> and choose “Count as stock bought”.
          </p>
        ) : null}

        <RangePicker
          action="/profit"
          label="Profit and loss range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
          firstRecorded={firstRecorded}
          keep={allShops ? { shops: 'all' } : {}}
        />

        {manyShops ? (
          <nav className="segmented pl-scope" aria-label="Which shops">
            <Link href={`/profit?${dates}`} aria-current={allShops ? undefined : 'true'}>
              {shop.name}
            </Link>
            <Link href={`/profit?${dates}&shops=all`} aria-current={allShops ? 'true' : undefined}>
              All shops
            </Link>
          </nav>
        ) : null}

        <section className="stats" aria-label="Profit for the selected range">
          <Stat label="Revenue" cents={pl.revenueCents} />
          <Stat
            label="Gross profit"
            cents={pl.grossProfitCents}
            note={margin ? `${margin} of revenue` : undefined}
          />
          <Stat label="Net profit" cents={pl.netProfitCents} lead />
        </section>

        <section className="panel pl-panel" aria-labelledby="statement-title">
          <div className="panel-head">
            <h2 id="statement-title">Statement</h2>
            <span className="muted small">{start === end ? start : `${start} to ${end}`}</span>
          </div>
          {whole ? (
            <BusinessStatement
              business={whole}
              money={money}
              caption={`Profit and loss from ${start} to ${end}, by shop`}
            />
          ) : (
            <table className="pl-statement">
              <caption className="visually-hidden">
                Profit and loss from {start} to {end}
              </caption>
              <tbody>
                <tr className="pl-section">
                  <th scope="rowgroup" colSpan={2}>
                    Revenue
                  </th>
                </tr>
                {revenueLines.map(([label, cents]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>{money(cents)}</td>
                  </tr>
                ))}
                <tr className="pl-total">
                  <th scope="row">Total revenue</th>
                  <td>{money(pl.revenueCents)}</td>
                </tr>

                <tr className="pl-section">
                  <th scope="rowgroup" colSpan={2}>
                    Cost of goods sold
                  </th>
                </tr>
                <tr>
                  <th scope="row">Stock at cost, end of {dayBefore}</th>
                  <td>{money(pl.openingStock.cents)}</td>
                </tr>
                {pl.purchases.length > 0 ? (
                  lines(pl.purchases)
                ) : (
                  <tr className="row-quiet">
                    <th scope="row">Stock bought</th>
                    <td>{money(0)}</td>
                  </tr>
                )}
                {pl.movedInCents !== 0 ? (
                  <tr>
                    <th scope="row">Stock moved in from other shops, at cost</th>
                    <td>{money(pl.movedInCents)}</td>
                  </tr>
                ) : null}
                {pl.movedOutCents !== 0 ? (
                  <tr>
                    <th scope="row">Less stock moved out to other shops, at cost</th>
                    <td>{money(-pl.movedOutCents)}</td>
                  </tr>
                ) : null}
                <tr>
                  <th scope="row">Less stock at cost, end of {end}</th>
                  <td>{money(pl.closingStock.cents === 0 ? 0 : -pl.closingStock.cents)}</td>
                </tr>
                <tr className="pl-total">
                  <th scope="row">Total cost of goods sold</th>
                  <td>{money(pl.costOfGoodsCents)}</td>
                </tr>

                <tr className="pl-result">
                  <th scope="row">
                    Gross profit
                    {margin ? <span className="pl-count">{margin} of revenue</span> : null}
                  </th>
                  <td>{money(pl.grossProfitCents)}</td>
                </tr>

                <tr className="pl-section">
                  <th scope="rowgroup" colSpan={2}>
                    Running costs
                  </th>
                </tr>
                {pl.expenses.length > 0 ? (
                  lines(pl.expenses)
                ) : (
                  <tr className="row-quiet">
                    <th scope="row">No expenses in this range</th>
                    <td>{money(0)}</td>
                  </tr>
                )}
                <tr className="pl-total">
                  <th scope="row">Total running costs</th>
                  <td>{money(pl.expensesCents)}</td>
                </tr>

                <tr className="pl-result pl-net">
                  <th scope="row">Net profit</th>
                  <td>{money(pl.netProfitCents)}</td>
                </tr>

                {pl.notCosts.length > 0 ? (
                  <>
                    <tr className="pl-section">
                      <th scope="rowgroup" colSpan={2}>
                        {NOT_COSTS}
                      </th>
                    </tr>
                    {lines(pl.notCosts)}
                    <tr className="pl-total">
                      <th scope="row">Total {NOT_COSTS.toLowerCase()}</th>
                      <td>{money(pl.notCostsCents)}</td>
                    </tr>
                  </>
                ) : null}

                {pl.paidIn.length > 0 ? (
                  <>
                    <tr className="pl-section">
                      <th scope="rowgroup" colSpan={2}>
                        {PAID_IN}
                      </th>
                    </tr>
                    {pl.paidIn.map((row) => (
                      <tr key={row.kind}>
                        <th scope="row">
                          {MONEY_IN_LINE_LABELS[row.kind]}
                          <span className="pl-count">
                            {row.entries.toLocaleString(business.locale)}{' '}
                            {row.entries === 1 ? 'entry' : 'entries'}
                          </span>
                        </th>
                        <td>{money(row.amountCents)}</td>
                      </tr>
                    ))}
                    <tr className="pl-total">
                      <th scope="row">Total {PAID_IN.toLowerCase()}</th>
                      <td>{money(pl.paidInCents)}</td>
                    </tr>
                  </>
                ) : null}
              </tbody>
            </table>
          )}
          <div className="panel-body pl-notes">
            <p className="muted small">
              Stock is valued at what each product cost on the day. {TIMING_NOTE}
            </p>
            {refunded ? <p className="muted small">{REFUND_NOTE}</p> : null}
            {pl.notCosts.length > 0 ? <p className="muted small">{NOT_COSTS_NOTE}</p> : null}
            {pl.paidIn.length > 0 ? <p className="muted small">{PAID_IN_NOTE}</p> : null}
            {whole ? (
              <p className="muted small">
                Stock moved between shops is moved out of one and into another at the same cost, so
                it adds nothing to the business’s cost of goods.
              </p>
            ) : null}
            {notes.map((note) => (
              <p key={note} className="muted small">
                {note}
              </p>
            ))}
          </div>
        </section>
      </main>
    </AppShell>
  );
}
