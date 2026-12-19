import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { DataTable } from '@/components/data-table';
import { requireCapability } from '@/lib/auth/current';
import { requireFeature } from '@/lib/features';
import { amountText } from '@/lib/products';
import { formatLongDate } from '@/lib/reporting/days';
import { getStocktake } from '@/lib/revenue/stocktakes';
import { getBusinessSettings } from '@/lib/settings/business';
import { currentShop } from '@/lib/shops/current';
import { ForgetDraft } from '../stocktake-form';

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
