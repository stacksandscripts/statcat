import { requireFeature } from '@/lib/features';
import { FinancialAction } from '@/components/financial-action';
import { getBusinessSettings } from '@/lib/settings/business';
import { randomUUID } from 'node:crypto';
import { CorrectionNotice } from '@/components/correction-notice';
import Link from 'next/link';
import { Day } from '@/components/day';
import { requireCapability } from '@/lib/auth/current';

import { getDeferredSales, getDeferredTotals, getOutstandingByBuyer } from '@/lib/revenue/deferred';
import { listBuyers } from '@/lib/revenue/buyers';
import { listCatalogNames, listProducts, listProductTypes } from '@/lib/revenue/products';
import {
  amountText,
  goodsLabel,
  type UnitFormat,
  type UnitKind,
  type MeasureUnit,
} from '@/lib/products';
import { businessToday } from '@/lib/reporting/today';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { DeferredSaleForm, PaymentForm, WriteOffForm } from './deferred-forms';
import { ReturnForm, type ReturnableLine } from '@/components/return-form';
import { returnedByLine } from '@/lib/revenue/returns';
import type { DeferredSaleRow } from '@/lib/revenue/deferred';
import { can } from '@/lib/auth/authorize';
import { correctionPath } from '@/lib/corrections/kinds';
import { currentShop } from '@/lib/shops/current';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Credit' };

const BUYER_COLUMNS: Column[] = [
  { key: 'buyer', header: 'Buyer', lead: true },
  { key: 'sales', header: 'Open sales', numeric: true },
  { key: 'oldest', header: 'Oldest' },
  { key: 'outstanding', header: 'Outstanding', numeric: true },
];

/**
 * Who owes, with what they took on a quiet line beneath. The goods are not a
 * column of their own: beside seven others they were squeezed to two words a
 * line, which made every row as tall as a paragraph.
 */
function BuyerAndGoods({ name, goods }: { name: string; goods: string }) {
  return (
    <>
      <span className="cell-main">{name}</span>
      <span className="cell-sub">{goods}</span>
    </>
  );
}

const DEBT_COLUMNS: Column[] = [
  { key: 'buyer', header: 'Buyer and goods', lead: true },
  { key: 'out', header: 'Date out', fold: true },
  { key: 'due', header: 'Due' },
  { key: 'total', header: 'Sale', numeric: true, fold: true },
  { key: 'paid', header: 'Paid', numeric: true, fold: true },
  { key: 'outstanding', header: 'Outstanding', numeric: true },
  { key: 'manage', header: 'Actions', className: 'financial-actions-cell', fold: true },
];

const WRITTEN_OFF_COLUMNS: Column[] = [
  { key: 'buyer', header: 'Buyer and goods', lead: true },
  { key: 'out', header: 'Date out' },
  { key: 'collected', header: 'Collected', numeric: true, fold: true },
  { key: 'lost', header: 'Written off', numeric: true },
  { key: 'reason', header: 'Reason', fold: true },
];

const SETTLED_COLUMNS: Column[] = [
  { key: 'buyer', header: 'Buyer and goods', lead: true },
  { key: 'out', header: 'Date out' },
  { key: 'total', header: 'Paid in full', numeric: true },
  { key: 'manage', header: '', fold: true },
];

/** "3 × QP Brand · Name (Type)", or "1.37 kg of Brand · Name (Type)" sold by weight. */
function goodsOf(
  sale: {
    quantity: number;
    sizeLabel: string;
    sizeAmount: number;
    priceUnit?: MeasureUnit | null;
    unitKind: UnitKind;
    measureUnit?: MeasureUnit | null;
    costUnit?: MeasureUnit | null;
    brandName: string;
    varietyName: string;
    typeName: string;
    chargeLabel?: string | null;
  },
  format: UnitFormat,
) {
  // A charge on a credit invoice (migration 0017): its label, and how many.
  if (sale.chargeLabel) {
    return sale.quantity > 1 ? `${sale.quantity} × ${sale.chargeLabel}` : sale.chargeLabel;
  }
  return sale.priceUnit
    ? `${amountText(sale.sizeAmount, sale, format)} of ${goodsLabel(sale)}`
    : `${sale.quantity} × ${sale.sizeLabel} ${goodsLabel(sale)}`;
}

export default async function DeferredPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; entry?: string }>;
}) {
  const business = await getBusinessSettings();
  const arrived = await searchParams;
  const user = await requireCapability('revenue:read', '/deferred');
  await requireFeature('credit');
  const shopId = (await currentShop()).id;
  const today = await businessToday();

  // What products cost is the owner's to see.
  const seesCost = can(user, 'cost:read');
  const correcting = can(user, 'revenue:correct');
  const writingOff = can(user, 'credit:write_off');
  const [totals, byBuyer, open, settled, writtenOff, buyers, products, catalogNames, types] =
    await Promise.all([
      getDeferredTotals(shopId),
      getOutstandingByBuyer(shopId),
      getDeferredSales(shopId, 'open'),
      getDeferredSales(shopId, 'settled'),
      getDeferredSales(shopId, 'written_off'),
      listBuyers(shopId),
      listProducts({ withCost: seesCost, shopId }),
      listCatalogNames(),
      listProductTypes(),
    ]);
  // What has already come back of each sale, for its Return form (migration 0029).
  const returned = await returnedByLine(
    [...open, ...settled].map((sale) => ({ saleKind: 'deferred' as const, saleId: sale.id })),
  );
  const returnable = (sale: DeferredSaleRow): ReturnableLine => ({
    saleKind: 'deferred',
    saleId: sale.id,
    saleDate: sale.businessDate,
    goods: sale.chargeLabel ?? `${goodsLabel(sale)} (${sale.sizeLabel})`,
    quantity: sale.quantity,
    totalCents: sale.totalCents - sale.taxCents,
    taxCents: sale.taxCents,
    charge: Boolean(sale.chargeLabel),
    buyerName: sale.buyerName,
    returned: returned.get(`deferred:${sale.id}`) ?? {
      quantity: 0,
      refundCents: 0,
      refundTaxCents: 0,
    },
  });
  const catalog = {
    products,
    types,
    seesCost,
    brands: catalogNames.brands,
    varieties: catalogNames.varieties,
  };

  return (
    <AppShell user={user}>
      <main className="page financial-workspace">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Trade</p>
            <h1>Credit</h1>
            <p>Review open balances and record payments received.</p>
          </div>
          <div className="financial-heading-actions">
            <FinancialAction
              trigger="New credit sale"
              title="Record a credit sale"
              anchor="record-credit-sale"
              description="Record goods handed over on credit. Revenue is counted when payment arrives."
            >
              <DeferredSaleForm
                submissionKey={randomUUID()}
                today={today}
                buyers={buyers}
                catalog={catalog}
              />
            </FinancialAction>
            {open.length > 0 ? (
              <nav aria-label="Credit shortcuts">
                <a className="button secondary" href="#open-debts">
                  Take a payment
                </a>
              </nav>
            ) : null}
          </div>
        </header>

        <CorrectionNotice done={arrived.done} entry={arrived.entry} />

        <section className="stats" aria-label="Credit totals">
          <Stat label="Outstanding" cents={totals.outstandingCents} lead />
          <Stat
            label="Overdue"
            cents={totals.overdueCents}
            note={totals.overdueCents > 0 ? 'past the agreed date' : 'nothing past its date'}
            late
          />
          <Stat
            label="Open debts"
            value={String(totals.openSales)}
            note={`${totals.buyerCount} buyer${totals.buyerCount === 1 ? '' : 's'}`}
          />
          <Stat label="Collected" cents={totals.collectedRecentCents} note="last 30 days" />
          <Stat
            label="Written off"
            cents={totals.writtenOffCents}
            note={totals.writtenOffCents > 0 ? 'given up on' : 'none'}
          />
        </section>

        <section id="open-debts" className="shortcut-target" aria-label="Open debts" tabIndex={-1}>
          <DataTable
            // Wide rows become labeled cards at tablet and phone widths.
            cardsUntil="tablet"
            title="Open debts"
            noun="debts"
            action={<span className="muted small">Oldest first</span>}
            caption="Credit sales with money still owed"
            columns={DEBT_COLUMNS}
            empty="Nothing is outstanding."
            rows={open.map((sale) => {
              const overdue = sale.dueDate !== null && sale.dueDate < today;
              return {
                key: String(sale.id),
                foldLabel: `${sale.buyerName}, ${goodsOf(sale, business)}`,
                cells: {
                  buyer: <BuyerAndGoods name={sale.buyerName} goods={goodsOf(sale, business)} />,
                  out: (
                    <span className="nowrap">
                      <Day date={sale.businessDate} today={today} />
                      <span className="muted"> · {sale.ageDays}d</span>
                    </span>
                  ),
                  due:
                    sale.dueDate === null ? (
                      <span className="muted">—</span>
                    ) : overdue ? (
                      <span className="badge is-critical">
                        <Day date={sale.dueDate} today={today} />
                      </span>
                    ) : (
                      <Day date={sale.dueDate} today={today} />
                    ),
                  total: (
                    <>
                      {formatCents(sale.totalCents, business)}
                      {sale.returnedCents > 0 ? (
                        <span className="muted small">
                          {' '}
                          · {formatCents(sale.returnedCents, business)} returned
                        </span>
                      ) : null}
                    </>
                  ),
                  paid:
                    sale.paidCents === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      formatCents(sale.paidCents, business)
                    ),
                  outstanding: formatCents(sale.outstandingCents, business),
                  manage: (
                    <div className="financial-row-actions">
                      <PaymentForm
                        saleId={sale.id}
                        submissionKey={randomUUID()}
                        today={today}
                        buyerName={sale.buyerName}
                        context={`${goodsOf(sale, business)} · ${sale.businessDate} · ${formatCents(sale.outstandingCents, business)} outstanding. Record only money actually received.`}
                      />
                      <ReturnForm
                        line={returnable(sale)}
                        today={today}
                        submissionKey={randomUUID()}
                      />
                      {correcting || writingOff ? (
                        <div className="financial-maintenance">
                          <FinancialAction
                            trigger="Manage debt"
                            title={`Manage debt for ${sale.buyerName}`}
                            description={`${goodsOf(sale, business)} · ${sale.businessDate} · ${formatCents(sale.outstandingCents, business)} outstanding`}
                          >
                            <div className="stack">
                              {correcting && !sale.chargeLabel ? (
                                <Link
                                  href={correctionPath('credit-sale', sale.id)}
                                  className="small"
                                >
                                  Correct or void
                                </Link>
                              ) : null}
                              {writingOff ? (
                                <>
                                  <p className="muted small">
                                    Write off a real sale when you no longer expect payment.
                                  </p>
                                  <WriteOffForm
                                    id={sale.id}
                                    version={sale.version}
                                    businessDate={sale.businessDate}
                                    buyerName={sale.buyerName}
                                    outstandingCents={sale.outstandingCents}
                                  />
                                </>
                              ) : null}
                            </div>
                          </FinancialAction>
                        </div>
                      ) : null}
                    </div>
                  ),
                },
              };
            })}
            footer={{
              buyer: 'Total',
              outstanding: formatCents(totals.outstandingCents, business),
            }}
          />
        </section>

        <section>
          <DataTable
            title="Who owes what"
            noun="buyers"
            caption="Outstanding balance by buyer, largest first"
            columns={BUYER_COLUMNS}
            empty="Nobody owes anything."
            rows={byBuyer.map((buyer) => ({
              key: String(buyer.buyerId),
              cells: {
                buyer: buyer.buyerName,
                sales: buyer.openSales,
                oldest: (
                  <span className="nowrap">
                    <Day date={buyer.oldestDate} today={today} />
                    <span className="muted"> · {buyer.oldestAgeDays}d</span>
                  </span>
                ),
                outstanding: formatCents(buyer.outstandingCents, business),
              },
            }))}
            footer={{
              buyer: 'Total',
              outstanding: formatCents(totals.outstandingCents, business),
            }}
          />
        </section>

        {settled.length > 0 ? (
          <section>
            <DataTable
              title="Settled"
              noun="sales"
              action={<span className="muted small">Paid in full</span>}
              caption="Credit sales that have been paid off"
              columns={SETTLED_COLUMNS}
              rows={settled.map((sale) => ({
                key: String(sale.id),
                foldLabel: `${sale.buyerName}, ${goodsOf(sale, business)}`,
                quiet: true,
                cells: {
                  buyer: <BuyerAndGoods name={sale.buyerName} goods={goodsOf(sale, business)} />,
                  out: <Day date={sale.businessDate} today={today} />,
                  total: formatCents(sale.totalCents - sale.returnedCents, business),
                  manage: (
                    <ReturnForm
                      line={returnable(sale)}
                      today={today}
                      submissionKey={randomUUID()}
                    />
                  ),
                },
              }))}
            />
          </section>
        ) : null}

        {writtenOff.length > 0 ? (
          <section>
            <DataTable
              title="Written off"
              noun="sales"
              action={
                <span className="muted small">Not chased; payments received still count</span>
              }
              caption="Credit sales given up on as uncollectable"
              columns={WRITTEN_OFF_COLUMNS}
              rows={writtenOff.map((sale) => ({
                key: String(sale.id),
                foldLabel: `${sale.buyerName}, ${goodsOf(sale, business)}`,
                quiet: true,
                cells: {
                  buyer: <BuyerAndGoods name={sale.buyerName} goods={goodsOf(sale, business)} />,
                  out: <Day date={sale.businessDate} today={today} />,
                  collected: formatCents(sale.paidCents, business),
                  lost: formatCents(sale.outstandingCents, business),
                  reason: sale.writeOffReason ?? <span className="muted">—</span>,
                },
              }))}
            />
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
