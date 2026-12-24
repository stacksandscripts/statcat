import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { DataTable } from '@/components/data-table';
import { Stat } from '@/components/stat';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { formatCents } from '@/lib/money';
import { getSupplierBill } from '@/lib/revenue/bills';
import { formatDay } from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { PayBillForm, VoidBillForm } from '../bill-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Bill' };

const STATUS_TEXT = { open: 'To pay', paid: 'Paid', void: 'Voided' } as const;

/**
 * One supplier bill: what it is for, what is left to pay, and its payments,
 * each an expense on the day the money went out (migration 0032).
 */
export default async function BillPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability('revenue:read', '/bills');
  const { id } = await params;
  const billId = Number(id);
  if (!Number.isSafeInteger(billId) || billId <= 0) notFound();
  const business = await getBusinessSettings();
  const shop = await currentShop();
  const found = await getSupplierBill(shop.id, billId);
  if (!found) notFound();
  const { bill, payments } = found;
  const today = await businessToday();
  const money = (cents: number) => formatCents(cents, business);
  const title = bill.reference ? `${bill.supplier} · ${bill.reference}` : bill.supplier;

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">
              <Link href="/bills">Bills</Link>
            </p>
            <h1>{title}</h1>
            <p>
              {STATUS_TEXT[bill.status]} · {bill.category} · dated {formatDay(bill.businessDate)},
              due {formatDay(bill.dueDate)}
            </p>
          </div>
          <div className="financial-heading-actions">
            {bill.status === 'open' && can(user, 'revenue:write') ? (
              <PayBillForm
                billId={bill.id}
                billDate={bill.businessDate}
                openCents={bill.openCents}
                today={today}
                submissionKey={randomUUID()}
              />
            ) : null}
            {bill.status !== 'void' && payments.length === 0 && can(user, 'revenue:void') ? (
              <VoidBillForm id={bill.id} version={bill.version} businessDate={bill.businessDate} />
            ) : null}
          </div>
        </header>

        {bill.status === 'void' ? (
          <p className="notice" role="status">
            This bill was voided{bill.voidReason ? `: ${bill.voidReason}` : ''}. It is not owed.
          </p>
        ) : null}

        <section className="stats" aria-label="Bill totals">
          <Stat label="Left to pay" cents={bill.openCents} lead />
          <Stat label="Amount" cents={bill.amountCents} />
          <Stat label="Paid" cents={bill.paidCents} />
        </section>

        {bill.notes ? <p className="muted">{bill.notes}</p> : null}

        <section>
          <DataTable
            title="Payments"
            noun="payments"
            caption="Payments of this bill, each an expense on the day it was paid"
            action={<span className="muted small">Correct or void one under Corrections</span>}
            columns={[
              { key: 'date', header: 'Paid on', lead: true },
              { key: 'notes', header: 'Notes', slip: 'note' },
              { key: 'amount', header: 'Amount', numeric: true },
              { key: 'record', header: '', opens: true },
            ]}
            empty="Nothing paid yet."
            rows={payments.map((payment) => ({
              key: String(payment.id),
              cells: {
                date: <span className="nowrap">{formatDay(payment.businessDate)}</span>,
                notes: payment.notes ?? <span className="muted">—</span>,
                amount: money(payment.amountCents),
                record: (
                  <Link href={`/days/${payment.businessDate}`} className="small">
                    Open day
                  </Link>
                ),
              },
            }))}
          />
        </section>
      </main>
    </AppShell>
  );
}
