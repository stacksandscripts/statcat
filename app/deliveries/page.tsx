import { getFeatures, requireFeature } from '@/lib/features';
import { randomUUID } from 'node:crypto';
import { CorrectionNotice } from '@/components/correction-notice';
import Link from 'next/link';
import { Day } from '@/components/day';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { correctionPath } from '@/lib/corrections/kinds';

import { getBrandPerformance, getPackReceipts, getPackTotals } from '@/lib/reporting/packs';
import { matchingPresets, presetsFor, resolveRange } from '@/lib/reporting/range';
import { formatDay } from '@/lib/reporting/days';
import { businessToday } from '@/lib/reporting/today';
import { RangePicker } from '@/components/range-picker';
import { AppShell } from '@/components/app-shell';
import { FinancialAction } from '@/components/financial-action';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { PackForm } from './delivery-forms';
import { currentShop } from '@/lib/shops/current';
import { listCatalogNames, listProducts, listProductTypes } from '@/lib/revenue/products';
import { getBusinessSettings } from '@/lib/settings/business';
import { sizeText } from '@/lib/products';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Delivery checks' };

const PAGE_SIZE = 25;

const BRAND_COLUMNS: Column[] = [
  { key: 'brand', header: 'Brand', lead: true },
  { key: 'receipts', header: 'Receipts', numeric: true, slip: 'meta' },
  { key: 'expected', header: 'Expected', numeric: true, slip: 'meta' },
  { key: 'actual', header: 'Received', numeric: true, slip: 'meta' },
  { key: 'short', header: 'Short', numeric: true, slip: 'meta' },
  { key: 'fill', header: 'Fill rate', numeric: true },
];

const RECEIPT_COLUMNS: Column[] = [
  { key: 'date', header: 'Received', lead: true },
  { key: 'brand', header: 'Brand', slip: 'plain' },
  { key: 'variety', header: 'Name', slip: 'plain' },
  { key: 'size', header: 'Size', slip: 'plain' },
  { key: 'expected', header: 'Expected', numeric: true, slip: 'meta' },
  { key: 'actual', header: 'Actual', numeric: true, slip: 'meta' },
  { key: 'short', header: 'Short', numeric: true, slip: 'meta' },
  { key: 'notes', header: 'Notes', slip: 'note' },
  { key: 'actions', header: '' },
];

export default async function DeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    page?: string;
    done?: string;
    entry?: string;
  }>;
}) {
  const user = await requireCapability('revenue:read', '/deliveries');
  await requireFeature('packs');
  const features = await getFeatures();

  const params = await searchParams;
  const today = await businessToday();
  const range = resolveRange(params, today);
  const shopId = (await currentShop()).id;

  const seesCost = can(user, 'cost:read');
  const [totals, brands, products, types, catalogNames, business] = await Promise.all([
    getPackTotals(shopId, range.from, range.to),
    getBrandPerformance(shopId, range.from, range.to),
    listProducts({ withCost: seesCost, shopId }),
    listProductTypes(),
    listCatalogNames(),
    getBusinessSettings(),
  ]);
  // A pack is one of a product's sizes, chosen from the
  // same catalog a sale is.
  const catalog = {
    products,
    types,
    seesCost,
    brands: catalogNames.brands,
    varieties: catalogNames.varieties,
  };
  const pageCount = Math.max(1, Math.ceil(totals.receipts / PAGE_SIZE));
  const requestedPage = typeof params.page === 'string' ? Number(params.page) : 1;
  const pageNumber =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? Math.min(requestedPage, pageCount)
      : 1;
  const offset = (pageNumber - 1) * PAGE_SIZE;
  const receipts = await getPackReceipts(shopId, range.from, range.to, PAGE_SIZE, offset);
  const presets = presetsFor(today);
  const canCorrect = can(user, 'revenue:correct');
  const rangeHref = (from: string, to: string) => `/deliveries?from=${from}&to=${to}`;
  const pageHref = (page: number) =>
    `${rangeHref(range.from, range.to)}${page > 1 ? `&page=${page}` : ''}#pack-receipts`;
  const fillRate = totals.fillRate === null ? '—' : `${Math.round(totals.fillRate * 1000) / 10}%`;

  function pagination(label: string) {
    return (
      <nav className="pack-receipt-pages" aria-label={label}>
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
  }

  return (
    <AppShell user={user}>
      <main className="page packs-page">
        <header className="page-head packs-heading">
          <p className="page-eyebrow">Trade</p>
          <h1>Delivery checks</h1>
          <FinancialAction
            trigger="Check a delivery"
            title="Check a delivery"
            description="Log what the supplier promised and what arrived."
          >
            <PackForm submissionKey={randomUUID()} today={today} catalog={catalog} />
          </FinancialAction>
          <p>
            {range.from === range.to
              ? formatDay(range.from)
              : `${formatDay(range.from)} to ${formatDay(range.to)}`}
            {features.stock ? (
              <>
                {' · '}
                <Link href="/stock">Sellable stock</Link>
              </>
            ) : null}
          </p>
        </header>

        <CorrectionNotice done={params.done} entry={params.entry} />

        {range.notice ? (
          <p className="notice" role="status">
            {range.notice}
          </p>
        ) : null}

        <RangePicker
          action="/deliveries"
          label="Delivery check range"
          range={range}
          today={today}
          presets={presets}
          current={matchingPresets(presets, { from: range.from, to: range.to })}
        />

        <section className="stats headline-totals" aria-label="Inventory totals">
          <Stat
            label="Units received"
            value={totals.actualUnits.toLocaleString()}
            note={`${totals.expectedUnits.toLocaleString()} expected`}
          />
          <Stat
            label="Units missing"
            value={totals.shortUnits.toLocaleString()}
            note={
              totals.shortReceipts > 0
                ? `across ${totals.shortReceipts.toLocaleString()} ${totals.shortReceipts === 1 ? 'receipt' : 'receipts'}`
                : totals.receipts > 0
                  ? 'every delivery complete'
                  : undefined
            }
          />
          <Stat label="Fill rate" value={fillRate} lead />
        </section>

        <section className="pack-suppliers" aria-label="Supplier performance">
          <DataTable
            title="By supplier"
            action={<span className="muted small">Worst shortfall first</span>}
            caption={`Delivery checks by brand between ${range.from} and ${range.to}`}
            columns={BRAND_COLUMNS}
            ledger={{ figure: 'fill', noun: 'suppliers', preview: 5 }}
            empty="No receipts in this range."
            rows={brands.map((brand) => ({
              key: brand.brandName,
              label: (
                <>
                  {brand.brandName}
                  {brand.shortUnits > 0 ? (
                    <span className="ledger-note">
                      <span className="badge is-critical">
                        {brand.shortUnits.toLocaleString()} short
                      </span>
                    </span>
                  ) : null}
                </>
              ),
              cells: {
                brand: brand.brandName,
                receipts: brand.receipts,
                expected: brand.expectedUnits,
                actual: brand.actualUnits,
                short:
                  brand.shortUnits > 0 ? (
                    <span className="badge is-critical">{brand.shortUnits}</span>
                  ) : (
                    <span className="muted">—</span>
                  ),
                fill: `${Math.round(brand.fillRate * 1000) / 10}%`,
              },
            }))}
            footer={{
              brand: 'Total',
              receipts: totals.receipts,
              expected: totals.expectedUnits,
              actual: totals.actualUnits,
              short: totals.shortUnits || '—',
              fill: fillRate,
            }}
          />
        </section>

        <section className="pack-receipts" aria-labelledby="pack-receipts">
          <DataTable
            title="Receipts"
            headingId="pack-receipts"
            action={
              <div className="pack-receipt-toolbar">
                <p className="muted small">
                  {receipts.length > 0
                    ? `Showing ${(offset + 1).toLocaleString()}–${(offset + receipts.length).toLocaleString()} of ${totals.receipts.toLocaleString()} receipts`
                    : 'No receipts'}
                </p>
                {pageCount > 1 ? pagination('Receipt pages') : null}
              </div>
            }
            caption={`Individual delivery checks between ${range.from} and ${range.to}`}
            columns={RECEIPT_COLUMNS}
            ledger={{ figure: 'actual', noun: 'receipts', preview: PAGE_SIZE }}
            empty="No delivery checks in this range."
            rows={receipts.map((row) => {
              const missing = row.expectedQuantity - row.actualQuantity;
              return {
                key: String(row.id),
                label: (
                  <>
                    {row.brandName}
                    <span className="ledger-note">
                      <Day date={row.businessDate} today={today} />
                      {missing > 0 ? ` · ${missing.toLocaleString()} short` : null}
                    </span>
                  </>
                ),
                cells: {
                  date: <Day date={row.businessDate} today={today} />,
                  brand: row.brandName,
                  variety: row.varietyName,
                  size: (
                    <>
                      {sizeText({ label: row.sizeLabel, amount: row.sizeAmount }, row, business)}
                      <span className="muted"> · {row.typeName}</span>
                    </>
                  ),
                  expected: row.expectedQuantity,
                  actual: (
                    <>
                      {row.actualQuantity}
                      <span className="pack-ledger-unit"> received</span>
                    </>
                  ),
                  // The shortfall is the reason this record exists, so it is
                  // called out rather than left to be worked out.
                  short:
                    missing > 0 ? (
                      <span className="badge is-critical">{missing} short</span>
                    ) : (
                      <span className="muted">—</span>
                    ),
                  notes: row.notes ?? <span className="muted">—</span>,
                  // Correcting and voiding are for administrators and the
                  // owner, on the receipt's own page.
                  actions: canCorrect ? (
                    <Link href={correctionPath('pack', row.id)} className="small">
                      Correct or void
                    </Link>
                  ) : undefined,
                },
              };
            })}
          />
          {pageCount > 1 && receipts.length === PAGE_SIZE ? (
            <div className="pack-receipt-footer">
              {pagination('Receipt pages at end of ledger')}
            </div>
          ) : null}
        </section>
      </main>
    </AppShell>
  );
}
