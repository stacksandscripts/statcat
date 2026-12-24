'use client';

import { ControlledSelect } from '@/components/controlled';
import { useBusinessFormat } from '@/components/business-format';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { saveProduct, type ProductFormState } from '@/app/stock/actions';
import { ShopField } from '@/components/shop-field';
import { useKeptForm } from '@/components/use-kept-form';
import { formatCents } from '@/lib/money';
import {
  amountText,
  baseUnitOf,
  costPer,
  productLabel,
  unitSymbol,
  type Product,
  type ProductType,
} from '@/lib/products';
import { LIST_NAME_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

/**
 * Choosing what was sold or received from the product catalog (migration
 * 0001), with a way to add a product that is missing without leaving the
 * page.
 *
 * The list is the default: a sale is of something already in the catalog.
 * "Product not listed?" opens a short dialog; what it adds is selected in the
 * list straight away, and whatever else was typed in the form stays put.
 */

/** A product as a form shows it. Cost is present only on the owner's pages. */
export type ProductChoice = Pick<
  Product,
  | 'id'
  | 'typeId'
  | 'typeName'
  | 'unitKind'
  | 'measureUnit'
  | 'costUnit'
  | 'brandName'
  | 'varietyName'
  | 'onHand'
  | 'variants'
  | 'prices'
> & {
  readonly costCents?: number | null | undefined;
};

/** Everything a product picker needs, as the pages hand it over. */
export interface Catalog {
  readonly products: readonly ProductChoice[];
  /** Active types with their sizes, for adding a product and choosing a size. */
  readonly types: readonly ProductType[];
  readonly seesCost: boolean;
  readonly brands: readonly string[];
  readonly varieties: readonly string[];
}

/** What the type picker in the add dialog says about each type. */
function unitHint(type: Pick<ProductType, 'unitKind' | 'measureUnit'>): string {
  if (type.unitKind === 'count') return 'by count';
  const by = `by ${type.unitKind}`;
  return !type.measureUnit || type.measureUnit === baseUnitOf(type.unitKind)
    ? by
    : `${by}, ${unitSymbol(type.measureUnit)}`;
}

const EMPTY: ProductFormState = {};

function AddProductDialog({
  seesCost,
  types,
  brands,
  varieties,
  onAdded,
  onClose,
}: {
  seesCost: boolean;
  types: readonly ProductType[];
  brands: readonly string[];
  varieties: readonly string[];
  onAdded: (product: NonNullable<ProductFormState['product']>) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Kept as typed when it is refused, and through a dropped connection.
  const { state, pending, form } = useKeptForm(saveProduct, EMPTY);
  const id = useId();
  const [typeId, setTypeId] = useState(types.length === 1 ? String(types[0]!.id) : '');
  const type = types.find((each) => String(each.id) === typeId);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Added, or found already in the catalog: hand it back to be selected.
  // Once per reply: `onAdded` is made anew each time the form is drawn, and
  // the dialog's close arrives a moment after it is asked for.
  const handled = useRef<ProductFormState | null>(null);
  useEffect(() => {
    if (state.ok && state.product && handled.current !== state) {
      handled.current = state;
      onAdded(state.product);
      dialogRef.current?.close();
    }
  }, [state, onAdded]);

  // Outside the sale's own form: a form inside a form is not a form.
  return createPortal(
    <dialog
      ref={dialogRef}
      className="buyer-dialog product-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onClose={onClose}
    >
      <div className="panel-head">
        <h2 id={`${id}-title`}>Add a product</h2>
        <button type="button" className="secondary" onClick={() => dialogRef.current?.close()}>
          Close
        </button>
      </div>
      <div className="panel-body stack">
        <p id={`${id}-description`} className="muted small">
          A product is a type, a brand and a name, shared by every shop. It is selected for you once
          added, and everything else you typed stays in place.
        </p>
        <form
          {...form}
          aria-busy={pending}
          className="stack"
          aria-label="Add a product"
          // Portalled, but still inside the sale's form in React's tree: its
          // submit must not reach that form's handler.
          onSubmit={(event) => {
            event.stopPropagation();
            form.onSubmit(event);
          }}
        >
          <ShopField />
          <div className="fields">
            <div className="field wide">
              <label htmlFor={`${id}-type`}>Product type</label>
              <ControlledSelect
                id={`${id}-type`}
                name="typeId"
                value={typeId}
                onChange={(event) => setTypeId(event.target.value)}
                required
                disabled={pending || types.length === 0}
                aria-describedby={`${id}-type-help`}
              >
                <option value="" disabled>
                  Select type
                </option>
                {types.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name} ({unitHint(each)})
                  </option>
                ))}
              </ControlledSelect>
              <p id={`${id}-type-help`} className="muted small">
                {types.length === 0
                  ? 'No product types yet. Add one under Stock → Product types first.'
                  : 'Says whether its stock is counted in grams or in units.'}
              </p>
              <FieldError message={state.fieldErrors?.typeId} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-brand`}>Brand</label>
              <input
                id={`${id}-brand`}
                name="brandName"
                maxLength={LIST_NAME_MAX}
                list={`${id}-brands`}
                autoComplete="off"
                required
                disabled={pending}
              />
              <datalist id={`${id}-brands`}>
                {brands.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <FieldError message={state.fieldErrors?.brandName} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-variety`}>Name</label>
              <input
                id={`${id}-variety`}
                name="varietyName"
                maxLength={LIST_NAME_MAX}
                list={`${id}-varieties`}
                autoComplete="off"
                required
                disabled={pending}
              />
              <datalist id={`${id}-varieties`}>
                {varieties.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <FieldError message={state.fieldErrors?.varietyName} />
            </div>
            {seesCost ? (
              <div className="field wide">
                <label htmlFor={`${id}-cost`}>Cost per {costPer(type ?? 'count')} (optional)</label>
                <input
                  id={`${id}-cost`}
                  name="cost"
                  inputMode="decimal"
                  placeholder="0.00"
                  disabled={pending}
                />
                <FieldError message={state.fieldErrors?.costCents} />
              </div>
            ) : null}
          </div>
          {state.error ? (
            <p className="error" role="alert">
              {state.error}
            </p>
          ) : null}
          <div className="form-actions">
            <button type="submit" disabled={pending || types.length === 0}>
              {pending ? 'Adding…' : 'Add product'}
            </button>
          </div>
        </form>
      </div>
    </dialog>,
    document.body,
  );
}

/**
 * The product select, with the stock beside it and the add link under it.
 * Controlled, so a product just added can be selected; it follows the form
 * back to empty when the form is reset after a save.
 */
export function ProductPicker({
  id,
  catalog,
  value,
  onChange,
  disabled,
  error,
  hint,
  name = 'productId',
}: {
  id: string;
  /** The field's name in the form; an invoice's lines each have their own. */
  name?: string;
  catalog: Catalog;
  value: string;
  /** The product chosen, as the list now holds it, so a new one is known at once. */
  onChange: (value: string, product: ProductChoice | undefined) => void;
  disabled: boolean;
  error?: string | undefined;
  /** Shown under the select in place of the stock line. */
  hint?: ReactNode;
}) {
  const money = useBusinessFormat();
  const { products, seesCost } = catalog;
  const [adding, setAdding] = useState(false);
  // Products added here since the page loaded; the page's own list catches up
  // when it is next rendered.
  const [added, setAdded] = useState<ProductChoice[]>([]);
  const all = [...products, ...added.filter((a) => !products.some((p) => p.id === a.id))].sort(
    (a, b) => productLabel(a).localeCompare(productLabel(b)),
  );
  const chosen = all.find((product) => String(product.id) === value);

  return (
    <div className="field product-field">
      <label htmlFor={id}>Product</label>
      <ControlledSelect
        id={id}
        name={name}
        value={value}
        onChange={(event) =>
          onChange(
            event.target.value,
            all.find((product) => String(product.id) === event.target.value),
          )
        }
        required
        disabled={disabled}
        aria-describedby={`${id}-help`}
      >
        <option value="" disabled>
          Select product
        </option>
        {all.map((product) => (
          <option key={product.id} value={product.id}>
            {productLabel(product)} · {amountText(product.onHand, product, money)}
          </option>
        ))}
      </ControlledSelect>
      <p id={`${id}-help`} className="muted small">
        {hint ??
          (chosen
            ? `${amountText(chosen.onHand, chosen, money)} in stock${
                seesCost && typeof chosen.costCents === 'number'
                  ? ` · costs ${formatCents(chosen.costCents, money)} a ${costPer(chosen)}`
                  : ''
              }`
            : all.length === 0
              ? 'No products yet. Add one, and it is selected for you.'
              : 'Choose the product.')}
      </p>
      <FieldError message={error} />
      <button
        type="button"
        className="buyer-add-trigger"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setAdding(true)}
      >
        Product not listed? Add a product
      </button>
      {adding ? (
        <AddProductDialog
          seesCost={seesCost}
          types={catalog.types}
          brands={catalog.brands}
          varieties={catalog.varieties}
          onClose={() => setAdding(false)}
          onAdded={(product) => {
            const choice: ProductChoice = products.find((each) => each.id === product.id) ?? {
              id: product.id,
              typeId: product.typeId,
              typeName: product.typeName,
              unitKind: product.unitKind,
              measureUnit: product.measureUnit,
              costUnit: product.costUnit,
              brandName: product.brandName,
              varietyName: product.varietyName,
              onHand: 0,
            };
            setAdded((list) =>
              list.some((each) => each.id === product.id) ? list : [...list, choice],
            );
            onChange(String(product.id), choice);
          }}
        />
      ) : null}
    </div>
  );
}
