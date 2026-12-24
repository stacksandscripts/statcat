import Link from 'next/link';
import { notFound } from 'next/navigation';
import { currentUser, requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { randomUUID } from 'node:crypto';
import {
  getAdvanceOwed,
  getPaidThrough,
  getPayPayments,
  getPayPerson,
  listLinkableAccounts,
  listPayCategories,
  worksIn,
  PAY_KIND_LABELS,
} from '@/lib/revenue/pay';
import { dueText, nextPayPeriod, PAY_AMOUNT_LABELS, unitsText } from '@/lib/revenue/pay-terms';
import { FinancialAction } from '@/components/financial-action';
import { formatDay, formatSpan } from '@/lib/reporting/days';
import { matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { listShops } from '@/lib/shops/shops';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { RangePicker } from '@/components/range-picker';
import { Stat } from '@/components/stat';
import { PayProfileForm, RecordPayForm } from '../pay-forms';

export const dynamic = 'force-dynamic';

/** The person's name in the tab's title, for someone who may see pay. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<{ title: string }> {
  const { id } = await params;
  if (!/^\d{1,15}$/.test(id) || !can(await currentUser(), 'pay:read')) return { title: 'Pay' };
  const person = await getPayPerson(Number(id));
  return { title: person ? `Pay for ${person.name}` : 'Pay' };
}

const PAYMENT_COLUMNS: Column[] = [
  { key: 'date', header: 'Date', lead: true },
  { key: 'shop', header: 'Shop', fold: true },
  { key: 'kind', header: 'Kind', slip: 'plain' },
  { key: 'period', header: 'For' },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'notes', header: 'Notes', slip: 'note', fold: true },
  { key: 'entry', header: '', fold: true },
];

const SHOP_COLUMNS: Column[] = [
  { key: 'shop', header: 'Shop', lead: true },
  { key: 'payments', header: 'Payments', numeric: true },
  { key: 'paid', header: 'Paid', numeric: true },
];

/**
 * One person: their pay profile, and every payment to them in the range,
 * whichever shop recorded it. The owner's alone (pay:read).
 */
export default async function PayPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const user = await requireCapability('pay:read', '/pay');
  const { id } = await params;
  if (!/^\d{1,15}$/.test(id)) notFound();
  const person = await getPayPerson(Number(id));
  if (!person) notFound();

  const business = await getBusinessSettings();
  const today = await businessToday();
  const range = resolveRange(await searchParams, today);
  const [payments, shops, accounts, shop, paidThrough, categories, advanceOwed] = await Promise.all(
    [
      getPayPayments(person.id, range.from, range.to),
      listShops(),
      listLinkableAccounts(person.id),
      currentShop(),
      getPaidThrough(person.id),
      listPayCategories(),
      getAdvanceOwed(person.id),
    ],
  );
  const worksHere = await worksIn(person.id, shop.id);
  const nextPeriod = person.isActive ? nextPayPeriod(person, paidThrough, today) : null;

  const total = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  const byShop = new Map<number, { name: string; payments: number; cents: number }>();
  for (const payment of payments) {
    const row = byShop.get(payment.shopId) ?? { name: payment.shopName, payments: 0, cents: 0 };
    row.payments += 1;
    row.cents += payment.amountCents;
    byShop.set(payment.shopId, row);
  }
  const presets = presetsFor(today);
  const rangeQuery = `from=${range.from}&to=${range.to}`;
  // A shop the person works in, or once did, stays on offer so that saving
  // unchanged never drops it; a retired shop nobody works in is left out.
  const shopOptions = shops.filter((each) => !each.retired || person.shopIds.includes(each.id));

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">
              <Link href={`/pay?${rangeQuery}`}>Pay</Link>
            </p>
            <h1>{person.name}</h1>
            <p>
              {formatSpan(range.from, range.to)} · every shop
              {person.isActive ? '' : ' · retired from the Staff list'}
            </p>
          </div>
          <div className="head-actions">
            {person.isActive && worksHere && categories.length > 0 ? (
              <FinancialAction
                trigger="Record pay"
                title={`Record pay for ${person.name}`}
                description={`Saved as an expense at ${shop.name}.`}
                anchor="record-pay"
              >
                <RecordPayForm
                  submissionKey={randomUUID()}
                  person={{ id: person.id, name: person.name }}
                  categories={categories}
                  defaultDate={today}
                  usualPay={person.payCents}
                  basis={person.payBasis ?? 'fixed'}
                  daily={person.payCycle === 'daily'}
                  period={nextPeriod}
                  advanceOwed={advanceOwed}
                />
              </FinancialAction>
            ) : null}
            <a
              href={`/api/pay/${person.id}/summary?${rangeQuery}`}
              className="button secondary"
              download
            >
              Pay summary (PDF)
            </a>
            {/* On a phone the word above the name is the way back. */}
            <Link href={`/pay?${rangeQuery}`} className="button secondary desk-only">
              Back to everyone
            </Link>
          </div>
        </div>

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        <RangePicker
          action={`/pay/${person.id}`}
          label="Pay range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
        />

        {person.isActive && !worksHere ? (
          <p className="notice" role="status">
            {person.name} does not work at {shop.name}. Change shop to record their pay, or add{' '}
            {shop.name} to their shops below.
          </p>
        ) : null}

        <section className="stats" aria-label="Pay totals">
          <Stat label="Paid in range" cents={total} lead />
          <Stat label="Payments" value={payments.length.toLocaleString()} />
          <Stat
            label={
              person.payBasis && person.payBasis !== 'fixed'
                ? PAY_AMOUNT_LABELS[person.payBasis]
                : 'Usual pay'
            }
            {...(person.payCents === null ? { value: 'Not set' } : { cents: person.payCents })}
          />
          {advanceOwed > 0 ? (
            <Stat label="Advances owed" cents={advanceOwed} note="to take off later pay" />
          ) : null}
          {nextPeriod ? (
            <Stat
              label="Next pay"
              value={dueText(nextPeriod, today)}
              note={`for ${formatSpan(nextPeriod.start, nextPeriod.end)}`}
            />
          ) : null}
        </section>

        <DataTable
          title="Payments"
          noun="payments"
          caption={`Pay recorded for ${person.name} between ${formatDay(range.from)} and ${formatDay(range.to)}, newest first`}
          columns={PAYMENT_COLUMNS}
          empty="No pay recorded for this person in this range."
          rows={payments.map((payment) => ({
            key: String(payment.expenseId),
            cells: {
              date: formatDay(payment.businessDate),
              shop: payment.shopName,
              kind:
                payment.advanceSettledCents === null ? (
                  PAY_KIND_LABELS[payment.payKind]
                ) : (
                  <>
                    {PAY_KIND_LABELS[payment.payKind]}
                    <span className="muted small pay-advance-off">
                      {formatCents(payment.advanceSettledCents, business)} advance taken off
                    </span>
                  </>
                ),
              period: (
                <>
                  {payment.payPeriodStart && payment.payPeriodEnd ? (
                    formatSpan(payment.payPeriodStart, payment.payPeriodEnd)
                  ) : payment.payUnits === null ? (
                    <span className="muted">—</span>
                  ) : null}
                  {payment.payUnits !== null && payment.payUnit && payment.payRateCents !== null ? (
                    <span className="muted small pay-advance-off">
                      {unitsText(payment.payUnits, payment.payUnit)} at{' '}
                      {formatCents(payment.payRateCents, business)}
                    </span>
                  ) : null}
                </>
              ),
              amount: formatCents(payment.amountCents, business),
              notes: payment.notes ?? <span className="muted">—</span>,
              // A correction is made in the shop that recorded the entry.
              entry:
                payment.shopId === shop.id ? (
                  <Link prefetch={false} href={`/corrections/expense/${payment.expenseId}`}>
                    Correct or void
                  </Link>
                ) : (
                  <span className="muted small">Correct at {payment.shopName}</span>
                ),
            },
          }))}
          {...(payments.length > 0
            ? { footer: { date: 'Total', amount: formatCents(total, business) } }
            : {})}
        />

        {byShop.size > 1 ? (
          <DataTable
            title="By shop"
            caption={`Pay for ${person.name} from each shop between ${range.from} and ${range.to}`}
            columns={SHOP_COLUMNS}
            rows={[...byShop.entries()].map(([shopId, row]) => ({
              key: String(shopId),
              cells: {
                shop: row.name,
                payments: row.payments,
                paid: formatCents(row.cents, business),
              },
            }))}
          />
        ) : null}

        <section className="panel pay-profile" aria-labelledby="pay-profile">
          <header className="panel-head">
            <div>
              <h2 id="pay-profile">Pay profile</h2>
              <p className="muted small">
                What {person.name} is usually paid and where they work. It changes nothing already
                recorded.
              </p>
            </div>
          </header>
          <div className="panel-body">
            <PayProfileForm
              person={{ id: person.id, name: person.name, version: person.version }}
              profile={person}
              shops={shopOptions}
              accounts={accounts}
            />
          </div>
        </section>
      </main>
    </AppShell>
  );
}
