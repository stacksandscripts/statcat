import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { FinancialAction } from '@/components/financial-action';
import { Stat } from '@/components/stat';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { requireFeature } from '@/lib/features';
import { formatCents } from '@/lib/money';
import { listBuyerDetails } from '@/lib/revenue/buyers';
import { listTaxRates } from '@/lib/settings/tax-rates';
import {
  AGE_BUCKETS,
  ageing,
  INVOICE_STATUSES,
  listInvoices,
  type InvoiceStatus,
} from '@/lib/revenue/invoices';
import { AGE_BUCKET_TEXT, invoiceStatusText, invoiceTermsText } from '@/lib/revenue/invoice-text';
import { formatDay } from '@/lib/reporting/days';
import { listCatalogNames, listProducts, listProductTypes } from '@/lib/revenue/products';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { InvoiceForm } from './invoice-forms';
import { StatusBadge } from './status-badge';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Invoices' };

const COLUMNS: Column[] = [
  { key: 'number', header: 'Invoice', lead: true, opens: true },
  { key: 'status', header: 'Status', slip: 'state' },
  { key: 'date', header: 'Date', slip: 'eyebrow' },
  { key: 'buyer', header: 'Buyer', slip: 'note' },
  { key: 'due', header: 'Due' },
  { key: 'lines', header: 'Lines', numeric: true, slip: 'meta' },
  { key: 'total', header: 'Total', numeric: true, slip: 'figure' },
  { key: 'owed', header: 'Outstanding', numeric: true, slip: 'meta' },
];

function one(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

/**
 * The shop's invoices, newest first, and a new one: several lines of one
 * sale under one number, paid now or on credit.
 */
export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireCapability('revenue:read', '/invoices');
  const params = await searchParams;
  const statusParam = one(params.status);
  const status = (INVOICE_STATUSES as readonly string[]).includes(statusParam)
    ? (statusParam as InvoiceStatus)
    : null;
  const buyerParam = Number(one(params.buyer));
  const buyerFilter = Number.isInteger(buyerParam) && buyerParam > 0 ? buyerParam : null;
  await requireFeature('stock');
  const business = await getBusinessSettings();
  // A credit invoice is billed to a buyer, so it needs Credit switched on.
  const billing = business.features.credit;
  const shopId = (await currentShop()).id;
  const today = await businessToday();
  const seesCost = can(user, 'cost:read');

  const [all, buyers, products, catalogNames, types, taxRates] = await Promise.all([
    listInvoices(shopId, { today }),
    listBuyerDetails(shopId),
    listProducts({ withCost: seesCost, shopId }),
    listCatalogNames(),
    listProductTypes(),
    listTaxRates(),
  ]);
  const catalog = {
    products,
    types,
    seesCost,
    brands: catalogNames.brands,
    varieties: catalogNames.varieties,
  };
  const invoices = all.filter(
    (invoice) =>
      (status === null || invoice.status === status) &&
      (buyerFilter === null || invoice.buyerId === buyerFilter),
  );
  const live = all.filter((invoice) => !invoice.voided && !invoice.draft);
  const owed = live.reduce((sum, invoice) => sum + invoice.outstandingCents, 0);
  const thisMonth = live.filter(
    (invoice) => invoice.businessDate.slice(0, 7) === today.slice(0, 7),
  );
  const aged = ageing(live);
  const late = owed - aged.current;
  const overdueCount = live.filter((invoice) => invoice.status === 'overdue').length;
  const drafts = all.filter((invoice) => invoice.draft && !invoice.voided).length;

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Trade</p>
            <h1>Invoices</h1>
            <p>Invoices to send to buyers and companies: drafts, sent, paid and overdue.</p>
          </div>
          {can(user, 'revenue:write') ? (
            <div className="financial-heading-actions">
              <FinancialAction
                trigger="New invoice"
                title="Record an invoice"
                anchor="new-invoice"
                description="Issue it now, or save it as a draft to finish later. Each line leaves stock when it is issued. A credit invoice counts in profit and loss on its date, and in takings as it is paid."
              >
                <InvoiceForm
                  submissionKey={randomUUID()}
                  today={today}
                  buyers={buyers.map((buyer) => ({
                    ...buyer,
                    taxExempt: buyer.taxExemptNumber !== null,
                  }))}
                  catalog={catalog}
                  credit={billing}
                  taxRates={taxRates.filter((rate) => rate.isActive)}
                  defaultTaxRateId={
                    taxRates.some((rate) => rate.isActive && rate.id === business.defaultTaxRateId)
                      ? business.defaultTaxRateId
                      : null
                  }
                />
              </FinancialAction>
            </div>
          ) : null}
        </header>

        <section className="stats" aria-label="Invoice totals">
          <Stat
            label="This month"
            cents={thisMonth.reduce((sum, invoice) => sum + invoice.totalCents, 0)}
            note={`${thisMonth.length} ${thisMonth.length === 1 ? 'invoice' : 'invoices'} issued`}
            lead
          />
          {business.features.credit ? (
            <Stat
              label="Outstanding"
              cents={owed}
              note={owed > 0 ? 'on credit invoices' : 'nothing owed'}
            />
          ) : null}
          {business.features.credit ? (
            <Stat
              label="Overdue"
              cents={late}
              note={`${overdueCount} ${overdueCount === 1 ? 'invoice' : 'invoices'} past due`}
              late
            />
          ) : null}
          <Stat label="Drafts" value={String(drafts)} note="not yet issued" />
        </section>

        {business.features.credit && owed > 0 ? (
          <section className="panel" aria-labelledby="ageing">
            <div className="panel-head">
              <h2 id="ageing">Owed by age</h2>
              <span className="muted small">Days past each invoice’s due date</span>
            </div>
            <div className="panel-body">
              <dl className="invoice-ageing">
                {AGE_BUCKETS.map((bucket) => (
                  <div
                    key={bucket}
                    className={aged[bucket] > 0 && bucket !== 'current' ? 'is-late' : undefined}
                  >
                    <dt>{AGE_BUCKET_TEXT[bucket]}</dt>
                    <dd>{formatCents(aged[bucket], business)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        ) : null}

        <section>
          <DataTable
            cardsUntil="tablet"
            title="Invoices"
            noun="invoices"
            action={
              <form
                method="get"
                className="filters filters-in-head"
                aria-label="Filter invoices"
                // Built afresh when the filter changes: a select keeps the choice
                // it was first drawn with, so Clear left the old one showing.
                key={`${status ?? ''}|${buyerFilter ?? ''}`}
              >
                <div className="field">
                  <label htmlFor="filter-status">Status</label>
                  <select id="filter-status" name="status" defaultValue={status ?? ''}>
                    <option value="">Any status</option>
                    {INVOICE_STATUSES.map((each) => (
                      <option key={each} value={each}>
                        {invoiceStatusText(each)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="filter-buyer">Buyer</label>
                  <select id="filter-buyer" name="buyer" defaultValue={buyerFilter ?? ''}>
                    <option value="">Any buyer</option>
                    {buyers.map((buyer) => (
                      <option key={buyer.id} value={buyer.id}>
                        {buyer.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="secondary">
                  Apply filters
                </button>
                {status || buyerFilter ? (
                  <Link href="/invoices" className="button secondary">
                    Clear
                  </Link>
                ) : null}
              </form>
            }
            caption="Invoices recorded in this shop: drafts, then newest first"
            columns={COLUMNS}
            empty={status || buyerFilter ? 'No invoices match.' : 'No invoices yet.'}
            rows={invoices.map((invoice) => ({
              key: String(invoice.id),
              quiet: invoice.voided,
              cells: {
                number: (
                  <Link href={`/invoices/${invoice.id}`} className="nowrap">
                    {invoice.number ?? 'Draft'}
                  </Link>
                ),
                status: <StatusBadge status={invoice.status} />,
                date: <span className="nowrap">{formatDay(invoice.businessDate)}</span>,
                buyer: invoice.buyerName ?? <span className="muted">—</span>,
                due: invoice.dueDate ? (
                  <span className="nowrap">{formatDay(invoice.dueDate)}</span>
                ) : (
                  <span className="muted">
                    {invoiceTermsText(invoice.kind, invoice.paymentTermsDays)}
                  </span>
                ),
                lines: invoice.lineCount,
                total: invoice.draft ? (
                  <span className="muted">—</span>
                ) : (
                  formatCents(invoice.totalCents, business)
                ),
                owed:
                  invoice.kind === 'credit' && !invoice.voided && !invoice.draft ? (
                    formatCents(invoice.outstandingCents, business)
                  ) : (
                    <span className="muted">—</span>
                  ),
              },
            }))}
          />
        </section>

        {business.features.credit && buyers.length > 0 ? (
          <section className="panel statement-panel" aria-labelledby="statement">
            <div className="panel-head">
              <h2 id="statement">Customer statement</h2>
              <span className="muted small">
                What a buyer owed, was charged and paid in a period, as a PDF
              </span>
            </div>
            <div className="panel-body">
              <form
                method="get"
                action="/api/statements"
                className="filters statement-form"
                aria-label="Customer statement"
                key={buyerFilter ?? ''}
              >
                <div className="field">
                  <label htmlFor="statement-buyer">Buyer</label>
                  <select
                    id="statement-buyer"
                    name="buyer"
                    required
                    defaultValue={buyerFilter ?? ''}
                  >
                    <option value="" disabled>
                      Choose a buyer
                    </option>
                    {buyers.map((buyer) => (
                      <option key={buyer.id} value={buyer.id}>
                        {buyer.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="statement-from">From</label>
                  <input
                    id="statement-from"
                    name="from"
                    type="date"
                    required
                    defaultValue={`${today.slice(0, 7)}-01`}
                  />
                </div>
                <div className="field">
                  <label htmlFor="statement-to">To</label>
                  <input id="statement-to" name="to" type="date" required defaultValue={today} />
                </div>
                <button type="submit">Download statement</button>
              </form>
            </div>
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
