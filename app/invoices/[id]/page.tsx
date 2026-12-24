import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionSheet, type SheetChoice } from '@/components/action-sheet';
import { AppShell } from '@/components/app-shell';
import { DataTable, type Column } from '@/components/data-table';
import { FinancialAction } from '@/components/financial-action';
import { Stat } from '@/components/stat';
import { currentUser, requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { requireFeature } from '@/lib/features';
import { formatCents } from '@/lib/money';
import { currentParties, getInvoice, type InvoiceBillTo } from '@/lib/revenue/invoices';
import { getBuyerDetails, listBuyerDetails } from '@/lib/revenue/buyers';
import { listTaxRates } from '@/lib/settings/tax-rates';
import { listCatalogNames, listProducts, listProductTypes } from '@/lib/revenue/products';
import {
  invoiceLabel,
  invoiceLineGoods,
  invoiceLinePrice,
  invoiceLineQuantity,
  invoiceTaxLabel,
  invoiceTermsText,
} from '@/lib/revenue/invoice-text';
import { formatDay } from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { StatusBadge } from '../status-badge';
import { ReturnForm, VoidReturnForm } from '@/components/return-form';
import { listReturnsForInvoice, refundedHow, returnedByLine } from '@/lib/revenue/returns';
import {
  InvoiceForm,
  InvoicePaymentForm,
  IssueInvoiceForm,
  MarkSentForm,
  VoidInvoiceForm,
} from '../invoice-forms';

/** The buyer's details as the invoice prints them, one per line, beside the
 * invoice's own terms: the card ran the page's width with five short lines at
 * its left edge (UI review, 2026-12-19). */
function BillTo({
  billTo,
  terms,
}: {
  billTo: InvoiceBillTo;
  terms: readonly { label: string; value: string }[];
}) {
  const lines = [
    billTo.contactName ? `Attn: ${billTo.contactName}` : null,
    billTo.address ?? null,
    billTo.phone ?? null,
    billTo.email ?? null,
    billTo.taxNumber ? `Tax no. ${billTo.taxNumber}` : null,
    billTo.taxExemptNumber ? `Exempt from sales tax, no. ${billTo.taxExemptNumber}` : null,
  ].filter((line): line is string => line !== null);
  return (
    <section className="panel" aria-labelledby="bill-to">
      <div className="panel-body bill-to">
        <div>
          <p className="eyebrow" id="bill-to">
            Bill to
          </p>
          <p>
            <strong>{billTo.name}</strong>
          </p>
          {lines.map((line) => (
            <p key={line} className="muted small preserve-lines">
              {line}
            </p>
          ))}
        </div>
        <dl className="bill-to-terms">
          {terms.map((term) => (
            <div key={term.label}>
              <dt>{term.label}</dt>
              <dd>{term.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export const dynamic = 'force-dynamic';

/**
 * The invoice's number in the tab's title, so two invoices open side by side
 * are told apart. Only for someone who may read it, and only from the shop
 * the session is at, as the page itself.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<{ title: string }> {
  const { id } = await params;
  if (!/^\d{1,15}$/.test(id) || !can(await currentUser(), 'revenue:read')) {
    return { title: 'Invoice' };
  }
  const shop = await currentShop();
  const invoice = await getInvoice(shop.id, Number(id), await businessToday());
  return { title: invoice?.number ? `Invoice ${invoice.number}` : 'Invoice' };
}

const LINE_COLUMNS: Column[] = [
  { key: 'goods', header: 'Item', lead: true },
  { key: 'quantity', header: 'Qty', numeric: true },
  { key: 'price', header: 'Price', numeric: true, fold: true },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'actions', header: '', fold: true },
];

const RETURN_COLUMNS: Column[] = [
  { key: 'date', header: 'Came back', lead: true },
  { key: 'goods', header: 'Item' },
  { key: 'quantity', header: 'Qty', numeric: true, fold: true },
  { key: 'refund', header: 'Refund', numeric: true },
  { key: 'reason', header: 'Why', fold: true },
  { key: 'actions', header: '', fold: true },
];

const PAYMENT_COLUMNS: Column[] = [
  { key: 'date', header: 'Date', lead: true },
  { key: 'notes', header: 'Notes', slip: 'note' },
  { key: 'amount', header: 'Amount', numeric: true },
];

/** One invoice: its lines and total, what has been paid, and its PDF. */
export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireCapability('revenue:read', `/invoices/${id}`);
  await requireFeature('stock');
  if (!/^\d{1,15}$/.test(id)) notFound();
  const shop = await currentShop();
  const [business, today] = await Promise.all([getBusinessSettings(), businessToday()]);
  const invoice = await getInvoice(shop.id, Number(id), today);
  if (!invoice) notFound();
  const money = (cents: number) => formatCents(cents, business);
  const credit = invoice.kind === 'credit';
  const label = invoiceLabel(invoice);
  const writes = can(user, 'revenue:write');
  const editingDraft = invoice.draft && !invoice.voided && writes;
  const paying = credit && !invoice.voided && invoice.outstandingCents > 0 && writes;
  const voiding = !invoice.voided && can(user, 'revenue:correct');
  const marking = !invoice.draft && !invoice.voided && writes;
  const seesCost = can(user, 'cost:read');
  // Goods brought back from its lines (migration 0029).
  const saleKind = credit ? ('deferred' as const) : ('bulk' as const);
  const [returns, returned] = invoice.draft
    ? [[], new Map()]
    : await Promise.all([
        listReturnsForInvoice(invoice.id),
        returnedByLine(invoice.lines.map((line) => ({ saleKind, saleId: line.id }))),
      ]);
  const returning = !invoice.draft && !invoice.voided && writes;
  // A draft prints the buyer as they stand now; an issued invoice, as issued.
  const billTo =
    invoice.billTo ??
    (invoice.draft && invoice.buyerId !== null
      ? (await currentParties(invoice.buyerId)).billTo
      : null);
  // A draft is edited with the invoice form, which needs the shop's catalog.
  // What the draft already names stays on offer even if it has since been
  // retired: a select without its record's value falls back to another, and
  // saving the draft unchanged would then change it.
  const draftProducts = new Set(invoice.draftLines.map((line) => Number(line.productId)));
  const [activeBuyers, products, catalogNames, types, taxRates] = editingDraft
    ? await Promise.all([
        listBuyerDetails(shop.id),
        listProducts({ withCost: seesCost, shopId: shop.id, active: false }).then((all) =>
          all.filter((product) => product.isActive || draftProducts.has(product.id)),
        ),
        listCatalogNames(),
        listProductTypes(),
        listTaxRates(),
      ])
    : [[], [], { brands: [], varieties: [] }, [], []];
  const retiredBuyer =
    editingDraft &&
    invoice.buyerId !== null &&
    !activeBuyers.some((buyer) => buyer.id === invoice.buyerId)
      ? await getBuyerDetails(shop.id, invoice.buyerId)
      : null;
  const buyers = retiredBuyer
    ? [...activeBuyers, { ...retiredBuyer, name: `${retiredBuyer.name} (retired)` }]
    : activeBuyers;

  // On a phone the one thing the invoice is waiting for keeps its button, and
  // the rest are in a sheet beside it.
  const pdf = `/api/invoices/${invoice.id}/pdf`;
  const others: SheetChoice[] = [
    ...(paying || editingDraft
      ? [
          {
            label: invoice.draft ? 'Download draft PDF' : 'Download PDF',
            hint: invoice.draft ? 'To check before it is issued' : 'To send to the buyer or print',
            href: pdf,
            download: true,
          },
        ]
      : []),
    ...(marking
      ? [
          {
            label: invoice.sentOn ? 'Change date sent' : 'Mark as sent',
            hint: 'Record the day it went to the buyer',
            href: '#mark-sent',
          },
        ]
      : []),
    ...(voiding
      ? [
          {
            label: invoice.draft ? 'Discard draft' : 'Void invoice',
            hint: invoice.draft
              ? 'Kept in the history, marked void'
              : 'For an invoice recorded in error',
            href: '#void-invoice',
          },
        ]
      : []),
  ];

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="eyebrow">
              <Link href="/invoices">Invoices</Link>
            </p>
            <h1>
              {invoice.number ? `Invoice ${invoice.number}` : 'Draft invoice'}{' '}
              <StatusBadge status={invoice.status} />
            </h1>
            <p>
              {invoiceTermsText(invoice.kind, invoice.paymentTermsDays)} ·{' '}
              {formatDay(invoice.businessDate)}
              {invoice.buyerName ? ` · ${invoice.buyerName}` : ''}
              {invoice.dueDate ? ` · due ${formatDay(invoice.dueDate)}` : ''}
              {invoice.customerReference ? ` · their ref. ${invoice.customerReference}` : ''}
              {invoice.sentOn ? ` · sent ${formatDay(invoice.sentOn)}` : ''}
            </p>
          </div>
          <div className="financial-heading-actions">
            <a
              className={paying || editingDraft ? 'button secondary' : 'button secondary is-main'}
              href={pdf}
              download
            >
              {invoice.draft ? 'Download draft PDF' : 'Download PDF'}
            </a>
            {editingDraft ? (
              <FinancialAction
                trigger="Issue invoice"
                main
                title="Issue this invoice"
                description="Check the draft first. Issuing gives it the next number, takes its lines from stock and locks it."
              >
                <IssueInvoiceForm id={invoice.id} version={invoice.version} today={today} />
              </FinancialAction>
            ) : null}
            {marking ? (
              <FinancialAction
                trigger={invoice.sentOn ? 'Change date sent' : 'Mark as sent'}
                anchor="mark-sent"
                title={`Mark ${label} as sent`}
                description="Once you have sent the PDF to the buyer, record the day it went."
              >
                <MarkSentForm
                  id={invoice.id}
                  version={invoice.version}
                  today={today}
                  sentOn={invoice.sentOn}
                />
              </FinancialAction>
            ) : null}
            {paying ? (
              <FinancialAction
                trigger="Record payment"
                title={`Payment against ${label}`}
                description={`${money(invoice.outstandingCents)} outstanding. It pays the oldest lines first.`}
              >
                <InvoicePaymentForm
                  invoiceId={invoice.id}
                  submissionKey={randomUUID()}
                  today={today}
                  outstandingCents={invoice.outstandingCents}
                />
              </FinancialAction>
            ) : null}
            {voiding ? (
              <FinancialAction
                trigger={invoice.draft ? 'Discard draft' : 'Void invoice'}
                anchor="void-invoice"
                title={invoice.draft ? 'Discard this draft' : `Void invoice ${label}`}
                description={
                  invoice.draft
                    ? 'It is kept in the history, marked void. It never had a number.'
                    : 'For an invoice recorded in error. Its number is never given again.'
                }
              >
                <VoidInvoiceForm
                  id={invoice.id}
                  version={invoice.version}
                  businessDate={invoice.businessDate}
                  number={label}
                />
              </FinancialAction>
            ) : null}
            {others.length > 1 ? (
              <ActionSheet label="More to do with this invoice" title={label} choices={others} />
            ) : null}
          </div>
        </header>

        {invoice.voided ? (
          <p className="notice" role="status">
            Voided{invoice.voidReason ? `: ${invoice.voidReason}` : ''}. Its lines no longer count,
            and their stock is back.
          </p>
        ) : null}

        {invoice.draft && !invoice.voided ? (
          <p className="notice" role="status">
            A draft: it has no number, takes no stock and can be changed until it is issued.
          </p>
        ) : null}

        {billTo ? (
          <BillTo
            billTo={billTo}
            terms={[
              { label: 'Terms', value: invoiceTermsText(invoice.kind, invoice.paymentTermsDays) },
              { label: 'Dated', value: formatDay(invoice.businessDate) },
              ...(invoice.dueDate ? [{ label: 'Due', value: formatDay(invoice.dueDate) }] : []),
              ...(invoice.customerReference
                ? [{ label: 'Their reference', value: invoice.customerReference }]
                : []),
              ...(invoice.sentOn ? [{ label: 'Sent', value: formatDay(invoice.sentOn) }] : []),
            ]}
          />
        ) : null}

        {editingDraft ? (
          <section className="panel" aria-labelledby="draft-edit">
            <div className="panel-head">
              <h2 id="draft-edit">Draft</h2>
            </div>
            <div className="panel-body">
              <InvoiceForm
                submissionKey={randomUUID()}
                today={today}
                buyers={buyers.map((buyer) => ({
                  ...buyer,
                  taxExempt: buyer.taxExemptNumber !== null,
                }))}
                taxRates={taxRates.filter((rate) => rate.isActive)}
                catalog={{
                  products,
                  types,
                  seesCost,
                  brands: catalogNames.brands,
                  varieties: catalogNames.varieties,
                }}
                credit={business.features.credit}
                draft={{
                  id: invoice.id,
                  version: invoice.version,
                  kind: invoice.kind,
                  businessDate: invoice.businessDate,
                  buyerId: invoice.buyerId,
                  dueDate: invoice.dueDate,
                  paymentTermsDays: invoice.paymentTermsDays,
                  customerReference: invoice.customerReference,
                  notes: invoice.notes,
                  taxRateId: invoice.taxRateId,
                  lines: invoice.draftLines,
                }}
              />
            </div>
          </section>
        ) : null}

        {invoice.draft ? null : (
          <section className="stats" aria-label="Invoice totals">
            <Stat
              label="Total"
              cents={invoice.totalCents}
              lead
              note={invoice.taxPercent !== null ? 'with sales tax' : undefined}
            />
            {invoice.taxPercent !== null ? (
              <Stat
                label={invoiceTaxLabel(invoice)}
                cents={invoice.taxCents}
                note={`on ${money(invoice.taxedCents)} taxed`}
              />
            ) : null}
            {credit ? <Stat label="Paid" cents={invoice.paidCents} /> : null}
            {credit ? (
              <Stat
                label="Outstanding"
                cents={invoice.outstandingCents}
                note={
                  invoice.dueDate && invoice.outstandingCents > 0 && invoice.dueDate < today
                    ? 'past the agreed date'
                    : undefined
                }
              />
            ) : null}
            {invoice.returnedCents > 0 ? (
              <Stat label="Returned" cents={invoice.returnedCents} note="off what is owed" />
            ) : null}
            {invoice.writtenOffCents > 0 ? (
              <Stat label="Written off" cents={invoice.writtenOffCents} />
            ) : null}
          </section>
        )}

        {invoice.draft ? null : (
          <section>
            <DataTable
              title="Lines"
              caption={`The lines of invoice ${label}`}
              columns={LINE_COLUMNS}
              empty="No lines: the invoice is void."
              rows={invoice.lines.map((line) => ({
                key: String(line.id),
                quiet: line.writtenOff,
                cells: {
                  goods:
                    invoice.taxPercent !== null && line.taxPercent === 0
                      ? `${invoiceLineGoods(line, business)} (no tax)`
                      : invoiceLineGoods(line, business),
                  quantity: invoiceLineQuantity(line, business),
                  price: invoiceLinePrice(line, business),
                  amount: money(line.lineTotalCents),
                  actions:
                    returning && !line.writtenOff ? (
                      <ReturnForm
                        today={today}
                        submissionKey={randomUUID()}
                        line={{
                          saleKind,
                          saleId: line.id,
                          saleDate: invoice.businessDate,
                          goods: invoiceLineGoods(line, business),
                          quantity: line.quantity,
                          totalCents: line.lineTotalCents,
                          taxCents: line.taxCents,
                          charge: Boolean(line.chargeLabel),
                          buyerName: invoice.buyerName,
                          returned: returned.get(`${saleKind}:${line.id}`) ?? {
                            quantity: 0,
                            refundCents: 0,
                            refundTaxCents: 0,
                          },
                        }}
                      />
                    ) : null,
                },
              }))}
              footer={
                invoice.taxPercent !== null
                  ? { goods: 'Subtotal, before sales tax', amount: money(invoice.subtotalCents) }
                  : { goods: 'Total', amount: money(invoice.totalCents) }
              }
            />
          </section>
        )}

        {returns.length > 0 ? (
          <section>
            <DataTable
              title="Returns"
              caption={`Goods brought back from invoice ${label}`}
              columns={RETURN_COLUMNS}
              rows={returns.map((back) => ({
                key: String(back.id),
                foldLabel: `${back.goods}, ${formatDay(back.businessDate)}`,
                cells: {
                  date: (
                    <Link href={`/days/${back.businessDate}`}>{formatDay(back.businessDate)}</Link>
                  ),
                  goods: back.goods,
                  quantity: back.quantity,
                  refund: (
                    <>
                      {money(back.refundCents + back.refundTaxCents)}
                      <span className="muted small"> · {refundedHow(back, money)}</span>
                    </>
                  ),
                  reason: back.reason,
                  actions: can(user, 'revenue:void') ? (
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

        {credit && !invoice.draft ? (
          <section>
            <DataTable
              title="Payments"
              noun="payments"
              caption={`Payments received against invoice ${label}`}
              columns={PAYMENT_COLUMNS}
              empty="Nothing paid yet."
              rows={invoice.payments.map((payment) => ({
                key: String(payment.id),
                cells: {
                  date: (
                    <time dateTime={payment.businessDate}>{formatDay(payment.businessDate)}</time>
                  ),
                  notes: payment.notes ?? <span className="muted">—</span>,
                  amount: money(payment.amountCents),
                },
              }))}
            />
          </section>
        ) : null}

        {invoice.notes && !editingDraft ? (
          <section className="panel">
            <div className="panel-body">
              <p className="muted small">Notes</p>
              <p>{invoice.notes}</p>
            </div>
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
