import Link from 'next/link';
import { requireCapability } from '@/lib/auth/current';
import {
  businessPaysStaff,
  getAdvancesOwed,
  getPayDue,
  getPayPeople,
  PAY_CYCLE_LABELS,
} from '@/lib/revenue/pay';
import { daysOverdue, dueText, rateSuffix } from '@/lib/revenue/pay-terms';
import { formatDay, formatSpan } from '@/lib/reporting/days';
import { matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { RangePicker } from '@/components/range-picker';
import { Stat } from '@/components/stat';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Pay' };

const COLUMNS: Column[] = [
  { key: 'person', header: 'Person', lead: true, opens: true },
  { key: 'usual', header: 'Usual pay', numeric: true, slip: 'meta' },
  { key: 'cycle', header: 'Paid', className: 'pay-cycle' },
  { key: 'payments', header: 'Payments', numeric: true, slip: 'meta' },
  { key: 'paid', header: 'Paid in range', numeric: true, slip: 'figure' },
  { key: 'advance', header: 'Advances owed', numeric: true, slip: 'meta' },
  { key: 'last', header: 'Last paid' },
];

const DUE_COLUMNS: Column[] = [
  { key: 'person', header: 'Person', lead: true },
  { key: 'period', header: 'For' },
  { key: 'due', header: 'Due', slip: 'plain' },
  { key: 'amount', header: 'Usual pay', numeric: true, slip: 'figure' },
  { key: 'advance', header: 'Advances owed', numeric: true, slip: 'meta' },
  { key: 'record', header: '' },
];

/**
 * The people the business pays, and what each was paid, in every shop.
 *
 * The owner's alone (pay:read). Every figure is read from the expenses
 * ledger: a payment is recorded, corrected and voided as an expense, and
 * shows here because its category pays staff.
 */
export default async function PayPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const user = await requireCapability('pay:read', '/pay');
  const business = await getBusinessSettings();
  const params = await searchParams;
  const today = await businessToday();
  const range = resolveRange(params, today);
  const [people, paysStaff, due, advances] = await Promise.all([
    getPayPeople(range.from, range.to),
    businessPaysStaff(),
    getPayDue(today),
    getAdvancesOwed(),
  ]);
  const owes = new Map(advances.map((each) => [each.id, each.owedCents]));
  const advanceTotal = advances.reduce((sum, each) => sum + each.owedCents, 0);
  // Due today or before; the rest are coming up.
  const owed = due.filter((each) => daysOverdue(each.period, today) >= 0);
  // A rate comes to nothing until the days or hours are known.
  const owedFixed = owed.filter((each) => each.payBasis === 'fixed');
  const owedCents = owedFixed.reduce((sum, each) => sum + each.payCents, 0);
  const owedRated = owed.length - owedFixed.length;

  const total = people.reduce((sum, person) => sum + person.paidCents, 0);
  const payments = people.reduce((sum, person) => sum + person.payments, 0);
  const paidPeople = people.filter((person) => person.id !== null && person.payments > 0).length;
  const presets = presetsFor(today);
  const rangeQuery = `from=${range.from}&to=${range.to}`;

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Pay</h1>
            <p>{formatSpan(range.from, range.to)} · every shop · only you can see this</p>
          </div>
          <div className="head-actions">
            <Link href="/reference?kind=staff" className="button secondary">
              Add or rename people
            </Link>
          </div>
        </div>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        {!paysStaff ? (
          <p className="notice" role="status">
            No expense category pays staff yet. Open a category under{' '}
            <Link href="/reference?kind=category">Lists</Link> and choose “Use for staff pay”, then
            record pay as an expense in it.
          </p>
        ) : null}

        <RangePicker
          action="/pay"
          label="Pay range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
        />

        <section className="stats" aria-label="Pay totals">
          <Stat label="Paid in range" cents={total} lead />
          <Stat label="People paid" value={paidPeople.toLocaleString()} />
          <Stat label="Payments" value={payments.toLocaleString()} />
          {advanceTotal > 0 ? (
            <Stat
              label="Advances owed"
              cents={advanceTotal}
              note={`by ${advances.length} ${advances.length === 1 ? 'person' : 'people'}, to take off later pay`}
            />
          ) : null}
        </section>

        {paysStaff ? (
          <div className="pay-due">
            <DataTable
              title="Due"
              noun="people"
              caption="Who is to be paid next, soonest first, from each person’s usual pay and the last day they were paid for"
              columns={
                due.some((each) => each.advanceOwedCents > 0)
                  ? DUE_COLUMNS
                  : DUE_COLUMNS.filter((column) => column.key !== 'advance')
              }
              empty="Nobody has a usual amount and a cycle yet. Open a person and set their pay profile to see when they are due."
              action={
                owed.length > 0 ? (
                  <span className="muted small">
                    {owed.length} due now
                    {owedFixed.length > 0 ? ` · ${formatCents(owedCents, business)}` : ''}
                    {owedRated > 0 ? ` · ${owedRated} by days or hours worked` : ''}
                  </span>
                ) : undefined
              }
              rows={due.map((each) => {
                const late = daysOverdue(each.period, today);
                return {
                  key: String(each.id),
                  quiet: late < 0,
                  cells: {
                    person: (
                      <Link
                        className="directory-record-link"
                        prefetch={false}
                        href={`/pay/${each.id}?${rangeQuery}`}
                      >
                        {each.name}
                      </Link>
                    ),
                    period: formatSpan(each.period.start, each.period.end),
                    due:
                      late > 0 ? (
                        <span className="badge is-warn">{dueText(each.period, today)}</span>
                      ) : (
                        dueText(each.period, today)
                      ),
                    amount: `${formatCents(each.payCents, business)}${rateSuffix(each.payBasis)}`,
                    advance:
                      each.advanceOwedCents > 0 ? (
                        formatCents(each.advanceOwedCents, business)
                      ) : (
                        <span className="muted">—</span>
                      ),
                    record: (
                      <Link prefetch={false} href={`/pay/${each.id}?${rangeQuery}#record-pay`}>
                        Record pay<span className="visually-hidden"> for {each.name}</span>
                      </Link>
                    ),
                  },
                };
              })}
            />
          </div>
        ) : null}

        <DataTable
          title="People"
          noun="people"
          caption={`Everyone the business pays, with what each was paid between ${range.from} and ${range.to} in every shop`}
          columns={
            advanceTotal > 0 ? COLUMNS : COLUMNS.filter((column) => column.key !== 'advance')
          }
          empty="Nobody is on the Staff list yet. Add people under Lists."
          rows={people.map((person) => ({
            key: String(person.id ?? 'unnamed'),
            quiet: person.id === null || !person.isActive,
            cells: {
              person:
                person.id === null ? (
                  <span className="muted">Not recorded yet</span>
                ) : (
                  <>
                    <Link
                      className="directory-record-link"
                      prefetch={false}
                      href={`/pay/${person.id}?${rangeQuery}`}
                    >
                      {person.name}
                    </Link>
                    {person.isActive ? null : <span className="badge">Retired</span>}
                  </>
                ),
              usual:
                person.payCents === null ? (
                  <span className="muted">—</span>
                ) : (
                  `${formatCents(person.payCents, business)}${rateSuffix(person.payBasis ?? 'fixed')}`
                ),
              cycle: person.payCycle ? (
                PAY_CYCLE_LABELS[person.payCycle]
              ) : (
                <span className="muted">—</span>
              ),
              payments: person.payments,
              paid: formatCents(person.paidCents, business),
              advance:
                person.id !== null && owes.has(person.id) ? (
                  formatCents(owes.get(person.id)!, business)
                ) : (
                  <span className="muted">—</span>
                ),
              last: person.lastPaidOn ? (
                formatDay(person.lastPaidOn)
              ) : (
                <span className="muted">Never</span>
              ),
            },
          }))}
          {...(people.length > 0
            ? {
                footer: {
                  person: 'Total',
                  payments,
                  paid: formatCents(total, business),
                  ...(advanceTotal > 0 ? { advance: formatCents(advanceTotal, business) } : {}),
                },
              }
            : {})}
        />
      </main>
    </AppShell>
  );
}
