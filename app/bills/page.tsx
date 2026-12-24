import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { FinancialAction } from '@/components/financial-action';
import { Stat } from '@/components/stat';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { formatCents } from '@/lib/money';
import {
  AGE_BUCKETS,
  ageBucket,
  getBillsOwed,
  listBillCategories,
  listSupplierBills,
  listSuppliersOwed,
} from '@/lib/revenue/bills';
import { listPayees } from '@/lib/revenue/payees';
import {
  BILL_CYCLE_LABELS,
  dueBills,
  listBillSchedules,
  nextPeriod,
  type BillSchedule,
} from '@/lib/revenue/bill-schedules';
import { addDays } from '@/lib/reporting/range';
import { formatDay } from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { BillForm, PaySupplierForm } from './bill-forms';
import {
  AddAllDueButton,
  AddDueBillForm,
  EditScheduleForm,
  NewScheduleForm,
  PauseScheduleButton,
  SkipDueBillForm,
  SkippedPeriodsButton,
} from './schedule-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Bills' };

const COLUMNS: Column[] = [
  { key: 'supplier', header: 'Supplier', lead: true, opens: true },
  { key: 'reference', header: 'Bill number' },
  { key: 'category', header: 'For', slip: 'eyebrow' },
  { key: 'date', header: 'Dated' },
  { key: 'due', header: 'Due' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'open', header: 'Left to pay', numeric: true },
];

const DUE_COLUMNS: Column[] = [
  { key: 'payee', header: 'From', lead: true },
  { key: 'category', header: 'For' },
  { key: 'date', header: 'Bill date' },
  { key: 'due', header: 'Due' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'actions', header: 'Actions' },
];

const SCHEDULE_COLUMNS: Column[] = [
  { key: 'payee', header: 'From', lead: true },
  { key: 'category', header: 'For' },
  { key: 'cycle', header: 'How often' },
  { key: 'amount', header: 'Usual amount', numeric: true },
  { key: 'next', header: 'Next bill' },
  { key: 'state', header: 'Status' },
  { key: 'actions', header: 'Actions' },
];

/**
 * A schedule's state: paused (and since when), ended, taken automatically, or
 * running. A badge, so it reads at a glance in a row and on a phone's card.
 */
function ScheduleState({ schedule, next }: { schedule: BillSchedule; next: string | null }) {
  if (schedule.pausedOn) {
    return (
      <span className="schedule-state">
        <span className="badge is-warn">Paused</span>
        <span className="muted small nowrap table-only">since {formatDay(schedule.pausedOn)}</span>
      </span>
    );
  }
  if (next === null) return <span className="badge">Ended</span>;
  return schedule.paidAutomatically ? (
    <span className="badge is-good">Paid automatically</span>
  ) : (
    <span className="badge is-good">Running</span>
  );
}

/** How a bill stands against today, in words. */
function dueText(dueDate: string, today: string): string {
  const days = Math.round((Date.parse(dueDate) - Date.parse(today)) / 86_400_000);
  if (days === 0) return 'Due today';
  if (days > 0) return days === 1 ? 'Due tomorrow' : `Due in ${days} days`;
  return days === -1 ? '1 day late' : `${-days} days late`;
}

/**
 * What the shop owes its suppliers (migration 0032): bills still to pay,
 * soonest due first, with how late what is owed is; or the bills paid.
 * Paying a bill records an expense on the day the money went out.
 */
export default async function BillsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string }>;
}) {
  const user = await requireCapability('revenue:read', '/bills');
  const params = await searchParams;
  const show = params.show === 'paid' ? 'paid' : params.show === 'repeating' ? 'repeating' : 'open';
  const business = await getBusinessSettings();
  const shop = await currentShop();
  const today = await businessToday();
  const [bills, owed, categories, payees, suppliers, schedules] = await Promise.all([
    show === 'repeating' ? Promise.resolve([]) : listSupplierBills(shop.id, show),
    getBillsOwed(shop.id, today),
    listBillCategories(),
    listPayees(),
    listSuppliersOwed(shop.id),
    listBillSchedules(shop.id),
  ]);
  const money = (cents: number) => formatCents(cents, business);
  const canRecord = can(user, 'revenue:write');
  const canSchedule = can(user, 'bills:schedule');
  const canVoid = can(user, 'revenue:void');
  const due = canRecord ? dueBills(schedules, today) : [];
  const known = due.filter((bill) => bill.amountCents !== null).length;
  const dueKnownCents = due.reduce((sum, bill) => sum + (bill.amountCents ?? 0), 0);

  // A schedule being changed keeps its category and payee on offer, even one
  // retired or untagged since, so saving it unchanged changes neither.
  const formLists = (schedule: BillSchedule) => ({
    categories: categories.some((category) => category.id === schedule.categoryId)
      ? categories
      : [
          ...categories,
          { id: schedule.categoryId, name: schedule.category, paysStaff: false as const },
        ],
    payees: payees.some(
      (payee) => payee.id === schedule.payeeId && payee.categoryIds.includes(schedule.categoryId),
    )
      ? payees
      : [
          ...payees.filter((payee) => payee.id !== schedule.payeeId),
          {
            id: schedule.payeeId,
            name: schedule.payee,
            categoryIds: [
              ...(payees.find((payee) => payee.id === schedule.payeeId)?.categoryIds ?? []),
              schedule.categoryId,
            ],
          },
        ],
  });

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Trade</p>
            <h1>Bills</h1>
            <p>What {shop.name} owes its suppliers, and when it is due.</p>
          </div>
          {can(user, 'revenue:write') ? (
            <div className="financial-heading-actions">
              <FinancialAction
                trigger="Record bill"
                title="Record a bill"
                anchor="new-bill"
                description="A bill is owed, not spent: paying it records an expense on the day the money goes out."
              >
                <BillForm
                  submissionKey={randomUUID()}
                  categories={categories}
                  payees={payees}
                  today={today}
                  defaultDue={addDays(today, 30)}
                />
              </FinancialAction>
              {suppliers.length > 0 ? (
                <FinancialAction
                  trigger="Pay supplier"
                  title="Pay a supplier"
                  anchor="pay-supplier"
                  description="Pay toward what a supplier is owed. It settles their oldest bills first, and each part is an expense on the day you pay."
                >
                  <PaySupplierForm
                    suppliers={suppliers}
                    today={today}
                    submissionKey={randomUUID()}
                  />
                </FinancialAction>
              ) : null}
            </div>
          ) : null}
        </header>

        <section className="stats" aria-label="Bill totals">
          <Stat
            label="Owed"
            cents={owed.owedCents}
            note={`on ${owed.bills} ${owed.bills === 1 ? 'bill' : 'bills'}`}
            lead
          />
          <Stat label="Late" cents={owed.overdueCents} note="past the day it was due" late />
          <Stat label="Due this week" cents={owed.dueSoonCents} note="today or the next 7 days" />
        </section>

        {owed.owedCents > 0 ? (
          <section className="panel" aria-labelledby="bills-ageing">
            <div className="panel-head">
              <h2 id="bills-ageing">Owed by age</h2>
              <span className="muted small">Days past each bill’s due date</span>
            </div>
            <div className="panel-body">
              <dl className="invoice-ageing">
                {AGE_BUCKETS.map((bucket) => (
                  <div
                    key={bucket.key}
                    className={
                      owed.byAge[bucket.key] > 0 && bucket.key !== 'notDue' ? 'is-late' : undefined
                    }
                  >
                    <dt>{bucket.label}</dt>
                    <dd>{money(owed.byAge[bucket.key])}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        ) : null}

        {due.length > 0 ? (
          <section className="bills-due" aria-label="Repeating bills due">
            <DataTable
              cardsUntil="tablet"
              slips={false}
              title="Repeating bills due"
              noun="bills"
              caption="Periods of repeating bills that have come due in this shop and are not yet added, oldest first"
              columns={DUE_COLUMNS}
              action={
                <div className="bills-due-head">
                  <span className="muted small">
                    {due.length} to add or skip
                    {dueKnownCents > 0 ? ` · ${money(dueKnownCents)}` : ''}
                  </span>
                  {known > 1 ? <AddAllDueButton count={known} /> : null}
                </div>
              }
              rows={due.map((bill) => {
                const values = {
                  scheduleId: bill.scheduleId,
                  payee: bill.payee,
                  periodDate: bill.periodDate,
                  periodLabel: formatDay(bill.periodDate),
                  dueDate: bill.dueDate,
                  dueLabel: formatDay(bill.dueDate),
                  amountCents: bill.amountCents,
                  paidAutomatically: bill.paidAutomatically,
                };
                return {
                  key: `${bill.scheduleId}-${bill.periodDate}`,
                  cells: {
                    payee: bill.payee,
                    category: <span className="nowrap">{bill.category}</span>,
                    date: <span className="nowrap">{formatDay(bill.periodDate)}</span>,
                    due: (
                      <span className="nowrap">
                        <span className="card-prefix">Due </span>
                        {formatDay(bill.dueDate)}
                      </span>
                    ),
                    amount:
                      bill.amountCents === null ? (
                        <span className="muted">Varies</span>
                      ) : (
                        money(bill.amountCents)
                      ),
                    actions: (
                      <div className="bill-due-actions">
                        <AddDueBillForm bill={values} submissionKey={randomUUID()} />
                        <SkipDueBillForm bill={values} />
                      </div>
                    ),
                  },
                };
              })}
            />
          </section>
        ) : null}

        <div className="bills-list">
          <nav className="segmented" aria-label="Which bills">
            <Link href="/bills" aria-current={show === 'open' ? 'true' : undefined}>
              To pay
            </Link>
            <Link href="/bills?show=paid" aria-current={show === 'paid' ? 'true' : undefined}>
              Paid
            </Link>
            <Link
              href="/bills?show=repeating"
              aria-current={show === 'repeating' ? 'true' : undefined}
            >
              Repeating
            </Link>
          </nav>

          {show === 'repeating' ? (
            <section className="bills-schedules">
              <DataTable
                cardsUntil="tablet"
                slips={false}
                title="Repeating bills"
                noun="bills"
                caption="Bills that come round again in this shop: rent, utilities, subscriptions and regular charges"
                columns={SCHEDULE_COLUMNS}
                empty="No repeating bills yet. Set one up for rent, a utility or a subscription, and each bill is listed here as it comes due."
                action={
                  canSchedule ? (
                    <FinancialAction
                      trigger="Add repeating bill"
                      title="Set up a repeating bill"
                      anchor="new-schedule"
                      description="Each bill is listed as due when its day comes, for anyone who records bills to add or skip. Nothing is owed until it is added."
                    >
                      <NewScheduleForm
                        submissionKey={randomUUID()}
                        categories={categories}
                        payees={payees}
                        today={today}
                      />
                    </FinancialAction>
                  ) : (
                    <span className="muted small">Set up by an administrator or the owner</span>
                  )
                }
                rows={schedules.map((schedule) => {
                  const next = nextPeriod(schedule, today, schedule.taken);
                  const label = `${schedule.payee}, ${schedule.category}`;
                  const lists = formLists(schedule);
                  return {
                    key: String(schedule.id),
                    quiet: schedule.pausedOn !== null || next === null,
                    cells: {
                      payee: schedule.payee,
                      category: <span className="nowrap">{schedule.category}</span>,
                      cycle: BILL_CYCLE_LABELS[schedule.cycle],
                      amount:
                        schedule.amountCents === null ? (
                          <span className="muted">Varies</span>
                        ) : (
                          money(schedule.amountCents)
                        ),
                      next:
                        next === null || schedule.pausedOn ? (
                          <span className="muted">
                            <span className="table-only">—</span>
                            <span className="card-prefix">
                              {schedule.pausedOn
                                ? `Paused since ${formatDay(schedule.pausedOn)}`
                                : 'No more bills to come'}
                            </span>
                          </span>
                        ) : (
                          <span className="nowrap">
                            <span className="card-prefix">Next bill </span>
                            {formatDay(next)}
                          </span>
                        ),
                      state: <ScheduleState schedule={schedule} next={next} />,
                      actions: canSchedule ? (
                        <div className="bill-due-actions">
                          <EditScheduleForm
                            submissionKey={randomUUID()}
                            categories={lists.categories}
                            payees={lists.payees}
                            today={today}
                            label={label}
                            values={{
                              id: schedule.id,
                              version: schedule.version,
                              categoryId: schedule.categoryId,
                              payeeId: schedule.payeeId,
                              cycle: schedule.cycle,
                              firstDate: schedule.firstDate,
                              endsOn: schedule.endsOn,
                              dueDays: schedule.dueDays,
                              amountCents: schedule.amountCents,
                              paidAutomatically: schedule.paidAutomatically,
                              notes: schedule.notes,
                              used: schedule.used,
                            }}
                          />
                          {canVoid && schedule.skipped.length > 0 ? (
                            <SkippedPeriodsButton
                              scheduleId={schedule.id}
                              label={label}
                              skips={schedule.skipped.map((skip) => ({
                                ...skip,
                                periodLabel: formatDay(skip.periodDate),
                              }))}
                            />
                          ) : null}
                          {next !== null ? (
                            <PauseScheduleButton
                              id={schedule.id}
                              version={schedule.version}
                              paused={schedule.pausedOn !== null}
                              label={label}
                            />
                          ) : null}
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      ),
                    },
                  };
                })}
              />
            </section>
          ) : (
            <section>
              <DataTable
                cardsUntil="tablet"
                title={show === 'open' ? 'Bills to pay' : 'Bills paid'}
                noun="bills"
                action={
                  <span className="muted small">
                    {show === 'open' ? 'Soonest due first' : 'Newest first'}
                  </span>
                }
                caption={
                  show === 'open'
                    ? 'Bills still to pay in this shop, soonest due first'
                    : 'Bills paid in full in this shop, newest first'
                }
                columns={COLUMNS}
                empty={show === 'open' ? 'Nothing owed.' : 'No bills paid yet.'}
                rows={bills.map((bill) => {
                  const late = show === 'open' && ageBucket(bill.dueDate, today) !== 'notDue';
                  return {
                    key: String(bill.id),
                    cells: {
                      supplier: <Link href={`/bills/${bill.id}`}>{bill.supplier}</Link>,
                      reference: bill.reference ?? <span className="muted">—</span>,
                      category: bill.category,
                      date: <span className="nowrap">{formatDay(bill.businessDate)}</span>,
                      due: (
                        <span className="nowrap">
                          {formatDay(bill.dueDate)}
                          {show === 'open' ? (
                            <span className={late ? 'bill-due is-late' : 'bill-due'}>
                              {dueText(bill.dueDate, today)}
                            </span>
                          ) : null}
                        </span>
                      ),
                      amount: money(bill.amountCents),
                      open: money(bill.openCents),
                    },
                  };
                })}
              />
            </section>
          )}
        </div>
      </main>
    </AppShell>
  );
}
