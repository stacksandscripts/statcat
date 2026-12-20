'use client';

import { useBusinessFormat } from '@/components/business-format';
import { useActionState, useEffect, useRef, useState } from 'react';
import { useKeptForm } from '@/components/use-kept-form';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { ProductPicker, type Catalog, type ProductChoice } from '@/components/product-picker';
import { textOf } from '@/components/entry-summary';
import { VariantField } from '@/components/variant-field';
import {
  amountText,
  amountUnitSymbol,
  ADJUSTMENT_REASONS,
  ADJUSTMENT_REASON_TEXT,
  amountUnitWord,
  baseUnitOf,
  costPer,
  isMeasured,
  fromBaseAmount,
  productLabel,
  toBaseAmount,
  sizeOptionsFor,
  type Measure,
  type ProductPrice,
  type ProductVariant,
} from '@/lib/products';
import type { FormState } from '@/app/days/actions';
import {
  saveProductActive,
  saveProductCost,
  saveProductPrices,
  saveStockAdjustment,
  saveStockReceipt,
  saveStockTransfer,
  saveVariant,
  saveVariantActive,
  saveVariantLabel,
} from './actions';
import { ConfirmAction } from '@/components/confirm-action';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { centsToDecimal } from '@/lib/money';

const EMPTY: FormState = {};

/**
 * The product chosen, kept in step with the form's own reset after a save.
 *
 * Read from the page's catalog on every render, so its stock, cost and
 * variants are the latest the page has: a copy kept from when it was chosen
 * went on warning "Only 5 units in stock here" after three more had been
 * received. The product as chosen is kept only for one added since the page
 * was drawn, which the catalog does not hold yet.
 */
function useProductChoice(products: readonly ProductChoice[]) {
  const [productId, setProductId] = useState('');
  const [picked, setPicked] = useState<ProductChoice | undefined>(undefined);
  const chosen = products.find((each) => String(each.id) === productId) ?? picked;
  const [variantId, setVariantId] = useState('');
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return;
    const reset = () => {
      setProductId('');
      setPicked(undefined);
      setVariantId('');
    };
    form.addEventListener('reset', reset);
    return () => form.removeEventListener('reset', reset);
  }, []);
  const choose = (value: string, product: ProductChoice | undefined) => {
    setProductId(value);
    setPicked(product);
    // A variant is one product's; a new product starts the choice afresh.
    setVariantId('');
  };
  return { productId, chosen, choose, variantId, setVariantId, anchor };
}

/** "Kilograms", "Grams" or "Units", for the amount fields; "Amount" before a choice. */
function unitWord(measure: Measure | undefined): string {
  return measure ? amountUnitWord(measure) : 'Amount';
}

/** "Receipt of 448 g of Brand · Name (Type)", "Adjustment of -3 units of …". */
function describe(products: readonly ProductChoice[], data: FormData, what: string): string {
  const product = products.find((each) => each.id === Number(data.get('productId')));
  const amount = textOf(data, 'amount');
  const unit = product ? amountUnitSymbol(product) : '';
  return [
    what,
    amount ? `${amount}${unit ? ` ${unit}` : ''}` : null,
    product ? `of ${productLabel(product)}` : null,
    variantText(product, data),
  ]
    .filter(Boolean)
    .join(' ');
}

/** "· M / Red", the variant chosen, if the product has them. */
function variantText(product: ProductChoice | undefined, data: FormData): string | null {
  const variant = product?.variants?.find((each) => each.id === Number(data.get('variantId')));
  return variant ? `· ${variant.label}` : null;
}

/**
 * Stock coming in, in the product's unit: grams for a product sold by
 * weight, which can also be built up a size at a time, or units for one sold
 * by count. The owner can give the delivery's cost, per pound or per unit,
 * which becomes the product's cost from now on.
 */
export function ReceiveStockForm({
  submissionKey,
  today,
  catalog,
}: {
  submissionKey: string;
  today: string;
  catalog: Catalog;
}) {
  const { products, seesCost } = catalog;
  const { state, pending, form, message } = useEntryForm(saveStockReceipt, EMPTY, (data) =>
    describe(products, data, 'Receipt of'),
  );
  const shopLabel = useShopLabel();
  const { productId, chosen, choose, variantId, setVariantId, anchor } = useProductChoice(
    catalog.products,
  );
  const amountInput = useRef<HTMLInputElement>(null);
  const format = useBusinessFormat();
  const unitKind = chosen?.unitKind;
  const type = catalog.types.find((each) => each.id === chosen?.typeId);
  // Adding a size at a time helps where sizes are many grams or a pack of
  // several units, such as a case of 12; single units are typed.
  const quickSizes = sizeOptionsFor(type).filter(
    (size) => (unitKind !== undefined && isMeasured(unitKind)) || size.amount > 1,
  );

  // A size is stored in grams; the field is in the type's unit (kilograms…).
  function add(grams: number) {
    const input = amountInput.current;
    if (!input || !chosen) return;
    const amount = Number(fromBaseAmount(grams, chosen, format.gramsPerOunce));
    const now = Number(input.value);
    input.value = String(Math.round(((Number.isFinite(now) ? now : 0) + amount) * 1e6) / 1e6);
  }

  return (
    <form
      {...form}
      className="stack entry-form entry-form-stock"
      aria-busy={pending}
      aria-label="Receive stock"
    >
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <div className="fields">
        <ProductPicker
          id="receive-product"
          catalog={catalog}
          value={productId}
          onChange={choose}
          disabled={pending}
          error={state.fieldErrors?.productId}
        />
        <VariantField
          id="receive-variant"
          product={chosen}
          value={variantId}
          onChange={setVariantId}
          disabled={pending}
          error={state.fieldErrors?.variantId}
        />
        <div className="field" ref={anchor}>
          <label htmlFor="receive-date">Date received</label>
          <input
            id="receive-date"
            name="businessDate"
            type="date"
            defaultValue={today}
            required
            disabled={pending}
          />
        </div>
        <div className="field">
          <label htmlFor="receive-amount">{unitWord(chosen)} received</label>
          <input
            ref={amountInput}
            id="receive-amount"
            name="amount"
            inputMode={unitKind === 'count' ? 'numeric' : 'decimal'}
            placeholder="0"
            required
            disabled={pending}
            aria-describedby={quickSizes.length > 0 ? 'receive-amount-add' : undefined}
          />
          {quickSizes.length > 0 ? (
            <div
              className="quick-grams"
              id="receive-amount-add"
              role="group"
              aria-label="Add a size"
            >
              {quickSizes.map((size) => (
                <button
                  key={size.id}
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => add(size.amount)}
                >
                  + {size.label}
                </button>
              ))}
            </div>
          ) : null}
          <FieldError message={state.fieldErrors?.amount} />
        </div>
        {seesCost ? (
          <div className="field wide">
            <label htmlFor="receive-cost">Cost per {costPer(chosen ?? 'count')}</label>
            <input
              id="receive-cost"
              name="cost"
              inputMode="decimal"
              placeholder={
                typeof chosen?.costCents === 'number' ? centsToDecimal(chosen.costCents) : '0.00'
              }
              disabled={pending}
              aria-describedby="receive-cost-help"
            />
            <p id="receive-cost-help" className="muted small">
              Optional. Becomes the product&apos;s cost for sales from now on.
            </p>
            <FieldError message={state.fieldErrors?.costCents} />
          </div>
        ) : null}
        <div className="field wide">
          <label htmlFor="receive-notes">Notes</label>
          <input id="receive-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
        </div>
      </div>
      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Receive stock')}
        </button>
      </div>
    </form>
  );
}

/** A recount, up or down, with the reason it changed. */
export function AdjustStockForm({
  submissionKey,
  today,
  catalog,
}: {
  submissionKey: string;
  today: string;
  catalog: Catalog;
}) {
  const { products } = catalog;
  const { state, pending, form, message } = useEntryForm(saveStockAdjustment, EMPTY, (data) =>
    describe(products, data, 'Adjustment of'),
  );
  const shopLabel = useShopLabel();
  const { productId, chosen, choose, variantId, setVariantId, anchor } = useProductChoice(
    catalog.products,
  );

  return (
    <form
      {...form}
      className="stack entry-form entry-form-stock"
      aria-busy={pending}
      aria-label="Adjust stock"
    >
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <div className="fields">
        <ProductPicker
          id="adjust-product"
          catalog={catalog}
          value={productId}
          onChange={choose}
          disabled={pending}
          error={state.fieldErrors?.productId}
        />
        <VariantField
          id="adjust-variant"
          product={chosen}
          value={variantId}
          onChange={setVariantId}
          disabled={pending}
          error={state.fieldErrors?.variantId}
        />
        <div className="field" ref={anchor}>
          <label htmlFor="adjust-date">Date counted</label>
          <input
            id="adjust-date"
            name="businessDate"
            type="date"
            defaultValue={today}
            required
            disabled={pending}
          />
        </div>
        <div className="field">
          <label htmlFor="adjust-amount">Change in {unitWord(chosen).toLowerCase()}</label>
          <input
            id="adjust-amount"
            name="amount"
            inputMode="decimal"
            placeholder={
              chosen &&
              isMeasured(chosen.unitKind) &&
              chosen.measureUnit === baseUnitOf(chosen.unitKind)
                ? '-28'
                : '-1'
            }
            required
            disabled={pending}
            aria-describedby="adjust-amount-help"
          />
          <p id="adjust-amount-help" className="muted small">
            A minus for less than the system shows, plus for more.
          </p>
          <FieldError message={state.fieldErrors?.amount} />
        </div>
        <div className="field">
          <label htmlFor="adjust-reason">Reason</label>
          <select id="adjust-reason" name="reason" required defaultValue="" disabled={pending}>
            <option value="" disabled>
              Choose why
            </option>
            {ADJUSTMENT_REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {ADJUSTMENT_REASON_TEXT[reason]}
              </option>
            ))}
          </select>
          <FieldError message={state.fieldErrors?.reason} />
        </div>
        <div className="field wide">
          <label htmlFor="adjust-notes">What happened</label>
          <input id="adjust-notes" name="notes" maxLength={NOTES_MAX} required disabled={pending} />
          <FieldError message={state.fieldErrors?.notes} />
        </div>
      </div>
      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Save adjustment')}
        </button>
      </div>
    </form>
  );
}

/**
 * Stock moved from this shop to another (migration 0010): the product, and
 * its variant if it has them, how much, and where it goes. What this shop
 * has is shown beside the product, and moving more is flagged before saving;
 * the database refuses it either way.
 */
export function TransferStockForm({
  submissionKey,
  today,
  catalog,
  shops,
}: {
  submissionKey: string;
  today: string;
  catalog: Catalog;
  /** The other shops still trading, the ones stock can go to. */
  shops: readonly { id: number; name: string }[];
}) {
  const { products } = catalog;
  const { state, pending, form, message } = useEntryForm(saveStockTransfer, EMPTY, (data) => {
    const to = shops.find((each) => each.id === Number(data.get('toShopId')));
    return [describe(products, data, 'Transfer of'), to ? `to ${to.name}` : null]
      .filter(Boolean)
      .join(' ');
  });
  const shopLabel = useShopLabel();
  const format = useBusinessFormat();
  const { productId, chosen, choose, variantId, setVariantId, anchor } = useProductChoice(
    catalog.products,
  );
  // With one other shop there is nothing to choose.
  const onlyShop = shops.length === 1 ? String(shops[0]!.id) : '';
  const [toShopId, setToShopId] = useState(onlyShop);
  const [amount, setAmount] = useState('');
  const variant = chosen?.variants?.find((each) => String(each.id) === variantId);
  const here = (chosen?.variants?.some((each) => each.isActive) ? variant : chosen)?.onHand;
  // What is typed, in the type's unit, as the grams or units stock is kept in.
  const base =
    chosen && amount.trim() !== '' ? toBaseAmount(amount, chosen, format.gramsPerOunce) : null;
  const moved = base === null ? null : Number(base);

  return (
    <form
      {...form}
      // The amount and the shop are this component's own; a reset clears them
      // with the rest, so the next move does not start from the last one's.
      onReset={() => {
        setAmount('');
        setToShopId(onlyShop);
      }}
      className="stack entry-form entry-form-stock"
      aria-busy={pending}
      aria-label="Move stock"
    >
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <div className="fields">
        <ProductPicker
          id="transfer-product"
          catalog={catalog}
          value={productId}
          onChange={choose}
          disabled={pending}
          error={state.fieldErrors?.productId}
        />
        <VariantField
          id="transfer-variant"
          product={chosen}
          value={variantId}
          onChange={setVariantId}
          disabled={pending}
          error={state.fieldErrors?.variantId}
        />
        <div className="field">
          <label htmlFor="transfer-to">To shop</label>
          <select
            id="transfer-to"
            name="toShopId"
            value={toShopId}
            onChange={(event) => setToShopId(event.target.value)}
            required
            disabled={pending}
          >
            <option value="" disabled>
              Choose a shop
            </option>
            {shops.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
          <FieldError message={state.fieldErrors?.toShopId} />
        </div>
        <div className="field" ref={anchor}>
          <label htmlFor="transfer-date">Date moved</label>
          <input
            id="transfer-date"
            name="businessDate"
            type="date"
            defaultValue={today}
            required
            disabled={pending}
          />
        </div>
        <div className="field">
          <label htmlFor="transfer-amount">{unitWord(chosen)} moved</label>
          <input
            id="transfer-amount"
            name="amount"
            inputMode={chosen?.unitKind === 'count' ? 'numeric' : 'decimal'}
            placeholder="0"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.amount} />
        </div>
        {chosen && typeof here === 'number' && moved !== null && moved > here ? (
          <div className="field wide sale-outcome" aria-live="polite">
            <span className="badge is-critical">
              Only {amountText(here, chosen, format)} in stock here
            </span>
          </div>
        ) : null}
        <div className="field wide">
          <label htmlFor="transfer-notes">Notes</label>
          <input id="transfer-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
        </div>
      </div>
      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Move stock')}
        </button>
      </div>
    </form>
  );
}

/** The owner can update a product's cost from its catalog dialog. */
export function ProductCostForm({
  id,
  version,
  label,
  measure,
  costCents,
}: {
  id: number;
  version: number;
  label: string;
  measure: Measure;
  costCents: number | null;
}) {
  const {
    state,
    pending,
    form,
    version: openedVersion,
  } = useKeptForm(saveProductCost, EMPTY, { version, values: String(costCents) });
  return (
    <form {...form} className="stack" aria-busy={pending} aria-label={`Cost of ${label}`}>
      <ShopField />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={openedVersion} />
      <label className="field">
        <span>Cost per {costPer(measure)}</span>
        <input
          name="cost"
          inputMode="decimal"
          defaultValue={costCents === null ? '' : centsToDecimal(costCents)}
          placeholder="Not set"
          aria-label={`Cost per ${costPer(measure)} of ${label}`}
          required
          disabled={pending}
        />
      </label>
      {state.error || state.fieldErrors?.costCents ? (
        <p className="error" role="alert">
          {state.error ?? state.fieldErrors?.costCents}
        </p>
      ) : state.ok ? (
        <p className="success" role="status">
          Cost updated for every shop.
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Saving…' : 'Save cost'}
        </button>
      </div>
    </form>
  );
}

/**
 * A product's selling prices (migration 0027): one for each size its type is
 * sold in, and for a weight type one per unit of weight. A sale form starts
 * with the matching price, and the person recording can still change it. A
 * blank clears a price. Each is saved against the version it was opened at.
 */
export function ProductPricesForm({
  productId,
  label,
  sizes,
  perUnit,
  measureLabel = 'By weight',
  prices,
}: {
  productId: number;
  label: string;
  /** The type's active sizes, in the order offered. */
  sizes: readonly { id: number; label: string }[];
  /** For a weight type, the unit a price by weight is per; null for a count type. */
  perUnit: string | null;
  /** "By weight" or "By volume", before the unit. */
  measureLabel?: string;
  prices: readonly ProductPrice[];
}) {
  const rows = [
    ...sizes.map((size) => ({ key: String(size.id), sizeId: size.id, label: size.label })),
    ...(perUnit === null
      ? []
      : [{ key: 'weight', sizeId: null, label: `${measureLabel}, per ${perUnit}` }]),
  ];
  const { state, pending, form } = useKeptForm(saveProductPrices, EMPTY, {
    values: JSON.stringify(prices),
  });
  if (rows.length === 0) return null;
  return (
    <form {...form} className="stack" aria-busy={pending} aria-label={`Selling prices of ${label}`}>
      <ShopField />
      <input type="hidden" name="productId" value={productId} />
      <h3>Selling prices</h3>
      <p className="muted small">
        A sale starts with these, in every shop. Whoever records it can still change the price.
      </p>
      <div className="fields">
        {rows.map((row) => {
          const saved = prices.find((price) => price.sizeId === row.sizeId);
          return (
            <label className="field" key={row.key}>
              <span>{row.label}</span>
              <input type="hidden" name="priceKey" value={row.key} />
              <input type="hidden" name={`version-${row.key}`} value={saved?.version ?? ''} />
              <input
                name={`price-${row.key}`}
                inputMode="decimal"
                defaultValue={
                  typeof saved?.priceCents === 'number' ? centsToDecimal(saved.priceCents) : ''
                }
                placeholder="Not set"
                aria-label={`Price of ${label}, ${row.label}`}
                disabled={pending}
              />
            </label>
          );
        })}
      </div>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : state.ok ? (
        <p className="success" role="status">
          Prices saved for every shop.
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Saving…' : 'Save prices'}
        </button>
      </div>
    </form>
  );
}

/** Retire a product from the sale forms, or bring it back. Nothing is deleted. */
export function ProductActiveForm({
  id,
  version,
  label,
  active,
}: {
  id: number;
  version: number;
  label: string;
  active: boolean;
}) {
  const [state, action, pending] = useActionState(saveProductActive, EMPTY);
  const fields = (
    <>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
    </>
  );
  const problem = state.error ? (
    <p className="error" role="alert">
      {state.error}
    </p>
  ) : null;
  if (active) {
    return (
      <div className="inline-form">
        <ConfirmAction
          trigger="Retire"
          triggerClassName="ghost small"
          title={`Retire ${label}?`}
          confirm="Retire product"
          cancel="Keep it on sale"
          action={action}
          pending={pending}
          fields={fields}
          formLabel={`Retire ${label}`}
        >
          <p>{label} stops being offered when something new is recorded.</p>
          <p className="muted small">
            Nothing is deleted. Past entries keep it, and you can reactivate it.
          </p>
        </ConfirmAction>
        {problem}
      </div>
    );
  }
  return (
    <form
      action={action}
      className="inline-form"
      aria-busy={pending}
      aria-label={`Reactivate ${label}`}
    >
      <ShopField />
      {fields}
      <button type="submit" className="ghost small" disabled={pending}>
        {pending ? 'Reactivating…' : 'Reactivate'}
      </button>
      {problem}
    </form>
  );
}

/** "1,344 g (3 lb)", "12.5 kg" or "12 units", or a badge when there is none. */
export function OnHand({
  amount,
  measure,
  allShops,
}: {
  amount: number;
  measure: Measure;
  /** Across every shop, shown when the install has more than one. */
  allShops?: number | undefined;
}) {
  const format = useBusinessFormat();
  return (
    <>
      {amount < 0 ? (
        // Sold here from stock another shop received, before stock was kept
        // per shop (migration 0010): said, not hidden.
        <span className="badge is-critical" title="Move stock here, or recount it">
          {amountText(amount, measure, format)}: below zero
        </span>
      ) : amount === 0 ? (
        <span className="badge is-critical">Out of stock</span>
      ) : (
        // A span, so a phone's slip can set this shop's figure opposite the
        // name and the all-shops line under it (see "Slips" in globals.css).
        <span className="on-hand-here">{amountText(amount, measure, format)}</span>
      )}
      {typeof allShops === 'number' ? (
        <span className="on-hand-all muted small">
          {amountText(allShops, measure, format)} in all shops
        </span>
      ) : null}
    </>
  );
}

/** Renames one variant; its sales keep the label they were made with. */
function VariantLabelForm({ variant, label }: { variant: ProductVariant; label: string }) {
  const { state, pending, form, version } = useKeptForm(saveVariantLabel, EMPTY, {
    version: variant.version,
    values: variant.label,
  });
  return (
    <form
      {...form}
      className="inline-form"
      aria-busy={pending}
      aria-label={`Rename ${variant.label} of ${label}`}
    >
      <ShopField />
      <input type="hidden" name="id" value={variant.id} />
      <input type="hidden" name="version" value={version} />
      <input
        name="label"
        defaultValue={variant.label}
        aria-label={`Label of ${variant.label}`}
        maxLength={60}
        required
        disabled={pending}
      />
      <button type="submit" className="ghost small" disabled={pending}>
        {pending ? 'Renaming…' : 'Rename'}
      </button>
      {state.error || state.fieldErrors?.label ? (
        <p className="error" role="alert">
          {state.error ?? state.fieldErrors?.label}
        </p>
      ) : null}
    </form>
  );
}

/** Retires a variant from the forms, or brings it back. Nothing is deleted. */
function VariantActiveForm({ variant, label }: { variant: ProductVariant; label: string }) {
  const [state, action, pending] = useActionState(saveVariantActive, EMPTY);
  const name = `${variant.label} of ${label}`;
  const fields = (
    <>
      <input type="hidden" name="id" value={variant.id} />
      <input type="hidden" name="version" value={variant.version} />
      <input type="hidden" name="active" value={variant.isActive ? 'false' : 'true'} />
    </>
  );
  const problem = state.error ? (
    <p className="error" role="alert">
      {state.error}
    </p>
  ) : null;
  if (variant.isActive) {
    return (
      <div className="inline-form">
        <ConfirmAction
          trigger="Retire"
          triggerClassName="ghost small"
          title={`Retire ${name}?`}
          confirm={`Retire ${name}`}
          cancel="Keep it on sale"
          action={action}
          pending={pending}
          fields={fields}
          formLabel={`Retire ${name}`}
        >
          <p>{name} stops being offered when something new is recorded.</p>
          <p className="muted small">
            Nothing is deleted. Past entries keep it, and you can reactivate it.
          </p>
        </ConfirmAction>
        {problem}
      </div>
    );
  }
  return (
    <form
      action={action}
      className="inline-form"
      aria-busy={pending}
      aria-label={`Reactivate ${name}`}
    >
      <ShopField />
      {fields}
      <button type="submit" className="ghost small" disabled={pending}>
        {pending ? 'Reactivating…' : 'Reactivate'}
      </button>
      {problem}
    </form>
  );
}

/**
 * A product's sizes or colours (migration 0009), each with its own stock,
 * and a way to add one. A product's first variant waits until it has nothing
 * on hand, so no stock is left belonging to no variant; the panel says so.
 */
export function VariantsPanel({
  productId,
  label,
  measure,
  onHand,
  variants,
}: {
  productId: number;
  label: string;
  measure: Measure;
  onHand: number;
  variants: readonly ProductVariant[];
}) {
  const format = useBusinessFormat();
  const { state, pending, form } = useKeptForm(saveVariant, EMPTY);

  return (
    <section className="stack variants-panel" aria-label={`Variants of ${label}`}>
      <h3>Variants</h3>
      <p className="muted small">
        {variants.length === 0
          ? 'Sizes or colours, such as M / Red, each with its own stock. Once a product has one, it is received, counted and sold by variant.'
          : 'Each is received, counted and sold on its own.'}
      </p>
      {variants.length > 0 ? (
        <ul className="variant-list">
          {variants.map((variant) => (
            <li key={variant.id} className={variant.isActive ? undefined : 'is-retired'}>
              <span className="variant-name">
                {variant.label}
                {variant.isActive ? null : <span className="badge">Retired</span>}
              </span>
              <span className="muted small">
                {amountText(variant.onHand, measure, format)} on hand
              </span>
              <VariantLabelForm variant={variant} label={label} />
              <VariantActiveForm variant={variant} label={label} />
            </li>
          ))}
        </ul>
      ) : null}
      <form
        {...form}
        className="inline-form variant-add-form"
        aria-busy={pending}
        aria-label={`Add a variant to ${label}`}
      >
        <ShopField />
        <input type="hidden" name="productId" value={productId} />
        <label className="field">
          <span>New variant</span>
          <input
            name="label"
            placeholder="M / Red"
            maxLength={60}
            required
            disabled={pending}
            aria-describedby={`variant-help-${productId}`}
          />
        </label>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Adding…' : 'Add variant'}
        </button>
      </form>
      {variants.length === 0 && onHand !== 0 ? (
        <p id={`variant-help-${productId}`} className="muted small">
          It has {amountText(onHand, measure, format)} on hand now. Count it down to nothing under
          Adjust count first, then receive it into each variant.
        </p>
      ) : null}
      {state.error || state.fieldErrors?.label ? (
        <p className="error" role="alert">
          {state.error ?? state.fieldErrors?.label}
        </p>
      ) : state.ok ? (
        <p className="success" role="status">
          Variant added.
        </p>
      ) : null}
    </section>
  );
}
