import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { DataTable } from '@/components/data-table';
import { requireCapability } from '@/lib/auth/current';
import { requireFeature } from '@/lib/features';
import { amountText } from '@/lib/products';
import { formatLongDate } from '@/lib/reporting/days';
import { getStocktake } from '@/lib/revenue/stocktakes';
import { countSalesSummary } from '@/lib/revenue/count-sales';
import { formatCents } from '@/lib/money';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { ForgetDraft } from '../stocktake-form';
import { ForgetCountSalesDraft } from '../sales/count-sales-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Stock count' };

/** One saved count: what the books said, what was counted, and what changed. */
export default async function StocktakePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { id } = await params;
  const user = await requireCapability('revenue:read', `/stock/count/${id}`);
  await requireFeature('stock');
  if (!/^\d{1,15}$/.test(id)) notFound();
  const [shop, business, arrived] = await Promise.all([
    currentShop(),
    getBusinessSettings(),
    searchParams,
  ]);
  const count = await getStocktake(shop.id, Number(id));
  if (!count) notFound();
  if (count.kind === 'sales') {
    return (
      <AppShell user={user}>
        <SalesFromCount
          count={count}
          shop={shop}
          business={business}
          saved={Boolean(arrived.saved)}
          summary={await countSalesSummary(count.id)}
        />
      </AppShell>
    );
  }

  return (
    <AppShell user={user}>
      <main className="page">
        {arrived.saved ? <ForgetDraft shopId={shop.id} /> : null}
        <div className="page-head">
          <div>
            <p className="page-eyebrow">
              <Link href="/stock/count">Count stock</Link>
            </p>
            <h1>Count of {formatLongDate(count.businessDate)}</h1>
            <p>
              {count.lineCount} counted at {shop.name}, {count.differences} different from the books
              {count.createdByName ? `, by ${count.createdByName}` : ''}.
              {count.notes ? ` ${count.notes}` : ''}
            </p>
          </div>
        </div>
        {arrived.saved ? (
          <p className="success" role="status">
            Count saved. Each difference was adjusted with the reason “Recounted”.
          </p>
        ) : null}

        <section>
          <DataTable
            title="What was counted"
            caption={`The count of ${count.businessDate}, differences first`}
            columns={[
              { key: 'product', header: 'Product', lead: true },
              { key: 'expected', header: 'By the books', numeric: true, slip: 'meta' },
              { key: 'counted', header: 'Counted', numeric: true, slip: 'meta' },
              { key: 'difference', header: 'Difference', numeric: true },
            ]}
            rows={count.lines.map((line, index) => {
              const difference = Math.round((line.counted - line.expected) * 1000) / 1000;
              return {
                key: String(index),
                quiet: difference === 0,
                cells: {
                  product: line.productLabel,
                  expected: amountText(line.expected, line, business),
                  counted: amountText(line.counted, line, business),
                  difference:
                    difference === 0 ? (
                      <span className="muted">Matches</span>
                    ) : (
                      <>
                        {difference > 0 ? '+' : ''}
                        {amountText(difference, line, business)}
                        {line.settled ? null : (
                          <span className="muted small"> · adjustment voided</span>
                        )}
                      </>
                    ),
                },
              };
            })}
          />
        </section>
      </main>
    </AppShell>
  );
}

/**
 * Sales from a count (migration 0049): what the books said, what was left,
 * and what the rest was recorded as: sold, given away or damaged.
 */
function SalesFromCount({
  count,
  shop,
  business,
  saved,
  summary,
}: {
  count: NonNullable<Awaited<ReturnType<typeof getStocktake>>>;
  shop: { id: number; name: string };
  business: Awaited<ReturnType<typeof getBusinessSettings>>;
  saved: boolean;
  summary: Awaited<ReturnType<typeof countSalesSummary>>;
}) {
  const amount = (value: number, line: (typeof count.lines)[number]) =>
    value === 0 ? <span className="muted">—</span> : amountText(value, line, business);
  return (
    <main className="page">
      {saved ? <ForgetCountSalesDraft shopId={shop.id} /> : null}
      <div className="page-head">
        <div>
          <p className="page-eyebrow">
            <Link href="/stock/count/sales">Sales from a count</Link>
          </p>
          <h1>Sales of {formatLongDate(count.businessDate)}</h1>
          <p>
            {count.lineCount} counted at {shop.name}
            {count.createdByName ? `, by ${count.createdByName}` : ''}. {summary.sales}{' '}
            {summary.sales === 1 ? 'sale' : 'sales'} came to{' '}
            {formatCents(summary.takingsCents, business)}
            {summary.given > 0 ? `, and ${summary.given} given away` : ''}.
            {count.notes ? ` ${count.notes}` : ''}
          </p>
        </div>
        <div className="head-actions">
          <Link href={`/days/${count.businessDate}`} className="button secondary">
            Open the day
          </Link>
        </div>
      </div>
      {saved ? (
        <p className="success" role="status">
          Sales recorded. They are on the day’s page, and each can be corrected or voided there like
          any other sale.
        </p>
      ) : null}

      <section>
        <DataTable
          title="What was counted"
          caption={`Sales from the count of ${count.businessDate}, what sold first`}
          columns={[
            { key: 'product', header: 'Product', lead: true },
            { key: 'books', header: 'By the books', numeric: true, slip: 'meta' },
            { key: 'left', header: 'Left', numeric: true, slip: 'meta' },
            { key: 'sold', header: 'Sold', numeric: true },
            { key: 'given', header: 'Given away', numeric: true, slip: 'meta' },
            { key: 'damaged', header: 'Damaged', numeric: true, slip: 'meta' },
          ]}
          rows={count.lines.map((line, index) => {
            // What the books held before: what was left, and all that went.
            const books =
              Math.round((line.counted + line.sold + line.given + line.damaged) * 1000) / 1000;
            return {
              key: String(index),
              quiet: line.sold + line.given + line.damaged === 0,
              cells: {
                product: line.productLabel,
                books: amountText(books, line, business),
                left: amountText(line.counted, line, business),
                sold: amount(line.sold, line),
                given: amount(line.given, line),
                damaged: amount(line.damaged, line),
              },
            };
          })}
        />
      </section>
    </main>
  );
}
