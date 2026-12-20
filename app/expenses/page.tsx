import { randomUUID } from 'node:crypto';
import { getBusinessSettings } from '@/lib/settings/business';
import Link from 'next/link';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { getPayByPerson, listStaff } from '@/lib/revenue/staff';
import { getPaidByPayee, listPayees } from '@/lib/revenue/payees';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { axisLabel, bucketName, formatDay, formatShortDay, formatSpan } from '@/lib/reporting/days';
import { isGrouping, type Grouping } from '@/lib/reporting/queries';
import {
  getCategoryBreakdown,
  getCategoryTrend,
  getExpenseEntries,
  getExpenseSummary,
} from '@/lib/reporting/expenses';
import {
  daysInRange,
  matchingPresets,
  presetsFor,
  resolveRange,
  spendGroupingForSpan,
} from '@/lib/reporting/range';
import { RangePicker } from '@/components/range-picker';
import { businessToday } from '@/lib/reporting/today';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { FinancialAction } from '@/components/financial-action';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { ExpenseTrend } from './expense-trend';
import { QuickExpenseForm } from './quick-expense';
import { currentShop } from '@/lib/shops/current';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Expenses' };

const PAGE_SIZE = 25;

const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
  { value: 'quarter', label: 'Quarterly' },
  { value: 'year', label: 'Yearly' },
];

const CATEGORY_COLUMNS: Column[] = [
  { key: 'category', header: 'Category', lead: true },
  { key: 'amount', header: 'Spend', numeric: true, slip: 'figure' },
  { key: 'share', header: 'Share', numeric: true, slip: 'meta' },
  { key: 'count', header: 'Entries', numeric: true, slip: 'meta' },
  { key: 'bar', header: '', className: 'bar-cell' },
];

/**
 * Who each expense paid: its payee, for anyone (migration 0033), or for
 * salary the person, which only the owner sees (migration 0032).
 */
const ENTRY_COLUMNS: Column[] = [
  { key: 'date', header: 'Date', lead: true },
  { key: 'category', header: 'Category', slip: 'plain' },
  { key: 'paidTo', header: 'Paid to' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'notes', header: 'Notes', slip: 'note' },
  { key: 'entry', header: '' },
];

const PAYEE_COLUMNS: Column[] = [
  { key: 'payee', header: 'Payee', lead: true },
  { key: 'payments', header: 'Payments', numeric: true },
  { key: 'amount', header: 'Paid', numeric: true },
];

const PAY_COLUMNS: Column[] = [
  { key: 'person', header: 'Person', lead: true },
  { key: 'payments', header: 'Payments', numeric: true },
  { key: 'amount', header: 'Paid', numeric: true },
];

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    group?: string;
    category?: string;
    page?: string;
  }>;
}) {
  const business = await getBusinessSettings();
  const user = await requireCapability('revenue:read', '/expenses');

  const params = await searchParams;
  const today = await businessToday();
  const range = resolveRange(params, today);
  const grouping: Grouping =
    params.group && isGrouping(params.group)
      ? params.group
      : spendGroupingForSpan(daysInRange(range.from, range.to));
  const shopId = (await currentShop()).id;

  const selectedCategory = Number(params.category);
  const categoryFilter =
    Number.isSafeInteger(selectedCategory) && selectedCategory > 0 ? selectedCategory : null;

  // Who was paid what is the owner's alone (migration 0032). Not even asked
  // for on anyone else's page.
  const seesPay = can(user, 'pay:read');
  const [summary, categories, trend, allCategories, staff, pay, payees, byPayee] =
    await Promise.all([
      getExpenseSummary(shopId, range.from, range.to, grouping),
      getCategoryBreakdown(shopId, range.from, range.to),
      getCategoryTrend(shopId, range.from, range.to, grouping),
      listExpenseCategories(),
      listStaff(shopId),
      seesPay ? getPayByPerson(shopId, range.from, range.to) : Promise.resolve([]),
      listPayees(),
      getPaidByPayee(shopId, range.from, range.to),
    ]);
  const payTotal = pay.reduce((sum, row) => sum + row.amountCents, 0);
  const byPayeeTotal = byPayee.reduce((sum, row) => sum + row.amountCents, 0);

  const largestShare = categories[0]?.amountCents ?? 0;
  const filtered = categories.find((category) => category.categoryId === categoryFilter);
  const ledgerCategories = new Map(allCategories.map(({ id, name }) => [id, name]));
  for (const category of categories) {
    ledgerCategories.set(category.categoryId, category.categoryName);
  }
  if (categoryFilter !== null && !ledgerCategories.has(categoryFilter)) {
    ledgerCategories.set(categoryFilter, 'Unavailable category');
  }
  const categoryName = categoryFilter === null ? null : ledgerCategories.get(categoryFilter);
  const entryCount = categoryFilter === null ? summary.entryCount : (filtered?.entryCount ?? 0);
  const pageCount = Math.max(1, Math.ceil(entryCount / PAGE_SIZE));
  const requestedPage = Number(params.page);
  const pageNumber =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? Math.min(requestedPage, pageCount)
      : 1;
  const offset = (pageNumber - 1) * PAGE_SIZE;
  const entries = await getExpenseEntries(
    shopId,
    range.from,
    range.to,
    categoryFilter,
    PAGE_SIZE,
    offset,
  );
  const presets = presetsFor(today);
  const categoryQuery = categoryFilter === null ? '' : `&category=${categoryFilter}`;
  const rangeHref = (from: string, to: string) =>
    `/expenses?from=${from}&to=${to}&group=${grouping}`;
  const base = rangeHref(range.from, range.to);
  const pageHref = (page: number) =>
    `${base}${categoryQuery}${page > 1 ? `&page=${page}` : ''}#expense-entries`;
  const pagination = (label: string) => (
    <nav className="expense-pagination" aria-label={label}>
      {pageNumber > 1 ? (
        <Link href={pageHref(pageNumber - 1)} prefetch={false} className="button secondary">
          Previous page
        </Link>
      ) : null}
      <span className="muted small">
        Page {pageNumber} of {pageCount}
      </span>
      {pageNumber < pageCount ? (
        <Link href={pageHref(pageNumber + 1)} prefetch={false} className="button secondary">
          Next page
        </Link>
      ) : null}
    </nav>
  );

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Expenses</h1>
            <p>{formatSpan(range.from, range.to)}</p>
          </div>
          <div className="head-actions">
            <FinancialAction
              trigger="Record expense"
              title="Record an expense"
              description="Choose a category, then who was paid."
              anchor="record-expense"
            >
              <QuickExpenseForm
                submissionKey={randomUUID()}
                categories={allCategories}
                staff={staff}
                payees={payees}
                defaultDate={today}
              />
            </FinancialAction>
            <a
              href={`/api/expenses/export?from=${range.from}&to=${range.to}${categoryQuery}`}
              className="button secondary"
              download
            >
              Export CSV
            </a>
          </div>
        </div>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        <RangePicker
          action="/expenses"
          label="Expense range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
          grouping={{ value: grouping, options: GROUPINGS }}
          {...(categoryFilter === null ? {} : { keep: { category: String(categoryFilter) } })}
        />

        <section className="stats" aria-label="Expense totals">
          <Stat label="Total spend" cents={summary.totalCents} lead />
          <Stat
            label={`Average per ${grouping}`}
            cents={summary.averagePerPeriodCents}
            note="periods with spend"
          />
          <Stat label="Entries" value={summary.entryCount.toLocaleString()} />
          <Stat
            label="Largest single"
            cents={summary.largest?.amountCents ?? 0}
            note={
              summary.largest
                ? `${summary.largest.categoryName} · ${formatShortDay(summary.largest.businessDate)}`
                : undefined
            }
          />
        </section>

        <section>
          <div className="panel">
            <div className="panel-head">
              <h2>Spend over time</h2>
              <span className="small muted">One bar per {grouping}</span>
            </div>
            <div className="panel-body">
              <ExpenseTrend
                data={trend.map((p) => ({
                  label: axisLabel(p.bucketStart, grouping),
                  title: bucketName(p.bucketStart, grouping),
                  total: p.totalCents,
                }))}
              />
            </div>
          </div>
        </section>

        <section>
          <DataTable
            title="Where it goes"
            noun="categories"
            caption={`Expenses by category between ${range.from} and ${range.to}`}
            columns={CATEGORY_COLUMNS}
            empty="No expenses recorded in this range."
            rows={categories.map((category) => ({
              key: category.categoryName,
              cells: {
                category: (
                  <Link href={`${base}&category=${category.categoryId}#expense-entries`}>
                    {category.categoryName}
                  </Link>
                ),
                amount: formatCents(category.amountCents, business),
                share: `${Math.round(category.share * 100)}%`,
                count: category.entryCount,
                bar: (
                  <span className="bar-track" aria-hidden="true">
                    <span
                      className="bar"
                      style={{
                        width: `${largestShare === 0 ? 0 : (category.amountCents / largestShare) * 100}%`,
                      }}
                    />
                  </span>
                ),
              },
            }))}
            footer={{
              category: 'Total',
              amount: formatCents(summary.totalCents, business),
              count: summary.entryCount,
            }}
          />
        </section>

        <section className="expense-breakdowns" aria-label="Payments by recipient">
          <div>
            <DataTable
              title="Paid by payee"
              noun="payees"
              action={<span className="muted small">Excluding salary</span>}
              caption={`Expenses other than salary paid to each payee between ${range.from} and ${range.to}`}
              columns={PAYEE_COLUMNS}
              empty="No expenses other than salary in this range."
              rows={byPayee.map((row) => ({
                key: String(row.payeeId ?? 'unnamed'),
                quiet: row.payeeId === null,
                cells: {
                  payee: row.name ?? <span className="muted">No payee recorded</span>,
                  payments: row.payments,
                  amount: formatCents(row.amountCents, business),
                },
              }))}
              {...(byPayee.length > 0
                ? { footer: { payee: 'Total', amount: formatCents(byPayeeTotal, business) } }
                : {})}
            />
          </div>

          {seesPay ? (
            <div>
              <DataTable
                title="Pay by person"
                noun="people"
                action={<span className="muted small">Only you can see this</span>}
                caption={`Salary paid to each person between ${range.from} and ${range.to}`}
                columns={PAY_COLUMNS}
                empty="No salary recorded in this range."
                rows={pay.map((row) => ({
                  key: String(row.staffId ?? 'unnamed'),
                  quiet: row.staffId === null,
                  cells: {
                    person: row.name ?? <span className="muted">Not recorded yet</span>,
                    payments: row.payments,
                    amount: formatCents(row.amountCents, business),
                  },
                }))}
                {...(pay.length > 0
                  ? { footer: { person: 'Total', amount: formatCents(payTotal, business) } }
                  : {})}
              />
            </div>
          ) : null}
        </section>

        <section className="expense-ledger" aria-label="Expense ledger">
          <DataTable
            title={categoryName ? `${categoryName} entries` : 'Every entry'}
            noun="entries"
            action={
              <form
                id="expense-entries"
                method="get"
                action="/expenses#expense-entries"
                className="shortcut-target expense-category-filter"
                tabIndex={-1}
                aria-label="Filter expense entries"
                key={`${base}${categoryQuery}`}
              >
                <input type="hidden" name="from" value={range.from} />
                <input type="hidden" name="to" value={range.to} />
                <input type="hidden" name="group" value={grouping} />
                <div className="field">
                  <label htmlFor="expense-ledger-category">Entry category</label>
                  <select
                    id="expense-ledger-category"
                    name="category"
                    defaultValue={categoryFilter ?? ''}
                  >
                    <option value="">All categories</option>
                    {Array.from(ledgerCategories, ([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="secondary">
                  Filter entries
                </button>
              </form>
            }
            cardsUntil="tablet"
            caption={`Individual expense entries between ${range.from} and ${range.to}`}
            columns={ENTRY_COLUMNS}
            empty={
              categoryFilter === null
                ? 'No expenses recorded in this range.'
                : 'No expenses match this category in the selected range.'
            }
            rows={entries.map((entry) => ({
              key: String(entry.id),
              cells: {
                date: (
                  <Link href={`/days/${entry.businessDate}`}>
                    <time dateTime={entry.businessDate}>{formatDay(entry.businessDate)}</time>
                  </Link>
                ),
                category: entry.categoryName,
                paidTo: entry.payeeName ?? (seesPay ? entry.staffName : null) ?? (
                  <span className="muted">—</span>
                ),
                amount: formatCents(entry.amountCents, business),
                notes: entry.notes ?? <span className="muted">—</span>,
                entry: (
                  // Native fragment navigation keeps the row highlighted with :target.
                  <a
                    href={`/days/${entry.businessDate}#expense-entry-${entry.id}`}
                    className="small"
                  >
                    View entry
                  </a>
                ),
              },
            }))}
          />
          <div className="expense-ledger-toolbar">
            <div className="expense-ledger-status">
              <p className="muted small">
                {entries.length > 0
                  ? `Showing ${(offset + 1).toLocaleString()}–${(offset + entries.length).toLocaleString()} of ${entryCount.toLocaleString()} entries`
                  : 'No matching entries'}
                {' · Newest first'}
              </p>
              {categoryFilter !== null ? (
                <Link href={`${base}#expense-entries`} className="small">
                  Clear filter
                </Link>
              ) : null}
            </div>
            {pageCount > 1 ? pagination('Expense pages') : null}
          </div>
        </section>
      </main>
    </AppShell>
  );
}
