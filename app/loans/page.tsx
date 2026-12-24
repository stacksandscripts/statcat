import { getFeatures, requireFeature } from '@/lib/features';
import { FinancialAction } from '@/components/financial-action';
import { getBusinessSettings } from '@/lib/settings/business';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { Day } from '@/components/day';
import { CorrectionNotice } from '@/components/correction-notice';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { correctionPath } from '@/lib/corrections/kinds';
import { formatCents, type MoneyFormat } from '@/lib/money';
import { businessToday } from '@/lib/reporting/today';
import { listBuyers } from '@/lib/revenue/buyers';
import { getCashLoans, getLoanTotals, getRecentRepayments } from '@/lib/revenue/loans';
import { currentShop } from '@/lib/shops/current';
import { LendForm, RepaymentForm, WriteOffLoanForm } from './loan-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Loans' };

const OPEN_COLUMNS: Column[] = [
  { key: 'borrower', header: 'Borrower', lead: true },
  { key: 'out', header: 'Lent', className: 'loan-date', fold: true },
  { key: 'due', header: 'Due' },
  { key: 'total', header: 'To repay', numeric: true, className: 'loan-terms', fold: true },
  { key: 'repaid', header: 'Repaid', numeric: true, fold: true },
  { key: 'outstanding', header: 'Outstanding', numeric: true },
  { key: 'manage', header: 'Actions', className: 'financial-actions-cell', fold: true },
];

const REPAYMENT_COLUMNS: Column[] = [
  { key: 'borrower', header: 'Borrower', lead: true },
  { key: 'date', header: 'Date' },
  { key: 'amount', header: 'Repaid', numeric: true, slip: 'figure' },
  { key: 'interest', header: 'Of which interest', numeric: true, slip: 'meta', fold: true },
  { key: 'actions', header: '', fold: true },
];

const CLOSED_COLUMNS: Column[] = [
  { key: 'borrower', header: 'Borrower', lead: true },
  { key: 'out', header: 'Lent' },
  { key: 'principal', header: 'Amount lent', numeric: true, slip: 'figure' },
  { key: 'interest', header: 'Interest received', numeric: true, slip: 'meta', fold: true },
  { key: 'loss', header: 'Bad debt', numeric: true, slip: 'meta', fold: true },
  { key: 'reason', header: 'Note', fold: true },
];

/** "$500.00 + $50.00 interest", or just the amount when none was agreed. */
function terms(loan: { principalCents: number; interestCents: number }, business: MoneyFormat) {
  return loan.interestCents > 0
    ? `${formatCents(loan.principalCents, business)} + ${formatCents(loan.interestCents, business)} interest`
    : formatCents(loan.principalCents, business);
}

export default async function LoansPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; entry?: string }>;
}) {
  const business = await getBusinessSettings();
  const arrived = await searchParams;
  const user = await requireCapability('loans:manage', '/loans');
  await requireFeature('loans');
  const features = await getFeatures();
  const shopId = (await currentShop()).id;
  const today = await businessToday();

  const [totals, open, repaid, writtenOff, repayments, borrowers] = await Promise.all([
    getLoanTotals(shopId, today),
    getCashLoans(shopId, 'open', today),
    getCashLoans(shopId, 'repaid', today),
    getCashLoans(shopId, 'written_off', today),
    getRecentRepayments(shopId),
    listBuyers(shopId),
  ]);
  const correcting = can(user, 'revenue:correct');
  const closed = [...repaid, ...writtenOff].sort((a, b) =>
    a.businessDate < b.businessDate ? 1 : -1,
  );

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Trade</p>
            <h1>Loans</h1>
            <p>Review cash lent, balances, and repayments.</p>
          </div>
          <div className="financial-heading-actions">
            <FinancialAction
              trigger="New loan"
              title="Lend cash"
              description="Record the borrower and agreed terms. Only interest received counts as revenue."
            >
              <LendForm
                submissionKey={randomUUID()}
                today={today}
                borrowers={borrowers}
                buyersPage={features.credit ? 'credit' : 'lists'}
              />
            </FinancialAction>
          </div>
        </header>

        <CorrectionNotice done={arrived.done} entry={arrived.entry} />

        <section className="stats" aria-label="Loan totals">
          <Stat label="Outstanding" cents={totals.outstandingCents} lead />
          <Stat
            label="Cash out on loan"
            cents={totals.principalOutCents}
            note="lent and not yet back"
          />
          <Stat
            label="Overdue"
            cents={totals.overdueCents}
            note={totals.overdueCents > 0 ? 'past the agreed date' : 'nothing past its date'}
            late
          />
          <Stat
            label="Interest received"
            cents={totals.interestReceivedCents}
            note="counted as revenue"
          />
          <Stat
            label="Bad debt"
            cents={totals.badDebtCents}
            note={totals.badDebtCents > 0 ? 'counted as an expense' : 'none'}
          />
        </section>

        <section>
          <DataTable
            cardsUntil="tablet"
            title="Open loans"
            noun="loans"
            action={<span className="muted small">Oldest first</span>}
            caption="Cash loans with money still to come back"
            columns={OPEN_COLUMNS}
            empty="No money is out on loan."
            rows={open.map((loan) => {
              const overdue = loan.dueDate !== null && loan.dueDate < today;
              return {
                key: String(loan.id),
                cells: {
                  borrower: loan.buyerName,
                  out: (
                    <span className="nowrap">
                      <Day date={loan.businessDate} today={today} />
                      <span className="muted"> · {loan.ageDays}d</span>
                    </span>
                  ),
                  due:
                    loan.dueDate === null ? (
                      <span className="muted">—</span>
                    ) : overdue ? (
                      <span className="badge is-critical">
                        <Day date={loan.dueDate} today={today} />
                      </span>
                    ) : (
                      <Day date={loan.dueDate} today={today} />
                    ),
                  total: terms(loan, business),
                  repaid:
                    loan.repaidCents === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      formatCents(loan.repaidCents, business)
                    ),
                  outstanding: formatCents(loan.outstandingCents, business),
                  manage: (
                    <div className="financial-row-actions">
                      <RepaymentForm
                        loanId={loan.id}
                        submissionKey={randomUUID()}
                        today={today}
                        borrower={loan.buyerName}
                        context={`Loan dated ${loan.businessDate} · ${formatCents(loan.outstandingCents, business)} outstanding. Record only money actually received.`}
                      />
                      <div className="financial-maintenance">
                        <FinancialAction
                          trigger="Manage loan"
                          title={`Manage loan to ${loan.buyerName}`}
                          description={`Loan dated ${loan.businessDate} · ${formatCents(loan.outstandingCents, business)} outstanding`}
                        >
                          <div className="stack">
                            {correcting ? (
                              <Link href={correctionPath('cash-loan', loan.id)} className="small">
                                Correct or void
                              </Link>
                            ) : null}
                            <WriteOffLoanForm
                              id={loan.id}
                              version={loan.version}
                              borrower={loan.buyerName}
                              lossCents={Math.max(0, loan.principalCents - loan.repaidCents)}
                            />
                          </div>
                        </FinancialAction>
                      </div>
                    </div>
                  ),
                },
              };
            })}
            footer={{
              borrower: 'Total',
              outstanding: formatCents(totals.outstandingCents, business),
            }}
          />
        </section>

        {repayments.length > 0 ? (
          <section>
            <DataTable
              title="Recent repayments"
              noun="repayments"
              action={<span className="muted small">Newest first</span>}
              caption="The latest repayments, with the part of each that was interest"
              columns={REPAYMENT_COLUMNS}
              rows={repayments.map((repayment) => ({
                key: String(repayment.id),
                cells: {
                  borrower: repayment.buyerName,
                  date: <Day date={repayment.businessDate} today={today} />,
                  amount: formatCents(repayment.amountCents, business),
                  interest:
                    repayment.interestCents === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      formatCents(repayment.interestCents, business)
                    ),
                  actions: correcting ? (
                    <Link href={correctionPath('loan-repayment', repayment.id)} className="small">
                      Correct or void
                    </Link>
                  ) : null,
                },
              }))}
            />
          </section>
        ) : null}

        {closed.length > 0 ? (
          <section>
            <DataTable
              title="Closed loans"
              noun="loans"
              action={<span className="muted small">Repaid or written off</span>}
              caption="Loans paid back in full or given up on"
              columns={CLOSED_COLUMNS}
              rows={closed.map((loan) => ({
                key: String(loan.id),
                quiet: true,
                cells: {
                  borrower: loan.buyerName,
                  out: <Day date={loan.businessDate} today={today} />,
                  principal: formatCents(loan.principalCents, business),
                  interest:
                    loan.interestReceivedCents === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      formatCents(loan.interestReceivedCents, business)
                    ),
                  loss:
                    loan.badDebtCents === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      formatCents(loan.badDebtCents, business)
                    ),
                  reason: loan.writtenOffAt ? (
                    `Written off: ${loan.writeOffReason ?? ''}`
                  ) : (
                    <span className="muted">Repaid</span>
                  ),
                },
              }))}
            />
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
