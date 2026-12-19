'use client';

import { useEffect, useRef, useState } from 'react';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import { textOf, unitsOfProduct } from '@/components/entry-summary';
import type { FormState } from '@/app/days/actions';
import { savePackReceipt } from './actions';
import { ProductPicker, type Catalog } from '@/components/product-picker';
import { SizeField } from '@/components/size-field';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/**
 * A delivery check: the product, the size, one of its
 * type's, and how many were expected and actually arrived. It records the
 * supplier's shortfall and leaves stock alone, so the stock line under the
 * product is replaced by a note saying so.
 */
export function PackForm({
  submissionKey,
  today,
  catalog,
}: {
  submissionKey: string;
  today: string;
  catalog: Catalog;
}) {
  const { state, pending, form, message } = useEntryForm(savePackReceipt, EMPTY, (data) => {
    const units = unitsOfProduct(data, catalog, 'actualQuantity');
    const expected = textOf(data, 'expectedQuantity');
    return `Delivery check${units ? ` of ${units}` : ''}${expected ? ` (${expected} expected)` : ''}`;
  });
  const shopLabel = useShopLabel();
  const [productId, setProductId] = useState('');
  const [typeId, setTypeId] = useState<number | undefined>(undefined);
  const [sizeId, setSizeId] = useState('');
  const anchor = useRef<HTMLInputElement>(null);

  // The form clears itself after a save; the product and size follow it.
  useEffect(() => {
    const element = anchor.current?.closest('form');
    if (!element) return;
    const reset = () => {
      setProductId('');
      setTypeId(undefined);
      setSizeId('');
    };
    element.addEventListener('reset', reset);
    return () => element.removeEventListener('reset', reset);
  }, []);

  const product = catalog.products.find((each) => String(each.id) === productId);
  const type = catalog.types.find((each) => each.id === (product?.typeId ?? typeId));

  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack entry-form entry-form-pack"
      aria-label="Check a delivery"
    >
      <ShopField />
      {/* One key per render: a double-click reuses it, so the second attempt
          resolves to the row the first created rather than duplicating it. */}
      <input ref={anchor} type="hidden" name="idempotencyKey" value={submissionKey} />

      <fieldset className="entry-fieldset">
        <legend>Receipt details</legend>
        <div className="fields">
          <div className="field wide">
            <label htmlFor="pack-date">Date received</label>
            <input
              id="pack-date"
              name="businessDate"
              type="date"
              defaultValue={today}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <ProductPicker
            id="pack-product"
            catalog={catalog}
            value={productId}
            onChange={(value, chosen) => {
              setProductId(value);
              setTypeId(chosen?.typeId);
              // A size belongs to one type; a new product starts its choice afresh.
              if (chosen?.typeId !== type?.id) setSizeId('');
            }}
            disabled={pending}
            error={state.fieldErrors?.productId}
            hint="What the supplier sent. Checking a delivery does not change stock."
          />
        </div>
      </fieldset>
      <fieldset className="entry-fieldset">
        <legend>Quantities</legend>
        <div className="fields">
          <SizeField
            id="pack-size"
            label="Size"
            type={type}
            value={sizeId}
            onChange={setSizeId}
            disabled={pending}
            error={state.fieldErrors?.sizeId}
          />
          <div className="field">
            <label htmlFor="pack-expected">Expected</label>
            <input
              id="pack-expected"
              name="expectedQuantity"
              inputMode="numeric"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.expectedQuantity} />
          </div>
          <div className="field">
            <label htmlFor="pack-actual">Actually received</label>
            <input
              id="pack-actual"
              name="actualQuantity"
              inputMode="numeric"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.actualQuantity} />
          </div>
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="pack-notes">Notes</label>
        {/* An invented example: real data never belongs in shipped markup. */}
        <input
          id="pack-notes"
          name="notes"
          maxLength={NOTES_MAX}
          placeholder="Two short"
          disabled={pending}
        />
      </div>

      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Recording…' : shopLabel('Record delivery check')}
        </button>
      </div>
    </form>
  );
}
