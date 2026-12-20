import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { requireCapability } from '@/lib/auth/current';
import { requireFeature } from '@/lib/features';
import { isMeasured, productLabel, savedPrice } from '@/lib/products';
import { listProducts, listProductTypes } from '@/lib/revenue/products';
import { stockOnHandOn } from '@/lib/revenue/stocktakes';
import { businessToday } from '@/lib/reporting/today';
import { currentShop } from '@/lib/shops/current';
import { CountSalesForm, type CountSalesRow } from './count-sales-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Sales from a count' };

/**
 * Sales from a count (migration 0049): for a shop that counts what is left
 * at the end of the day instead of entering each sale, such as a bar at
 * closing or a market stall. What is gone since the books was sold, given
 * away or damaged, and the sales are recorded at the saved prices.
 */
export default async function CountSalesPage({
  searchParams,
}: {
  searchParams: Promise<{ on?: string }>;
}) {
  const user = await requireCapability('revenue:write', '/stock/count/sales');
  await requireFeature('stock');
  const shop = await currentShop();
  const [products, types, today, params] = await Promise.all([
    listProducts({ active: true, shopId: shop.id }),
    listProductTypes(),
    businessToday(),
    searchParams,
  ]);
  // The day the sales go on: "today" as the business's day runs, so a count
  // at 4am after a night's trade is the night's when the day ends later.
  const countedOn = isDay(params.on) ? params.on : today;
  const books = await stockOnHandOn(shop.id, countedOn);
  // A counted product sells by its type's "Each"; a weighed one by weight.
  const eachOf = new Map(
    types.map((type) => [
      type.id,
      type.sizes.find((size) => size.amount === 1 && size.isActive)?.id ?? null,
    ]),
  );

  const rows: CountSalesRow[] = products.flatMap((product): CountSalesRow[] => {
    const measure = {
      unitKind: product.unitKind,
      measureUnit: product.measureUnit,
      costUnit: product.costUnit,
    };
    const each = product.unitKind === 'count' ? (eachOf.get(product.typeId) ?? null) : null;
    const sellable = isMeasured(product.unitKind) || each !== null;
    const price = savedPrice(product, isMeasured(product.unitKind) ? null : (each ?? -1));
    const base = {
      productId: product.id,
      label: productLabel(product),
      measure,
      savedPriceCents: price,
      sellable,
    };
    const variants = (product.variants ?? []).filter((variant) => variant.isActive);
    if (variants.length === 0) {
      return [
        {
          ...base,
          key: String(product.id),
          variantId: null,
          variantLabel: null,
          onHand: books.get(String(product.id)) ?? 0,
        },
      ];
    }
    return variants.map((variant) => ({
      ...base,
      key: `${product.id}:${variant.id}`,
      variantId: variant.id,
      variantLabel: variant.label,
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
            <h1>Sales from a count</h1>
            <p>
              At the end of the day, count what is left at {shop.name} and type it beside each
              product. What is gone, less anything given away or damaged, is recorded as sold at the
              price shown. For a shop that does not enter each sale as it happens.
            </p>
          </div>
          <div className="head-actions">
            <Link href={`/days/${countedOn}`} className="button secondary">
              Open the day
            </Link>
          </div>
        </div>

        <section className="panel">
          <div className="panel-body">
            {rows.length === 0 ? (
              <p className="empty">
                There are no products to count yet. Add them, and receive their stock, under{' '}
                <Link href="/stock">Stock</Link>.
              </p>
            ) : (
              <CountSalesForm
                rows={rows}
                countedOn={countedOn}
                shopId={shop.id}
                submissionKey={randomUUID()}
              />
            )}
          </div>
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
