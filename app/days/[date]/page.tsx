import { countOf } from '@/lib/count';
import { randomUUID } from 'node:crypto';
import { getBusinessSettings } from '@/lib/settings/business';
import { CorrectionNotice } from '@/components/correction-notice';
import { businessToday, shopTime } from '@/lib/reporting/today';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import {
  getDay,
  getDayHistory,
  listExpenseCategories,
  listPastChargeLabels,
} from '@/lib/revenue/queries';
import { listTaxRates } from '@/lib/settings/tax-rates';
import { describeAmount, describeChange } from '@/lib/revenue/history';
import { listStaff } from '@/lib/revenue/staff';
import { listPayees } from '@/lib/revenue/payees';
import { listCatalogNames, listProducts, listProductTypes } from '@/lib/revenue/products';
import { formatCents } from '@/lib/money';
import { formatDay, formatLongDate, formatShortDay, weekdayName } from '@/lib/reporting/days';
import { ActionSheet } from '@/components/action-sheet';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, isCapped, RowsMore, type Column } from '@/components/data-table';
import { DayPicker } from '@/components/day-picker';
import { FinancialAction } from '@/components/financial-action';
import { BulkSaleForm, ChargeSaleForm, CounterRevenueForm, ExpenseForm } from './day-forms';
import { TillCheckForm, VoidTillCheckForm } from './till-check-form';
import { tillVerdictText } from '@/lib/revenue/till-verdict';
import { getTillCheck, lastCountedBefore } from '@/lib/revenue/till-check';
import { correctionPath, type EntryKind } from '@/lib/corrections/kinds';
import { currentShop } from '@/lib/shops/current';
import { listRevenueLines } from '@/lib/revenue/lines';
import { amountText, isMeasured, unitSymbol } from '@/lib/products';
import { invoiceLineDiscount } from '@/lib/revenue/invoice-text';
import { paidBackCents, refundedHow, returnedByLine } from '@/lib/revenue/returns';
import { ReturnForm, VoidReturnForm } from '@/components/return-form';
import { isValidDate } from '@/lib/reporting/range';

export const dynamic = 'force-dynamic';

const SALE_COLUMNS: Column[] = [
  { key: 'brand', header: 'Brand', lead: true },
  { key: 'name', header: 'Name', slip: 'plain' },
  { key: 'type', header: 'Type', slip: 'plain', fold: true },
  { key: 'size', header: 'Size', slip: 'plain', fold: true },
  { key: 'qty', header: 'Qty', numeric: true },
  { key: 'price', header: 'Unit price', numeric: true, fold: true },
  { key: 'total', header: 'Line total', numeric: true, slip: 'figure' },
  { key: 'actions', header: '', fold: true },
];

/**
 * Sales without stock only (migration 0051), with Products & stock switched
 * off: what was sold, how many and for what, with no brand, type or size.
 */
const CHARGE_COLUMNS: Column[] = [
  { key: 'name', header: 'Sold', lead: true },
  { key: 'qty', header: 'Qty', numeric: true },
  { key: 'price', header: 'Unit price', numeric: true, fold: true },
  { key: 'total', header: 'Line total', numeric: true, slip: 'figure' },
  { key: 'actions', header: '', fold: true },
];

/** The owner's view adds what each sale cost and made (migration 0034). */
const OWNER_SALE_COLUMNS: Column[] = [
  ...SALE_COLUMNS.slice(0, -1),
  { key: 'cost', header: 'Cost', numeric: true, slip: 'meta', fold: true },
  { key: 'profit', header: 'Profit', numeric: true, slip: 'meta', fold: true },
  SALE_COLUMNS.at(-1)!,
];

const RETURN_COLUMNS: Column[] = [
  { key: 'goods', header: 'Goods', lead: true },
  { key: 'sold', header: 'Sold', fold: true },
  { key: 'qty', header: 'Qty', numeric: true },
  { key: 'refund', header: 'Refund', numeric: true },
  { key: 'reason', header: 'Why', fold: true },
  { key: 'actions', header: '', fold: true },
];

const NO_RETURNS = { quantity: 0, refundCents: 0, refundTaxCents: 0 };

const CREDIT_COLUMNS: Column[] = [
  { key: 'buyer', header: 'Buyer', lead: true },
  { key: 'against', header: 'Against' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'notes', header: 'Notes', slip: 'note', fold: true },
  { key: 'actions', header: '', fold: true },
];

/**
 * Who each expense paid: its payee, for anyone (migration 0033), or for
 * salary the person, which only the owner sees (migration 0032).
 */
const EXPENSE_COLUMNS: Column[] = [
  { key: 'category', header: 'Category', lead: true },
  { key: 'paidTo', header: 'Paid to' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'notes', header: 'Notes', slip: 'note', fold: true },
  { key: 'actions', header: '', fold: true },
];

function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The day in the tab's title, so one day's tab is told from another's and from Days. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ date: string }>;
}): Promise<{ title: string }> {
  const { date } = await params;
  return { title: isValidDate(date) ? formatDay(date) : 'Day' };
}

export default async function DayPage({
  params,
  searchParams,
}: {
  params: Promise<{ date: string }>;
  searchParams: Promise<{ done?: string; entry?: string }>;
}) {
  const business = await getBusinessSettings();
  const arrived = await searchParams;
  const { date } = await params;
  if (!isValidDate(date)) notFound();

  const user = await requireCapability('revenue:read', `/days/${date}`);
  const shopId = (await currentShop()).id;
  const today = await businessToday();
  // Who a salary expense paid is the owner's to see (migration 0032), and so
  // are what products cost and the profit on them.
  const seesPay = can(user, 'pay:read');
  const seesCost = can(user, 'cost:read');
  const [
    day,
    categories,
    history,
    lines,
    staff,
    payees,
    products,
    catalogNames,
    types,
    till,
    tillStartCents,
    taxRates,
    pastLabels,
  ] = await Promise.all([
    getDay(shopId, date),
    listExpenseCategories(),
    getDayHistory(shopId, date),
    // The day's own lines too, if any has been retired since.
    listRevenueLines(shopId, { from: date, to: date }),
    listStaff(shopId),
    listPayees(),
    listProducts({ withCost: seesCost, shopId }),
    listCatalogNames(),
    listProductTypes(),
    getTillCheck(shopId, date),
    lastCountedBefore(shopId, date),
    listTaxRates(),
    listPastChargeLabels(shopId),
  ]);
  // A feature switched off in Settings takes no new entries, but a day that
  // recorded some before it was switched off still shows them.
  const { features } = business;
  // Sales are always shown: a sale without stock (migration 0051) is taken
  // with Products & stock switched off, and the section is then just "Sales".
  const showBulk = true;
  const salesTitle = features.stock ? 'Product sales' : 'Sales';
  const chargesOnly = !features.stock && day.bulkSales.every((sale) => sale.chargeLabel);
  const chargeRates = taxRates.filter((rate) => rate.isActive);
  const showCredit = features.credit || day.deferredPayments.length > 0;
  const catalog = {
    products,
    types,
    seesCost,
    brands: catalogNames.brands,
    varieties: catalogNames.varieties,
  };
  // Said on the sale form when any type charges sales tax (migration 0050).
  const saleTaxHint = types.some((type) => type.taxRateId !== null)
    ? business.pricesIncludeTax
      ? ' Where a product type charges sales tax, the price includes it.'
      : ' Where a product type charges sales tax, it is added on top of the price.'
    : '';
  // What has already come back of each sale, for its Return form.
  const returned = await returnedByLine(
    day.bulkSales.map((sale) => ({ saleKind: 'bulk' as const, saleId: sale.id })),
  );
  const mayVoid = can(user, 'revenue:void');
  // Paid back over the counter today, before tax, which the day's revenue is after.
  const refunded = (kind: 'bulk' | 'deferred') =>
    day.returns
      .filter((back) => back.saleKind === kind)
      .reduce((sum, back) => sum + paidBackCents(back), 0);
  // Profit counts only sales with a cost; one without is shown as such.
  const costed = day.bulkSales.filter((sale) => sale.lineCostCents !== null);
  const bulkProfitCents = costed.reduce(
    (sum, sale) => sum + sale.lineTotalCents - sale.lineCostCents!,
    0,
  );

  // A closed period is read-only for everyone until it is reopened, and the
  // database enforces that regardless of what this page renders.
  const locked = day.isClosed;
  const keys = {
    counter: randomUUID(),
    expense: randomUUID(),
    sale: randomUUID(),
    charge: randomUUID(),
    till: randomUUID(),
  };

  // Correcting and voiding are for administrators and the owner, on each
  // entry's own page. Everyone else sees what was recorded and no way to
  // change it.
  const mayCorrect = can(user, 'revenue:correct');
  const correctHref = (kind: EntryKind, id: number) =>
    mayCorrect ? correctionPath(kind, id) : null;
  const correctLink = (kind: EntryKind, id: number) =>
    mayCorrect ? (
      <Link href={correctionPath(kind, id)} className="small">
        Correct or void
      </Link>
    ) : null;

  // Sales tax charged on product sales off an invoice (migration 0050) is
  // held for the tax authority, so it is not in the revenue.
  const saleTaxCents = day.bulkSales
    .filter((sale) => sale.taxName)
    .reduce((sum, sale) => sum + sale.taxCents, 0);
  const saleNote =
    [
      saleTaxCents > 0 ? `Before ${formatCents(saleTaxCents, business)} sales tax` : null,
      refunded('bulk') > 0
        ? `after ${formatCents(refunded('bulk'), business)} paid back for returns`
        : null,
    ]
      .filter(Boolean)
      .join(', ')
      .replace(/^a/, 'A') || null;

  // Takings held for others, such as tips (migration 0053), are counted with
  // the day but are not revenue, so they are said apart from it.
  const heldLines = lines
    .map((line) => ({
      name: line.name,
      cents: day.counterRevenue?.lines.find((each) => each.lineId === line.id)?.heldCents ?? 0,
    }))
    .filter((line) => line.cents > 0);
  const revenueLines = lines.filter((line) => !line.held);
  const revenueSources: { key: string; label: string; cents: number; note?: string }[] = [
    ...(revenueLines.length > 0
      ? revenueLines.map((line) => {
          // Revenue is the line's takings less the sales tax in them.
          const taken = day.counterRevenue?.lines.find((each) => each.lineId === line.id);
          const taxCents = taken?.taxCents ?? 0;
          return {
            key: `line-${line.id}`,
            label: line.name,
            cents: (taken?.amountCents ?? 0) - taxCents,
            ...(taxCents > 0
              ? { note: `After ${formatCents(taxCents, business)} sales tax in the takings` }
              : {}),
          };
        })
      : [{ key: 'counter', label: 'Counter', cents: day.counterRevenueCents }]),
    ...(showBulk
      ? [
          {
            key: 'bulk',
            label: salesTitle,
            cents: day.bulkRevenueCents,
            ...(saleNote ? { note: saleNote } : {}),
          },
        ]
      : []),
    ...(showCredit
      ? [
          {
            key: 'credit',
            label: 'Credit received',
            cents: day.deferredRevenueCents,
            ...(refunded('deferred') > 0
              ? {
                  note: `After ${formatCents(refunded('deferred'), business)} paid back for returns`,
                }
              : {}),
          },
        ]
      : []),
    ...(day.otherIncomeCents > 0
      ? [{ key: 'interest', label: 'Other income', cents: day.otherIncomeCents }]
      : []),
    ...(seesCost && costed.length > 0
      ? [
          {
            key: 'profit',
            label: 'Bulk profit',
            cents: bulkProfitCents,
            note:
              costed.length < day.bulkSales.length
                ? `${countOf(day.bulkSales.length - costed.length, 'sale')} without a cost`
                : 'Price less cost',
          },
        ]
      : []),
  ];

  const totals = (
    <section key="totals" className="day-summary" aria-label="Totals for the day">
      <div className="stats headline-totals">
        <Stat label="Revenue" cents={day.totalRevenueCents} />
        <Stat label="Expenses" cents={day.expensesCents} />
        <Stat label="Net" cents={day.netCents} lead />
      </div>
      <details className="day-revenue-breakdown">
        <summary>Revenue breakdown</summary>
        <dl>
          {revenueSources.map((source) => (
            <div key={source.key}>
              <dt>{source.label}</dt>
              <dd className="numeric">{formatCents(source.cents, business)}</dd>
              {source.note ? <dd className="muted small">{source.note}</dd> : null}
            </div>
          ))}
        </dl>
        {heldLines.length > 0 ? (
          <p className="muted small">
            Also in the till, held for others and not revenue:{' '}
            {heldLines
              .map((line) => `${formatCents(line.cents, business)} ${line.name}`)
              .join(', ')}
            .
          </p>
        ) : null}
      </details>
    </section>
  );

  // The till check (migration 0047) measures the till's cash against what was
  // taken and paid out. It is in none of the day's figures.
  const money = (cents: number) => formatCents(cents, business);
  const tillPanel = (
    <section key="till">
      <div className="panel">
        <div className="panel-head">
          <h2 id="till-check" className="shortcut-target" tabIndex={-1}>
            Till check
          </h2>
          {till ? (
            <span className="muted small">by {till.recordedBy ?? 'unknown'}</span>
          ) : locked ? null : (
            <FinancialAction
              key={date}
              trigger="Check the till"
              title="Check the till"
              description={`Cash for ${formatDay(date)}. It is compared with what the till should hold, and changes no revenue figure.`}
            >
              <TillCheckForm
                businessDate={date}
                submissionKey={keys.till}
                startCents={tillStartCents}
                disabled={locked}
              />
            </FinancialAction>
          )}
        </div>
        <div className="panel-body">
          {till ? (
            <div className="stack recorded-entry" aria-label="Recorded till check">
              <dl className="recorded-figures till-figures">
                <div>
                  <dt>Cash at the start</dt>
                  <dd>{money(till.floatCents)}</dd>
                </div>
                <div>
                  <dt>Cash taken</dt>
                  <dd>{money(till.cashInCents)}</dd>
                </div>
                <div>
                  <dt>Cash paid out</dt>
                  <dd>{money(till.cashOutCents)}</dd>
                </div>
                <div className="sum">
                  <dt>Should be in the till</dt>
                  <dd>{money(till.expectedCents)}</dd>
                </div>
                <div>
                  <dt>Cash counted</dt>
                  <dd>{money(till.countedCents)}</dd>
                </div>
                <div className="sum">
                  <dt>Result</dt>
                  <dd data-till={till.differenceCents === 0 ? 'balanced' : 'off'}>
                    {tillVerdictText(till.differenceCents, money)}
                  </dd>
                </div>
                {till.notes ? (
                  <div className="wide">
                    <dt>Notes</dt>
                    <dd>{till.notes}</dd>
                  </div>
                ) : null}
              </dl>
              {mayVoid && !locked ? (
                <div className="inline-forms recorded-entry-action">
                  <VoidTillCheckForm id={till.id} version={till.version} businessDate={date} />
                </div>
              ) : null}
            </div>
          ) : (
            <p className="muted">
              <em>The till has not been checked for this day.</em>
            </p>
          )}
        </div>
      </div>
    </section>
  );

  const shortcuts = (
    <nav key="shortcuts" className="day-section-links" aria-label="Day shortcuts">
      {/* Says what the row is: an index of the page, not a second set of
          headings. */}
      <span className="day-section-links-label">Jump to</span>
      <a href="#counter-revenue">Counter</a>
      <a href="#till-check">Till check</a>
      {showBulk ? (
        <a href="#bulk-sales">
          {salesTitle} <span className="numeric">{day.bulkSales.length}</span>
        </a>
      ) : null}
      <a href="#day-expenses">
        Expenses <span className="numeric">{day.expenses.length}</span>
      </a>
      {showCredit ? (
        <a href="#credit-payments">
          Credit payments <span className="numeric">{day.deferredPayments.length}</span>
        </a>
      ) : null}
      <a href="#day-history">History</a>
    </nav>
  );

  const counterPanel = (
    <section key="counter">
      <div className="panel">
        <div className="panel-head">
          <h2 id="counter-revenue" className="shortcut-target" tabIndex={-1}>
            Counter revenue
          </h2>
          {day.counterRevenue ? (
            <span className="muted small">
              by {day.counterRevenue.createdByName ?? 'unknown'} · v{day.counterRevenue.version}
            </span>
          ) : null}
        </div>
        <div className="panel-body">
          <CounterRevenueForm
            // Remounted per day, so the amounts it holds are this day's.
            // Not per saved version: saving would remount it and lose the
            // confirmation that it saved.
            key={date}
            lines={lines}
            businessDate={date}
            submissionKey={keys.counter}
            existing={
              day.counterRevenue
                ? {
                    amountCents: day.counterRevenue.amountCents,
                    notes: day.counterRevenue.notes,
                    lines: day.counterRevenue.lines,
                  }
                : null
            }
            correctHref={day.counterRevenue ? correctHref('counter', day.counterRevenue.id) : null}
            disabled={locked}
          />
        </div>
      </div>
    </section>
  );

  return (
    <AppShell user={user}>
      <main className="page day-workspace">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">
              {date === today ? `Today · ${weekdayName(date)}` : weekdayName(date)}
            </p>
            <h1>
              <time dateTime={date}>{formatLongDate(date)}</time>
            </h1>
            <p>
              {day.isClosed ? (
                <span className="badge is-critical">Period closed</span>
              ) : (
                'Record the day’s takings, sales and expenses.'
              )}
              {locked
                ? can(user, 'period:reopen')
                  ? ' Reopen it under Periods before making changes.'
                  : ' Ask an administrator to reopen it before making changes.'
                : ''}
            </p>
          </div>
          {/* Back a day, the date, forward a day: one row, in that order. */}
          <div className="day-head-controls">
            <Link href={`/days/${shiftDate(date, -1)}`} className="button secondary day-step">
              <span aria-hidden="true">←</span>
              <span className="visually-hidden">Previous day, </span>
              <span className="day-step-label">{formatShortDay(shiftDate(date, -1))}</span>
            </Link>
            <DayPicker key={date} defaultDate={date} />
            <Link href={`/days/${shiftDate(date, 1)}`} className="button secondary day-step">
              <span className="visually-hidden">Next day, </span>
              <span className="day-step-label">{formatShortDay(shiftDate(date, 1))}</span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>

        <CorrectionNotice done={arrived.done} entry={arrived.entry} />

        {/* Keep the counter form near the top until the day is counted. Keys
            keep its confirmation mounted when the summary moves above it. */}
        {day.counterRevenue || locked
          ? [totals, shortcuts, counterPanel, tillPanel]
          : [counterPanel, tillPanel, totals, shortcuts]}

        {showBulk ? (
          <section>
            <DataTable
              title={salesTitle}
              noun="sales"
              headingId="bulk-sales"
              action={
                locked ? null : (
                  <div className="head-actions">
                    {/* Counting what is left instead (migration 0049), for a
                        shop that does not enter each sale as it happens. */}
                    {features.stock ? (
                      <Link href={`/stock/count/sales?on=${date}`} className="button secondary">
                        From a count
                      </Link>
                    ) : null}
                    {/* A service, or an item not kept in stock (migration 0051). */}
                    <FinancialAction
                      key={`charge-${date}`}
                      trigger={features.stock ? 'Other sale' : 'Record sale'}
                      anchor="other-sale"
                      title="Add a sale without stock"
                      description={`Sale for ${formatDay(date)}. A service, or an item not kept in stock: nothing comes out of stock.`}
                    >
                      <ChargeSaleForm
                        businessDate={date}
                        submissionKey={keys.charge}
                        disabled={locked}
                        taxRates={chargeRates}
                        pricesIncludeTax={business.pricesIncludeTax}
                        pastLabels={pastLabels}
                      />
                    </FinancialAction>
                    {features.stock ? (
                      <FinancialAction
                        key={date}
                        trigger="Record sale"
                        title="Add a product sale"
                        description={`Sale for ${formatDay(date)}. The quantity sold comes out of stock.${saleTaxHint}`}
                      >
                        <BulkSaleForm
                          businessDate={date}
                          submissionKey={keys.sale}
                          disabled={locked}
                          catalog={catalog}
                        />
                      </FinancialAction>
                    ) : null}
                    {features.stock ? (
                      <ActionSheet
                        label="More ways to record a sale"
                        title="Record a sale another way"
                        choices={[
                          {
                            label: 'Other sale',
                            hint: 'A service, or an item not kept in stock',
                            href: '#other-sale',
                          },
                          {
                            label: 'From a count',
                            hint: 'Count what is left to work out what sold',
                            href: `/stock/count/sales?on=${date}`,
                          },
                        ]}
                      />
                    ) : null}
                  </div>
                )
              }
              caption={`${salesTitle} recorded for ${formatDay(date)}`}
              columns={chargesOnly ? CHARGE_COLUMNS : seesCost ? OWNER_SALE_COLUMNS : SALE_COLUMNS}
              cardsUntil={seesCost && !chargesOnly ? 'tablet' : undefined}
              empty={`No ${salesTitle.toLowerCase()} recorded for this day.`}
              rows={day.bulkSales.map((sale) => ({
                key: String(sale.id),
                foldLabel: sale.chargeLabel ?? `${sale.brandName}, ${sale.varietyName}`,
                cells: {
                  // A charge on a cash invoice (migration 0017) is named by its label alone.
                  brand: sale.chargeLabel ? <span className="muted">Charge</span> : sale.brandName,
                  name: (
                    <>
                      {sale.chargeLabel ?? sale.varietyName}
                      {sale.variantLabel ? (
                        <span className="muted"> · {sale.variantLabel}</span>
                      ) : null}
                      {/* Goods let go for nothing (a comp, or given away at a count). */}
                      {!sale.chargeLabel && sale.lineTotalCents === 0 ? (
                        <span className="muted small"> · given away</span>
                      ) : null}
                      {sale.invoiceId && sale.invoiceNumber ? (
                        <span className="muted small">
                          {' · '}
                          <Link href={`/invoices/${sale.invoiceId}`}>{sale.invoiceNumber}</Link>
                        </span>
                      ) : null}
                    </>
                  ),
                  type: sale.chargeLabel ? <span className="muted">—</span> : sale.typeName,
                  size: (
                    <>
                      {sale.sizeLabel}
                      {!sale.chargeLabel &&
                      (isMeasured(sale.unitKind) || Number(sale.sizeAmount) > 1) ? (
                        <span className="muted">
                          {' '}
                          · {amountText(Number(sale.sizeAmount), sale, business)}
                        </span>
                      ) : null}
                    </>
                  ),
                  qty: sale.quantity,
                  price:
                    sale.priceUnit && typeof sale.pricePerUnitCents === 'number' ? (
                      <>
                        {formatCents(sale.pricePerUnitCents, business)}
                        <span className="muted"> per {unitSymbol(sale.priceUnit)}</span>
                      </>
                    ) : (
                      formatCents(sale.unitPriceCents, business)
                    ),
                  total: (
                    <>
                      {formatCents(sale.lineTotalCents, business)}
                      {sale.taxName && sale.taxCents > 0 ? (
                        <span className="muted small figure-note">
                          <span className="figure-note-dot"> · </span>
                          {/* With the tax in the price or on top of it, the
                              line is the revenue and the buyer paid both. */}
                          {`+ ${formatCents(sale.taxCents, business)} ${sale.taxName}`}
                        </span>
                      ) : null}
                      {invoiceLineDiscount(sale, business) ? (
                        <span className="muted small figure-note">
                          <span className="figure-note-dot"> · </span>
                          {invoiceLineDiscount(sale, business)}
                        </span>
                      ) : null}
                    </>
                  ),
                  ...(seesCost
                    ? {
                        cost:
                          sale.lineCostCents === null ? (
                            <span className="muted">—</span>
                          ) : (
                            formatCents(sale.lineCostCents, business)
                          ),
                        profit:
                          sale.lineCostCents === null ? (
                            <span className="muted">—</span>
                          ) : (
                            formatCents(sale.lineTotalCents - sale.lineCostCents, business)
                          ),
                      }
                    : {}),
                  // A charge is changed with its invoice, not on its own;
                  // either may come back (migration 0029).
                  actions: (
                    <div className="financial-row-actions">
                      <ReturnForm
                        today={today}
                        submissionKey={randomUUID()}
                        line={{
                          saleKind: 'bulk',
                          saleId: sale.id,
                          saleDate: date,
                          goods:
                            sale.chargeLabel ??
                            `${sale.varietyName}${sale.variantLabel ? ` · ${sale.variantLabel}` : ''} (${sale.sizeLabel})`,
                          quantity: sale.quantity,
                          totalCents: sale.lineTotalCents,
                          taxCents: sale.taxCents,
                          charge: Boolean(sale.chargeLabel),
                          returned: returned.get(`bulk:${sale.id}`) ?? NO_RETURNS,
                        }}
                      />
                      {/* A charge on an invoice is changed with its invoice. */}
                      {sale.chargeLabel && sale.invoiceId
                        ? null
                        : correctLink('bulk-sale', sale.id)}
                    </div>
                  ),
                },
              }))}
            />
          </section>
        ) : null}

        {day.returns.length > 0 ? (
          <section>
            <DataTable
              title="Returns"
              headingId="day-returns"
              caption={`Goods brought back on ${date}`}
              columns={RETURN_COLUMNS}
              empty="Nothing came back on this day."
              rows={day.returns.map((back) => ({
                key: String(back.id),
                foldLabel: back.goods,
                cells: {
                  goods: (
                    <>
                      {back.goods}
                      {back.buyerName ? (
                        <span className="muted small"> · {back.buyerName}</span>
                      ) : null}
                    </>
                  ),
                  sold: (
                    <Link href={`/days/${back.saleDate}`} className="small">
                      {formatShortDay(back.saleDate)}
                    </Link>
                  ),
                  qty: back.quantity,
                  refund: (
                    <>
                      {formatCents(back.refundCents + back.refundTaxCents, business)}
                      <span className="muted small">
                        {' '}
                        · {refundedHow(back, (cents) => formatCents(cents, business))}
                        {back.restock ? ', restocked' : ''}
                      </span>
                    </>
                  ),
                  reason: back.reason,
                  actions:
                    mayVoid && !locked ? (
                      <VoidReturnForm
                        id={back.id}
                        version={back.version}
                        businessDate={back.businessDate}
                        goods={back.goods}
                      />
                    ) : null,
                },
              }))}
            />
          </section>
        ) : null}

        <section>
          <DataTable
            title="Expenses"
            noun="expenses"
            headingId="day-expenses"
            action={
              locked ? null : (
                <FinancialAction
                  key={date}
                  trigger="Record expense"
                  title="Add an expense"
                  description={`Expense for ${formatDay(date)}.`}
                >
                  <ExpenseForm
                    businessDate={date}
                    submissionKey={keys.expense}
                    staff={staff}
                    payees={payees}
                    categories={categories}
                    disabled={locked}
                  />
                </FinancialAction>
              )
            }
            more={<Link href="/expenses">All expenses</Link>}
            caption={`Expenses recorded for ${formatDay(date)}`}
            columns={EXPENSE_COLUMNS}
            empty="No expenses recorded for this day."
            rows={day.expenses.map((expense) => ({
              key: String(expense.id),
              foldLabel: `${expense.categoryName}, ${formatCents(expense.amountCents, business)}`,
              anchorId: `expense-entry-${expense.id}`,
              cells: {
                category: expense.categoryName,
                paidTo: expense.payeeName ?? (seesPay ? expense.staffName : null) ?? (
                  <span className="muted">—</span>
                ),
                amount: formatCents(expense.amountCents, business),
                notes: expense.notes ?? <span className="muted">—</span>,
                // A salary expense is the owner's to correct, so nobody else
                // is offered a page that would only say so.
                actions: expense.paysStaff && !seesPay ? null : correctLink('expense', expense.id),
              },
            }))}
          />
        </section>

        {showCredit ? (
          <section>
            <DataTable
              title="Credit payments received"
              noun="payments"
              headingId="credit-payments"
              more={features.credit ? <Link href="/deferred">Credit ledger</Link> : null}
              caption={`Payments received against credit sales on ${date}`}
              columns={CREDIT_COLUMNS}
              empty="No credit payments received on this day."
              rows={day.deferredPayments.map((payment) => ({
                key: String(payment.id),
                foldLabel: `${payment.buyerName}, ${formatCents(payment.amountCents, business)}`,
                cells: {
                  buyer: payment.buyerName,
                  against: payment.varietyName,
                  amount: formatCents(payment.amountCents, business),
                  notes: payment.notes ?? <span className="muted">—</span>,
                  actions: correctLink('credit-payment', payment.id),
                },
              }))}
            />
          </section>
        ) : null}

        <section>
          <div className="table-wrap">
            <div className="panel-head">
              <h2 id="day-history" className="shortcut-target" tabIndex={-1}>
                History
              </h2>
            </div>
            {history.length === 0 ? (
              <p className="empty">Nothing has been recorded for this day yet.</p>
            ) : (
              <ol className={isCapped(history.length) ? 'history capped' : 'history'}>
                {history.map((entry) => (
                  <li key={entry.id}>
                    <time dateTime={entry.occurredAt.toISOString()}>
                      {shopTime(entry.occurredAt, business.timezone)}
                    </time>
                    <strong>{describeChange(entry.operation, entry.tableName)}</strong>
                    <span className="muted">
                      by {entry.actorName ?? 'a change made outside the dashboard'}
                    </span>
                    <span className="numeric">
                      {describeAmount(entry, (cents) => formatCents(cents, business))}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {isCapped(history.length) ? <RowsMore count={history.length} noun="changes" /> : null}
          </div>
        </section>
      </main>
    </AppShell>
  );
}
