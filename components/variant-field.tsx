'use client';

import { ControlledSelect } from '@/components/controlled';
import { useBusinessFormat } from '@/components/business-format';
import { amountText, type ProductVariant } from '@/lib/products';
import type { ProductChoice } from './product-picker';
import { FieldError } from '@/components/field-error';

/** The variants a form offers for a product: its active ones, in order. */
export function variantChoices(
  product: ProductChoice | undefined,
  /** A variant a saved line already has, offered even if since retired. */
  currentVariantId?: number | null,
): readonly ProductVariant[] {
  return (product?.variants ?? []).filter(
    (variant) => variant.isActive || variant.id === currentVariantId,
  );
}

/**
 * Which variant of the product, for a product that comes in sizes or colours
 * (migration 0009). Shown only once a product with variants is chosen; a
 * product sold as one thing sends none. The database refuses a line of a
 * product with variants that names none (SC043), so the select is required.
 */
export function VariantField({
  id,
  name = 'variantId',
  product,
  value,
  onChange,
  disabled,
  error,
  current,
}: {
  id: string;
  /** The variant a saved line already has, kept on offer if it was since retired. */
  current?: number | null | undefined;
  /** The field's name in the form; an invoice's lines each have their own. */
  name?: string;
  product: ProductChoice | undefined;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string | undefined;
}) {
  const money = useBusinessFormat();
  const variants = variantChoices(product, current);
  if (!product || variants.length === 0) return null;

  return (
    <div className="field">
      <label htmlFor={id}>Variant</label>
      <ControlledSelect
        id={id}
        name={name}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
        disabled={disabled}
      >
        <option value="" disabled>
          Choose which one
        </option>
        {variants.map((variant) => (
          <option key={variant.id} value={variant.id}>
            {variant.label} · {amountText(variant.onHand, product, money)}
          </option>
        ))}
      </ControlledSelect>
      <FieldError message={error} />
    </div>
  );
}
