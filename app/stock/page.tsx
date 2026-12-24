import { formatDay } from '@/lib/reporting/days';
import { countOf } from '@/lib/count';
import { getFeatures, requireFeature } from '@/lib/features';
import { randomUUID } from 'node:crypto';
import { getBusinessSettings } from '@/lib/settings/business';
import { listTaxRates } from '@/lib/settings/tax-rates';
import Link from 'next/link';
import { Day } from '@/components/day';
import { CorrectionNotice } from '@/components/correction-notice';
import { ActionSheet } from '@/components/action-sheet';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';
import { FinancialAction } from '@/components/financial-action';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { correctionPath } from '@/lib/corrections/kinds';
import { formatCents } from '@/lib/money';
import {
  listCatalogNames,
  listProducts,
  listProductTypes,
  listStockMovements,
} from '@/lib/revenue/products';
import { businessToday } from '@/lib/reporting/today';
import { currentShops } from '@/lib/shops/current';
import { tradingShops } from '@/lib/shops/shops';
import {
  ADJUSTMENT_REASON_TEXT,
  amountText,
  amountUnitSymbol,
  byMeasureLabel,
  costBasis,
  costPer,
  costUnitSymbol,
  isMeasured,
  priceUnitOf,
  productLabel,
  sizeText,
  unitSymbol,
  type Measure,
  type ProductVariant,
  type UnitKind,
} from '@/lib/products';
import {
  AdjustStockForm,
  OnHand,
  ProductActiveForm,
  ProductCostForm,
  ProductPricesForm,
  ReceiveStockForm,
  TransferStockForm,
  VariantsPanel,
} from './stock-forms';
import {
  AddProductSizeForm,
  AddProductTypeForm,
  CatalogRowActiveForm,
  ProductTypeTaxForm,
} from './type-forms';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Stock' };

const PRODUCT_COLUMNS: Column[] = [
  { key: 'product', header: 'Product', lead: true },
  { key: 'onHand', header: 'On hand', numeric: true, slip: 'figure' },
  { key: 'actions', header: '', fold: true },
];

/** The owner's view adds what each costs, and sets it (migration 0034). */
const OWNER_PRODUCT_COLUMNS: Column[] = [
  PRODUCT_COLUMNS[0]!,
  PRODUCT_COLUMNS[1]!,
  { key: 'value', header: 'At cost', numeric: true, slip: 'meta', fold: true },
  { key: 'cost', header: 'Cost', fold: true },
  PRODUCT_COLUMNS[2]!,
];

const TYPE_COLUMNS: Column[] = [
  { key: 'type', header: 'Type', lead: true },
  { key: 'unit', header: 'Sold' },
  { key: 'sizes', header: 'Sizes', fold: true },
  { key: 'actions', header: '', fold: true },
];

const MOVEMENT_COLUMNS: Column[] = [
  { key: 'date', header: 'Date', lead: true },
  { key: 'product', header: 'Product', slip: 'note' },
  { key: 'kind', header: 'Entry', slip: 'plain', fold: true },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'shop', header: 'Shop', fold: true },
  { key: 'notes', header: 'Notes', slip: 'note', fold: true },
  { key: 'actions', header: '', fold: true },
];

/**
 * Products and their types, shared by every shop, and this shop's stock of
 * each (migration 0010).
 *
 * Stock comes in here, is counted again here, and is moved here to another
 * shop; sales take it out from the day and credit pages. Each product's stock is in its type's unit, grams or
 * units, and the two are never added together. What each product costs, and
 * stock valued at it, are the owner's to see.
 */
/** A product's variants as the catalog lists them: the ones still offered. */
function activeVariants(product: { variants?: readonly ProductVariant[] | undefined }) {
  return (product.variants ?? []).filter((variant) => variant.isActive);
}

/** "kg, cost per kg" or "ml, cost per L": a measured type's two units. */
function typeUnits(type: Measure): string {
  return `${amountUnitSymbol(type)}, cost per ${costUnitSymbol(type)}`;
}

export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; entry?: string; retired?: string; q?: string }>;
}) {
  const business = await getBusinessSettings();
  const user = await requireCapability('revenue:read', '/stock');
  await requireFeature('stock');
  const features = await getFeatures();
  const params = await searchParams;
  const seesCost = can(user, 'cost:read');
  const showRetired = params.retired === '1';
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  const searchTerms = query.toLowerCase().split(/\s+/).filter(Boolean);
  function catalogHref(retired: boolean, term: string) {
    const search = new URLSearchParams();
    if (retired) search.set('retired', '1');
    if (term) search.set('q', term);
    return `/stock${search.size ? `?${search}` : ''}#stock-products`;
  }
  const today = await businessToday();

  // Stock is kept per shop (migration 0010): this page is this shop's.
  // Stock may be sent to any trading shop, including one this person does
  // not work at (migration 0018): only the shop it leaves is theirs to check.
  const { shop, shops, everyShop } = await currentShops();
  // Someone kept to some shops sees stock in theirs only: no totals across
  // every shop, and only the entries made in, or moved into, their shops.
  const everywhere = shops.length === everyShop.length;
  const [products, movements, names, allTypes] = await Promise.all([
    listProducts({ active: !showRetired, withCost: seesCost, shopId: shop.id }),
    listStockMovements({
      withCost: seesCost,
      shopIds: everywhere ? undefined : shops.map(({ id }) => id),
    }),
    listCatalogNames(),
    listProductTypes({ active: false }),
  ]);
  // Where stock can be moved to: every other shop still trading.
  const otherShops = tradingShops(everyShop).filter((each) => each.id !== shop.id);
  const types = allTypes.filter((type) => type.isActive);
  const visibleProducts = products.filter((product) => {
    // A variant's label finds its product: "red" finds the tee in Red.
    const label = [productLabel(product), ...(product.variants ?? []).map((v) => v.label)]
      .join(' ')
      .toLowerCase();
    return searchTerms.every((term) => label.includes(term));
  });
  const active = products.filter((product) => product.isActive);
  const catalog = {
    products: active,
    types,
    seesCost,
    brands: names.brands,
    varieties: names.varieties,
  };

  // Grams and units are kept apart: a total is only ever of one unit.
  const onHandOf = (unitKind: UnitKind) =>
    active
      .filter((product) => product.unitKind === unitKind)
      .reduce((sum, product) => sum + Math.max(product.onHand, 0), 0);
  const onHandGrams = onHandOf('weight');
  // One weight unit across every weight type is shown in it; mixed, in grams.
  const weightUnits = new Set(
    active.filter((p) => p.unitKind === 'weight').map((p) => p.measureUnit ?? 'g'),
  );
  const weightMeasure = {
    unitKind: 'weight' as const,
    measureUnit: weightUnits.size === 1 ? [...weightUnits][0]! : ('g' as const),
    costUnit: 'g' as const,
  };
  // Volume the same way, in millilitres when mixed; shown only when there is any.
  const volumeTypes = active.filter((p) => p.unitKind === 'volume');
  const volumeUnits = new Set(volumeTypes.map((p) => p.measureUnit ?? 'ml'));
  const volumeMeasure = {
    unitKind: 'volume' as const,
    measureUnit: volumeUnits.size === 1 ? [...volumeUnits][0]! : ('ml' as const),
    costUnit: 'ml' as const,
  };
  const onHandMillilitres = onHandOf('volume');
  const onHandUnits = onHandOf('count');
  const outOfStock = active.filter((product) => product.onHand <= 0).length;
  const valueOf = (product: (typeof products)[number]) =>
    typeof product.costCents !== 'number'
      ? null
      : Math.round(
          (product.costCents * Math.max(product.onHand, 0)) /
            costBasis(product, business.gramsPerOunce),
        );
  const stockValueCents = active.reduce((sum, product) => sum + (valueOf(product) ?? 0), 0);
  const uncosted = active.filter((p) => typeof p.costCents !== 'number' && p.onHand > 0).length;
  const mayCorrect = can(user, 'revenue:correct');
  const mayRetire = can(user, 'reference:edit');
  const mayPrice = can(user, 'prices:edit');
  // Sales tax on a type is the owner's choice, as every tax choice is.
  const mayTax = can(user, 'settings:edit');
  const taxRates = await listTaxRates();

  /** The tax a type's sales charge off an invoice, said after how it is sold. */
  function taxOf(type: { taxRateId: number | null }): string {
    const rate = taxRates.find((r) => r.id === type.taxRateId);
    return rate ? ` · ${rate.name} ${rate.percent}%` : '';
  }

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Trade</p>
            <h1>Stock</h1>
            <p>
              What {shop.name} has to sell. Each shop keeps its own stock
              {otherShops.length > 0 ? '; move stock between them here' : ''}.
              {features.packs ? (
                <>
                  {' '}
                  Use <Link href="/deliveries">Delivery checks</Link> to track short supplier
                  deliveries.
                </>
              ) : null}
            </p>
          </div>
          <div className="head-actions">
            <FinancialAction
              trigger="Receive stock"
              title="Receive stock"
              description={`Add stock received at ${shop.name}.`}
              anchor="receive-stock"
            >
              <ReceiveStockForm submissionKey={randomUUID()} today={today} catalog={catalog} />
            </FinancialAction>
            {otherShops.length > 0 ? (
              <FinancialAction
                trigger="Move stock"
                anchor="move-stock"
                title="Move stock to another shop"
                description={`Stock leaves ${shop.name} and arrives at the shop you choose.`}
              >
                <TransferStockForm
                  submissionKey={randomUUID()}
                  today={today}
                  catalog={catalog}
                  shops={otherShops.map(({ id, name }) => ({ id, name }))}
                />
              </FinancialAction>
            ) : null}
            <Link href="/stock/count" className="button secondary">
              Count stock
            </Link>
            <Link href="/stock/count/sales" className="button secondary">
              Sales from a count
            </Link>
            <FinancialAction
              trigger="Adjust count"
              anchor="adjust-count"
              title="Adjust a count"
              description="Record the difference between the physical count and the stock shown."
            >
              <AdjustStockForm submissionKey={randomUUID()} today={today} catalog={catalog} />
            </FinancialAction>
            <ActionSheet
              label="More to do with stock"
              title="Stock"
              choices={[
                ...(otherShops.length > 0
                  ? [
                      {
                        label: 'Move stock',
                        hint: `Send stock from ${shop.name} to another shop`,
                        href: '#move-stock',
                      },
                    ]
                  : []),
                {
                  label: 'Count stock',
                  hint: 'Count the shelf and bring the books to it',
                  href: '/stock/count',
                },
                {
                  label: 'Sales from a count',
                  hint: 'Count what is left to work out what sold',
                  href: '/stock/count/sales',
                },
                {
                  label: 'Adjust count',
                  hint: 'Put one product right',
                  href: '#adjust-count',
                },
              ]}
            />
          </div>
        </div>

        <CorrectionNotice done={params.done} entry={params.entry} />

        <section className="stats" aria-label="Stock totals">
          <Stat
            label="By weight"
            value={amountText(onHandGrams, weightMeasure, business)}
            note={`on hand at ${shop.name}`}
            lead
          />
          {volumeTypes.length > 0 ? (
            <Stat
              label="By volume"
              value={amountText(onHandMillilitres, volumeMeasure, business)}
              note={`on hand at ${shop.name}`}
            />
          ) : null}
          <Stat
            label="By count"
            value={amountText(onHandUnits, 'count', business)}
            note={`on hand at ${shop.name}`}
          />
          <Stat label="Products" value={active.length.toLocaleString()} />
          <Stat
            label="Out of stock"
            value={outOfStock.toLocaleString()}
            note={outOfStock > 0 ? 'products with nothing on hand' : 'every product has stock'}
          />
          {seesCost ? (
            <Stat
              label="Stock at cost"
              cents={stockValueCents}
              note={
                uncosted > 0
                  ? `${countOf(uncosted, 'product')} without a cost`
                  : 'what is on hand cost'
              }
            />
          ) : null}
        </section>

        <section className="stack" aria-label="Product catalog">
          <form
            id="stock-products"
            action="/stock#stock-products"
            method="get"
            className="toolbar stock-catalog-search shortcut-target"
            aria-label="Search stock catalog"
            tabIndex={-1}
            key={query}
          >
            {showRetired ? <input type="hidden" name="retired" value="1" /> : null}
            <div className="field">
              <label htmlFor="stock-query">Find a product</label>
              <input
                id="stock-query"
                type="search"
                name="q"
                placeholder="Brand, name or type"
                defaultValue={query}
                maxLength={120}
              />
            </div>
            <button className="secondary" type="submit">
              Search
            </button>
            {query ? (
              <Link href={catalogHref(showRetired, '')} className="button secondary">
                Clear search
              </Link>
            ) : null}
          </form>
          <DataTable
            title="Products"
            noun="products"
            action={
              <Link href={catalogHref(!showRetired, query)} className="small">
                {showRetired ? 'Hide retired' : 'Show retired'}
              </Link>
            }
            caption="Products and the stock on hand of each"
            columns={seesCost ? OWNER_PRODUCT_COLUMNS : PRODUCT_COLUMNS}
            cardsUntil={seesCost ? 'tablet' : undefined}
            empty={
              query
                ? 'No products match this search.'
                : 'No products yet. Add one when receiving stock or recording a sale.'
            }
            rows={visibleProducts.map((product) => {
              const label = productLabel(product);
              const value = valueOf(product);
              const cost = product.costCents ?? null;
              return {
                key: String(product.id),
                foldLabel: label,
                cells: {
                  product: (
                    <>
                      {label}
                      {product.isActive ? null : (
                        <>
                          {' '}
                          <span className="badge">Retired</span>
                        </>
                      )}
                      {activeVariants(product).length > 0 ? (
                        <span className="variant-stock muted small">
                          {activeVariants(product)
                            .map(
                              (variant) =>
                                `${variant.label} ${amountText(variant.onHand, product, business)}`,
                            )
                            .join(' · ')}
                        </span>
                      ) : null}
                    </>
                  ),
                  onHand: (
                    <OnHand
                      amount={product.onHand}
                      measure={product}
                      allShops={
                        otherShops.length > 0 && everywhere ? product.onHandAllShops : undefined
                      }
                    />
                  ),
                  ...(seesCost
                    ? {
                        value:
                          value === null ? (
                            <span className="muted">—</span>
                          ) : (
                            formatCents(value, business)
                          ),
                        cost:
                          cost === null ? (
                            <span className="muted">Not set</span>
                          ) : (
                            `${formatCents(cost, business)} per ${costPer(product)}`
                          ),
                      }
                    : {}),
                  actions:
                    seesCost || mayRetire || mayPrice ? (
                      <FinancialAction
                        trigger="Manage product"
                        title={label}
                        description={
                          product.isActive
                            ? 'Manage this product in the shared catalog.'
                            : 'This product is retired.'
                        }
                      >
                        <div className="stack">
                          {seesCost ? (
                            <ProductCostForm
                              id={product.id}
                              version={product.version}
                              label={label}
                              measure={product}
                              costCents={cost}
                            />
                          ) : null}
                          {mayPrice ? (
                            <ProductPricesForm
                              productId={product.id}
                              label={label}
                              sizes={(
                                allTypes.find((type) => type.id === product.typeId)?.sizes ?? []
                              ).filter((size) => size.isActive)}
                              perUnit={
                                isMeasured(product.unitKind)
                                  ? unitSymbol(priceUnitOf(product))
                                  : null
                              }
                              measureLabel={byMeasureLabel(product.unitKind)}
                              prices={product.prices ?? []}
                            />
                          ) : null}
                          {mayRetire ? (
                            <VariantsPanel
                              productId={product.id}
                              label={label}
                              measure={product}
                              onHand={product.onHand}
                              variants={product.variants ?? []}
                            />
                          ) : null}
                          {mayRetire ? (
                            <ProductActiveForm
                              id={product.id}
                              version={product.version}
                              label={label}
                              active={product.isActive}
                            />
                          ) : null}
                        </div>
                      </FinancialAction>
                    ) : null,
                },
              };
            })}
          />
        </section>

        <section className="stack" aria-label="Product types">
          <DataTable
            title="Product types"
            noun="types"
            action={
              mayRetire ? (
                <FinancialAction
                  trigger="Add type"
                  title="Add a product type"
                  description="A type groups products and says whether they are sold by weight, by volume or by count."
                >
                  <AddProductTypeForm />
                </FinancialAction>
              ) : null
            }
            caption="What products can be, how each is sold, and the sizes it is sold in"
            columns={TYPE_COLUMNS}
            cardsUntil="tablet"
            empty={
              mayRetire
                ? 'No product types yet. Add one, such as Coffee by weight, Olive oil by volume or Soap by count, before adding products.'
                : 'No product types yet.'
            }
            rows={allTypes
              .filter((type) => type.isActive || showRetired)
              .map((type) => ({
                key: String(type.id),
                foldLabel: type.name,
                cells: {
                  type: type.isActive ? (
                    type.name
                  ) : (
                    <>
                      {type.name} <span className="badge">Retired</span>
                    </>
                  ),
                  unit: `${isMeasured(type.unitKind) ? `${byMeasureLabel(type.unitKind)} · ${typeUnits(type)}` : 'By count'}${taxOf(type)}`,
                  sizes:
                    type.sizes.length === 0 ? (
                      <span className="muted">None yet</span>
                    ) : (
                      type.sizes
                        .map(
                          (size) =>
                            `${sizeText(size, type, business)}${size.isActive ? '' : ' (retired)'}`,
                        )
                        .join(', ')
                    ),
                  actions: mayRetire ? (
                    <FinancialAction
                      trigger="Manage type"
                      title={type.name}
                      description={
                        isMeasured(type.unitKind)
                          ? `Sold by ${type.unitKind} (${typeUnits(type)}), in the sizes below.`
                          : 'Sold by count: each, and in the packs below.'
                      }
                    >
                      <div className="stack">
                        <section className="stack" aria-label={`Sizes of ${type.name}`}>
                          <p className="muted small">
                            Sizes, in the order sales offer them. A retired size stays on the sales
                            already made in it.
                          </p>
                          {type.sizes.length === 0 ? (
                            <p className="muted">None yet. Add the first below.</p>
                          ) : (
                            type.sizes.map((size) => (
                              <div key={size.id} className="size-row">
                                <span className={size.isActive ? undefined : 'muted'}>
                                  {sizeText(size, type, business)}
                                  {size.isActive ? null : ' (retired)'}
                                </span>
                                <CatalogRowActiveForm
                                  table="product_sizes"
                                  id={size.id}
                                  version={size.version}
                                  label={`${type.name} ${size.label}`}
                                  active={size.isActive}
                                />
                              </div>
                            ))
                          )}
                          <AddProductSizeForm
                            typeId={type.id}
                            typeName={type.name}
                            measure={type}
                          />
                        </section>
                        {mayTax && taxRates.length > 0 ? (
                          <ProductTypeTaxForm
                            typeId={type.id}
                            typeName={type.name}
                            version={type.version}
                            taxRateId={type.taxRateId}
                            rates={taxRates}
                            pricesIncludeTax={business.pricesIncludeTax}
                          />
                        ) : null}
                        <div className="size-row size-row-type">
                          <span className="muted small">
                            {type.isActive
                              ? 'Retiring the type keeps it off new products. Its products still sell.'
                              : 'This type is retired from new products.'}
                          </span>
                          <CatalogRowActiveForm
                            table="product_types"
                            id={type.id}
                            version={type.version}
                            label={type.name}
                            active={type.isActive}
                            noun="type"
                          />
                        </div>
                      </div>
                    </FinancialAction>
                  ) : null,
                },
              }))}
          />
        </section>

        <section>
          <DataTable
            title="Stock entries"
            noun="entries"
            action={<span className="muted small">Most recent first</span>}
            caption={
              everywhere
                ? 'Stock received, moved and adjusted, in every shop'
                : 'Stock received, moved and adjusted, in the shops you work at'
            }
            columns={MOVEMENT_COLUMNS}
            cardsUntil="tablet"
            empty="No stock has been received yet. Use Receive stock above when a delivery comes in."
            rows={movements.map((movement) => {
              const sameShop = movement.shopId === shop.id;
              return {
                key: String(movement.id),
                foldLabel: `${movement.productLabel}, ${formatDay(movement.businessDate)}`,
                cells: {
                  date: <Day date={movement.businessDate} today={today} />,
                  product: movement.productLabel,
                  kind:
                    movement.kind === 'receipt' ? (
                      <>
                        <span className="nowrap">Received</span>
                        {seesCost && typeof movement.costCents === 'number' ? (
                          <span className="muted">
                            {' '}
                            · {formatCents(movement.costCents, business)}/{costUnitSymbol(movement)}
                          </span>
                        ) : null}
                      </>
                    ) : movement.kind === 'transfer' ? (
                      <>
                        <span className="nowrap">Moved to</span> {movement.toShopName}
                      </>
                    ) : movement.kind === 'return' ? (
                      // Put back by a return (migration 0029), and changed only with it.
                      <span className="nowrap">Returned</span>
                    ) : (
                      <>
                        <span className="nowrap">Adjusted</span>
                        {movement.reason ? (
                          <span className="muted">
                            {' '}
                            · {ADJUSTMENT_REASON_TEXT[movement.reason]}
                          </span>
                        ) : null}
                      </>
                    ),
                  amount: `${movement.kind === 'adjustment' && movement.amount > 0 ? '+' : ''}${amountText(movement.amount, movement, business)}`,
                  shop: <span className="nowrap">{movement.shopName}</span>,
                  notes: movement.notes ?? <span className="muted">—</span>,
                  actions:
                    !mayCorrect || movement.kind === 'return' ? null : sameShop ? (
                      <Link href={correctionPath('stock', movement.id)} className="small">
                        Correct or void
                      </Link>
                    ) : (
                      <Link href="/shop" className="small names-shop">
                        Switch to {movement.shopName} to correct
                      </Link>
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
