import { randomUUID } from 'node:crypto';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { FinancialAction } from '@/components/financial-action';
import { RangePicker } from '@/components/range-picker';
import { Stat } from '@/components/stat';
import { requireCapability } from '@/lib/auth/current';
import { formatCents } from '@/lib/money';
import { formatDay, formatSpan } from '@/lib/reporting/days';
import { matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { listBillCategories } from '@/lib/revenue/bills';
import { MONEY_IN_LABELS, getMoneyInTotals, listMoneyIn } from '@/lib/revenue/money-in';
import { listPayees } from '@/lib/revenue/payees';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { MoneyInForm, VoidMoneyInForm } from './money-in-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Other money in' };

const COLUMNS: Column[] = [
  { key: 'date', header: 'Date', lead: true },
  { key: 'kind', header: 'Kind', slip: 'eyebrow' },
  { key: 'from', header: 'From or for', fold: true },
  { key: 'notes', header: 'Notes', slip: 'note' },
  { key: 'by', header: 'Recorded by', slip: 'meta', fold: true },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'entry', header: '', slip: 'actions', fold: true },
];

/**
 * Money that came in and is not a sale (migration 0044): what the owner put
 * in, money borrowed, a supplier's refund, anything else, and other income
 * such as rent received (migration 0054), the one kind counted as revenue.
 * An administrator's and the owner's page (money-in:write). Entries are
 * fixed once recorded; a wrong one is voided here and recorded again.
 */
export default async function MoneyInPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const user = await requireCapability('money-in:write', '/money-in');
  const business = await getBusinessSettings();
  const params = await searchParams;
  const today = await businessToday();
  const range = resolveRange(params, today);
  const shop = await currentShop();
  const [entries, totals, categories, payees] = await Promise.all([
    listMoneyIn(shop.id, range.from, range.to),
    getMoneyInTotals(shop.id, range.from, range.to),
    // A refund comes off a category a bill could be filed under: not pay,
    // and not one the app files into.
    listBillCategories(),
    listPayees(),
  ]);
  const presets = presetsFor(today);
  const money = (cents: number) => formatCents(cents, business);

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Other money in</h1>
            <p>
              Money that came into {shop.name} and is not a sale ·{' '}
              {formatSpan(range.from, range.to)}
            </p>
          </div>
          <div className="financial-heading-actions">
            <FinancialAction
              trigger="Record money in"
              title="Record money in"
              anchor="record-money-in"
              description="For money that is not a sale. Only other income, such as rent received, fees or commissions, counts as revenue."
            >
              <MoneyInForm
                submissionKey={randomUUID()}
                categories={categories}
                payees={payees}
                today={today}
              />
            </FinancialAction>
          </div>
        </header>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        <RangePicker
          action="/money-in"
          label="Money in range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
        />

        <section className="stats" aria-label="Money in for the selected range">
          <Stat label="Put in by the owner" cents={totals.capitalCents} />
          <Stat label="Borrowed" cents={totals.borrowedCents} />
          <Stat
            label="Supplier refunds"
            cents={totals.refundCents}
            note="taken off their category’s cost"
          />
          <Stat label="Other" cents={totals.otherCents} />
          {totals.incomeCents !== 0 ? (
            <Stat label="Other income" cents={totals.incomeCents} note="counted as revenue" />
          ) : null}
        </section>

        <section>
          <DataTable
            cardsUntil="tablet"
            title="Entries"
            noun="entries"
            action={<span className="muted small">Newest first</span>}
            caption="Money in that is not a sale, in this shop and range, newest first"
            columns={COLUMNS}
            empty="Nothing recorded in this range."
            rows={entries.map((entry) => ({
              key: String(entry.id),
              foldLabel: `${MONEY_IN_LABELS[entry.kind]}, ${formatDay(entry.businessDate)}`,
              quiet: entry.voided,
              cells: {
                date: <span className="nowrap">{formatDay(entry.businessDate)}</span>,
                kind: MONEY_IN_LABELS[entry.kind],
                from:
                  entry.kind === 'refund' ? (
                    `${entry.supplier} · ${entry.category}`
                  ) : (
                    <span className="muted">—</span>
                  ),
                notes: entry.voided ? (
                  <span className="muted">Voided: {entry.voidReason}</span>
                ) : (
                  (entry.notes ?? <span className="muted">—</span>)
                ),
                by: entry.recordedBy ?? <span className="muted">—</span>,
                amount: entry.voided ? <s>{money(entry.amountCents)}</s> : money(entry.amountCents),
                entry: entry.voided ? null : (
                  <VoidMoneyInForm id={entry.id} version={entry.version} />
                ),
              },
            }))}
          />
        </section>
      </main>
    </AppShell>
  );
}
