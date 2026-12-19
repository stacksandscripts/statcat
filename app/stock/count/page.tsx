import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { DataTable } from '@/components/data-table';
import { Day } from '@/components/day';
import { requireCapability } from '@/lib/auth/current';
import { requireFeature } from '@/lib/features';
import { productLabel } from '@/lib/products';
import { listProducts } from '@/lib/revenue/products';
import { listStocktakes, stockOnHandOn } from '@/lib/revenue/stocktakes';
import { businessToday } from '@/lib/reporting/today';
import { currentShop } from '@/lib/shops/current';
import { StocktakeForm, type CountRow } from './stocktake-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Count stock' };

/**
 * A stocktake (migration 0030): the whole shelf counted in one list, the
 * differences adjusted together with the reason "Recounted", and the counts
 * kept to look back on.
 */
export default async function CountStockPage({
  searchParams,
}: {
  searchParams: Promise<{ on?: string }>;
}) {
  const user = await requireCapability('revenue:read', '/stock/count');
  await requireFeature('stock');
  const shop = await currentShop();
  const [products, counts, today, params] = await Promise.all([
    listProducts({ active: true, shopId: shop.id }),
    listStocktakes(shop.id),
    businessToday(),
    searchParams,
  ]);
  // The day being counted: what the books say is the stock at the end of it,
  // as the database will compare the count when it is saved (migration 0041).
  const countedOn = isDay(params.on) ? params.on : today;
  const books = await stockOnHandOn(shop.id, countedOn);
  // A product with variants is counted by variant, as it is received and sold.
  const rows: CountRow[] = products.flatMap((product): CountRow[] => {
    const measure = {
      unitKind: product.unitKind,
      measureUnit: product.measureUnit,
      costUnit: product.costUnit,
    };
    const variants = (product.variants ?? []).filter((variant) => variant.isActive);
    if (variants.length === 0) {
      return [
        {
          key: String(product.id),
          productId: product.id,
          variantId: null,
          label: productLabel(product),
          variantLabel: null,
          measure,
          onHand: books.get(String(product.id)) ?? 0,
        },
      ];
    }
    return variants.map((variant) => ({
      key: `${product.id}:${variant.id}`,
      productId: product.id,
      variantId: variant.id,
      label: productLabel(product),
      variantLabel: variant.label,
      measure,
      onHand: books.get(`${product.id}:${variant.id}`) ?? 0,
    }));
  });

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">
              <Link href="/stock">Stock</Link>
            </p>
            <h1>Count stock</h1>
            <p>
              Count what is on the shelf at {shop.name} and type it beside each product. Saving
              brings the books to your count and keeps a record of what differed. If what is gone
              was sold, use <Link href="/stock/count/sales">Sales from a count</Link> instead.
            </p>
          </div>
        </div>

        <section className="panel">
          <div className="panel-body">
            {rows.length === 0 ? (
              <p className="empty">There are no products to count yet.</p>
            ) : (
              <StocktakeForm
                rows={rows}
                countedOn={countedOn}
                shopId={shop.id}
                submissionKey={randomUUID()}
              />
            )}
          </div>
        </section>

        <section>
          <DataTable
            title="Earlier counts"
            caption={`Stock counts at ${shop.name}, newest first`}
            columns={[
              { key: 'date', header: 'Counted on', lead: true },
              { key: 'lines', header: 'Counted', numeric: true, slip: 'meta' },
              { key: 'differences', header: 'Differed', numeric: true, slip: 'meta' },
              { key: 'by', header: 'By' },
            ]}
            empty="No counts yet. Count what is on the shelves with the form on this page, and any difference is saved as an adjustment."
            rows={counts.map((count) => ({
              key: String(count.id),
              cells: {
                date: (
                  <>
                    <Link href={`/stock/count/${count.id}`}>
                      <Day date={count.businessDate} today={today} />
                    </Link>
                    {count.kind === 'sales' ? (
                      <span className="muted small"> · sales from a count</span>
                    ) : null}
                  </>
                ),
                lines: count.lineCount,
                differences: count.differences,
                by: count.createdByName ?? <span className="muted">—</span>,
              },
            }))}
          />
        </section>
      </main>
    </AppShell>
  );
}

/** A real calendar day written YYYY-MM-DD. */
function isDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}
