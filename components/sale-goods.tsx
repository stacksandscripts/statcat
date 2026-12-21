'use client';

import { useBusinessFormat } from '@/components/business-format';
import { useEffect, useRef, useState } from 'react';
import { formatCents, parseMoneyToCents, centsToDecimal } from '@/lib/money';
import { discountCents, discountProblem, parseDiscount } from '@/lib/discount';
import {
  BY_WEIGHT,
  amountOfSale,
  amountText,
  priceUnitOf,
  unitSymbol,
  savedPrice,
  toBaseAmount,
  unitCostCents,
  weighedPrice,
} from '@/lib/products';
import { ProductPicker, type Catalog } from './product-picker';
import { SizeField, sizeChoices } from './size-field';
import { VariantField, variantChoices } from './variant-field';
import { FieldError } from '@/components/field-error';

/**
 * What a bulk or credit sale is of: the product, and either the size it was
 * sold in, how many and the price of one, or for a weight type, the weight
 * on the scale and the price per unit of weight. As they are typed it says
 * how much stock the sale uses and leaves, in the product's own unit, what
 * goods sold by weight come to (rounded half up to the cent, said when it
 * is), and, on the owner's form, what it cost and the profit.
 *
 * The sizes offered are the product's type's. A type with one choice only, as
 * a counted type with no packs is ("Each"), needs no choice, so it is sent
 * without a select. A sale bigger than the stock is flagged here, before
 * saving; the database refuses it either way.
 */
/** The fields of a sale's goods, by the names its form gives them. */
export type SaleGoodsField =
  | 'productId'
  | 'variantId'
  | 'sizeId'
  | 'quantity'
  | 'unitPrice'
  | 'weight'
  | 'pricePerUnit'
  | 'discount';

export function SaleGoodsFields({
  idPrefix,
  namePrefix = '',
  catalog,
  disabled,
  fieldErrors,
  initial,
  credit = false,
}: {
  idPrefix: string;
  /** A credit sale's discount must leave something owed. */
  credit?: boolean;
  /** What the fields start with: a draft's line as it was typed. */
  initial?: Partial<Record<SaleGoodsField, string | null>> | undefined;
  /** Put before each field's name: an invoice's lines are `lines.0.`, `lines.1.`… */
  namePrefix?: string;
  catalog: Catalog;
  disabled: boolean;
  fieldErrors?: Record<string, string> | undefined;
}) {
  const money = useBusinessFormat();
  const [productId, setProductId] = useState(initial?.productId ?? '');
  const [variantId, setVariantId] = useState(initial?.variantId ?? '');
  const [typeId, setTypeId] = useState<number | undefined>(undefined);
  const [sizeId, setSizeId] = useState(initial?.sizeId ?? '');
  const [quantity, setQuantity] = useState(initial?.quantity ?? '1');
  const [price, setPrice] = useState(initial?.unitPrice ?? '');
  const [weight, setWeight] = useState(initial?.weight ?? '');
  const [perUnit, setPerUnit] = useState(initial?.pricePerUnit ?? '');
  const [discount, setDiscount] = useState(initial?.discount ?? '');
  // The price a saved price last filled in. A price still showing it follows
  // the product and size chosen; one typed over is the person's and stays.
  const [filled, setFilled] = useState<{ price: string; perUnit: string }>({
    price: '',
    perUnit: '',
  });
  const anchor = useRef<HTMLSpanElement>(null);
  // What a saved line already names stays on offer even if it has since been
  // retired, so opening and saving the line does not change it.
  const savedSizeId = Number(initial?.sizeId) || null;
  const savedVariantId = Number(initial?.variantId) || null;

  // The form clears itself after a save; these follow it.
  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return;
    const reset = () => {
      setProductId('');
      setVariantId('');
      setTypeId(undefined);
      setSizeId('');
      setQuantity('1');
      setPrice('');
      setWeight('');
      setPerUnit('');
      setDiscount('');
      setFilled({ price: '', perUnit: '' });
    };
    form.addEventListener('reset', reset);
    return () => form.removeEventListener('reset', reset);
  }, []);

  const product = catalog.products.find((each) => String(each.id) === productId);
  // A product with variants keeps its stock by variant: the one chosen is
  // what the sale draws on.
  const variants = variantChoices(product, savedVariantId);
  const variant = variants.find((each) => String(each.id) === variantId);
  const onHand = variants.length > 0 ? (variant?.onHand ?? null) : (product?.onHand ?? null);
  const type = catalog.types.find((each) => each.id === (product?.typeId ?? typeId));
  const choices = sizeChoices(type, true, money, savedSizeId);
  const chosen = choices.length === 1 ? choices[0]!.value : sizeId;
  const byWeight = chosen === BY_WEIGHT;
  const size = byWeight ? undefined : type?.sizes.find((each) => String(each.id) === chosen);
  // How the product is measured: kilograms, grams with pounds, units…
  const measure = type ?? product;
  const priceUnit = measure ? priceUnitOf(measure) : 'g';
  const unit = unitSymbol(priceUnit);
  // A volume type's goods are poured or filled, not weighed (migration 0052).
  const byVolume = measure?.unitKind === 'volume';

  // A saved selling price (migration 0027) fills the price when the product
  // or how it is sold changes, unless the person has typed their own.
  const fill = (nextProductId: string, nextSizeId: string) => {
    const next = catalog.products.find((each) => String(each.id) === nextProductId);
    const nextType = catalog.types.find((each) => each.id === next?.typeId);
    const nextChoices = sizeChoices(nextType, true, money, savedSizeId);
    const nextChosen = nextChoices.length === 1 ? nextChoices[0]!.value : nextSizeId;
    const weighed = nextChosen === BY_WEIGHT;
    const saved = next ? savedPrice(next, weighed ? null : Number(nextChosen) || -1) : null;
    const text = saved === null ? '' : centsToDecimal(saved);
    if (weighed) {
      if (perUnit === filled.perUnit) {
        setPerUnit(text);
        setFilled((was) => ({ ...was, perUnit: text }));
      }
    } else if (price === filled.price) {
      setPrice(text);
      setFilled((was) => ({ ...was, price: text }));
    }
  };

  // Goods sold by weight: the grams on the scale, and what they come to.
  const grams =
    byWeight && measure && weight.trim() !== ''
      ? toBaseAmount(weight, measure, money.gramsPerOunce)
      : null;
  const weighedGrams = grams !== null && Number(grams) > 0 ? Number(grams) : null;
  const perUnitPrice = parseMoneyToCents(perUnit);
  const weighed =
    weighedGrams !== null && perUnitPrice.ok && perUnitPrice.cents >= 0
      ? weighedPrice(weighedGrams, perUnitPrice.cents, priceUnit, money.gramsPerOunce)
      : null;

  const taken = byWeight ? weighedGrams : amountOfSale(size?.amount, quantity);
  const left = onHand !== null && taken !== null ? onHand - taken : null;
  const count = byWeight ? 1 : Number(quantity);
  const unitPrice = byWeight
    ? weighed
      ? ({ ok: true, cents: weighed.cents } as const)
      : ({ ok: false } as const)
    : parseMoneyToCents(price);
  const gross =
    unitPrice.ok && Number.isInteger(count) && count > 0 ? unitPrice.cents * count : null;
  const typedDiscount = parseDiscount(discount);
  const off =
    gross !== null && typedDiscount.ok && typedDiscount.discount !== null
      ? discountCents(gross, typedDiscount.discount)
      : null;
  const discountIssue = !typedDiscount.ok
    ? typedDiscount.message
    : gross !== null
      ? discountProblem(gross, typedDiscount.discount, credit)
      : null;
  const soldAmount = byWeight ? weighedGrams : (size?.amount ?? null);
  const unitCost =
    catalog.seesCost && typeof product?.costCents === 'number' && soldAmount !== null && measure
      ? unitCostCents(product.costCents, measure, soldAmount, money.gramsPerOunce)
      : null;

  return (
    <>
      <ProductPicker
        id={`${idPrefix}-product`}
        name={`${namePrefix}productId`}
        catalog={catalog}
        value={productId}
        onChange={(value, picked) => {
          setProductId(value);
          setVariantId('');
          setTypeId(picked?.typeId);
          // A size belongs to one type; a new product starts its choice afresh.
          const keepSize = picked?.typeId === type?.id;
          if (!keepSize) setSizeId('');
          fill(value, keepSize ? sizeId : '');
        }}
        disabled={disabled}
        error={fieldErrors?.productId}
      />
      <span hidden ref={anchor} />
      <VariantField
        id={`${idPrefix}-variant`}
        name={`${namePrefix}variantId`}
        product={product}
        value={variantId}
        onChange={setVariantId}
        disabled={disabled}
        error={fieldErrors?.variantId}
        current={savedVariantId}
      />
      <SizeField
        id={`${idPrefix}-size`}
        name={`${namePrefix}sizeId`}
        // "Size" read as a garment's size once products have variants.
        label="Sold as"
        placeholder="Choose how it is sold"
        type={type}
        value={sizeId}
        onChange={(value) => {
          setSizeId(value);
          fill(productId, value);
        }}
        disabled={disabled}
        error={fieldErrors?.sizeId}
        byWeight
        current={savedSizeId}
      />
      {byWeight ? (
        <>
          <div className="field">
            <label htmlFor={`${idPrefix}-weight`}>
              {byVolume ? 'Amount' : 'Weight'} ({unit})
            </label>
            <input
              id={`${idPrefix}-weight`}
              name={`${namePrefix}weight`}
              inputMode="decimal"
              value={weight}
              onChange={(event) => setWeight(event.target.value)}
              required
              disabled={disabled}
            />
            <FieldError message={fieldErrors?.weight} />
          </div>
          <div className="field">
            <label htmlFor={`${idPrefix}-per-unit`}>Price per {unit}</label>
            <input
              id={`${idPrefix}-per-unit`}
              name={`${namePrefix}pricePerUnit`}
              inputMode="decimal"
              placeholder="0.00"
              value={perUnit}
              onChange={(event) => setPerUnit(event.target.value)}
              required
              disabled={disabled}
            />
            <FieldError message={fieldErrors?.pricePerUnitCents} />
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor={`${idPrefix}-quantity`}>Quantity</label>
            <input
              id={`${idPrefix}-quantity`}
              name={`${namePrefix}quantity`}
              inputMode="numeric"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              required
              disabled={disabled}
            />
            <FieldError message={fieldErrors?.quantity} />
          </div>
          <div className="field">
            <label htmlFor={`${idPrefix}-price`}>Unit price</label>
            <input
              id={`${idPrefix}-price`}
              name={`${namePrefix}unitPrice`}
              inputMode="decimal"
              placeholder="0.00"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              required
              disabled={disabled}
            />
            <FieldError message={fieldErrors?.unitPriceCents} />
          </div>
        </>
      )}
      <div className="field">
        <label htmlFor={`${idPrefix}-discount`}>Discount</label>
        <input
          id={`${idPrefix}-discount`}
          name={`${namePrefix}discount`}
          inputMode="decimal"
          placeholder="None, or 10%"
          value={discount}
          onChange={(event) => setDiscount(event.target.value)}
          aria-describedby={`${idPrefix}-discount-note`}
          disabled={disabled}
        />
        {fieldErrors?.discount ? (
          <FieldError message={fieldErrors.discount} />
        ) : discountIssue !== null && discount.trim() !== '' ? (
          <p className="error" id={`${idPrefix}-discount-note`}>
            {discountIssue}
          </p>
        ) : off !== null && gross !== null ? (
          <p className="muted small" id={`${idPrefix}-discount-note`}>
            {formatCents(off, money)} off · line comes to {formatCents(gross - off, money)}
          </p>
        ) : (
          <span hidden id={`${idPrefix}-discount-note`} />
        )}
      </div>
      {byWeight && measure && grams === null && weight.trim() !== '' ? (
        <div className="field wide sale-outcome" aria-live="polite">
          <span className="badge is-critical">
            {byVolume
              ? 'Enter the amount with fewer decimals: at most three for ml or L, one for fl oz.'
              : 'Enter the weight with fewer decimals: at most three for g or kg, two for lb, one for oz.'}
          </span>
        </div>
      ) : null}
      {product && measure && taken !== null && onHand !== null ? (
        <div className="field wide sale-outcome" aria-live="polite">
          {weighed ? (
            <span className="small">
              Comes to <strong>{formatCents(weighed.cents, money)}</strong>
              {weighed.exact ? null : <span className="muted"> · rounded to the cent</span>}
            </span>
          ) : null}
          {left !== null && left < 0 ? (
            <span className="badge is-critical">
              Only {amountText(onHand, measure, money)} in stock
            </span>
          ) : (
            <span className="muted small">
              Uses {amountText(taken, measure, money)} · {amountText(left ?? 0, measure, money)}{' '}
              left after this sale
            </span>
          )}
          {unitCost !== null && Number.isInteger(count) && count > 0 ? (
            <span className="muted small">
              Cost {formatCents(unitCost * count, money)}
              {unitPrice.ok ? (
                <>
                  {' · '}
                  <span
                    className={
                      unitPrice.cents * count - (off ?? 0) < unitCost * count ? 'loss' : undefined
                    }
                  >
                    Profit {formatCents((unitPrice.cents - unitCost) * count - (off ?? 0), money)}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
