'use client';

import { ControlledSelect } from '@/components/controlled';
import { useBusinessFormat } from '@/components/business-format';
import {
  BY_WEIGHT,
  byMeasureLabel,
  isMeasured,
  sizeOptionsFor,
  sizeText,
  type ProductType,
} from '@/lib/products';
import { FieldError } from '@/components/field-error';

/**
 * The choices a size select offers for a type: its sizes, and, where goods
 * may be sold by their actual weight, "By weight" for a weight type.
 */
export function sizeChoices(
  type: ProductType | undefined,
  byWeight: boolean,
  format: Parameters<typeof sizeText>[2],
  /** A size a saved line already has, offered even if since retired. */
  currentSizeId?: number | null,
): { value: string; text: string }[] {
  if (!type) return [];
  const sizes = sizeOptionsFor(type, currentSizeId).map((size) => ({
    value: String(size.id),
    text: sizeText(size, type, format),
  }));
  if (!byWeight || !isMeasured(type.unitKind)) return sizes;
  const what = type.unitKind === 'volume' ? 'the amount' : 'the weight';
  return [...sizes, { value: BY_WEIGHT, text: `${byMeasureLabel(type.unitKind)} (enter ${what})` }];
}

/**
 * The size a sale or a pack receipt is of: one of its product's type's, or
 * for a sale of a weight type, its actual weight (`byWeight`). A type with
 * one choice only, as a counted type with no packs is ("Each"), needs no
 * choice, so it is sent without a select. Controlled, so a new product starts
 * the choice afresh.
 */
export function SizeField({
  id,
  type,
  value,
  onChange,
  disabled,
  error,
  label = 'Size',
  placeholder = `Select ${label.toLowerCase()}`,
  byWeight = false,
  name = 'sizeId',
  current,
}: {
  /** The size a saved line already has, kept on offer if it was since retired. */
  current?: number | null | undefined;
  id: string;
  type: ProductType | undefined;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string | undefined;
  label?: string;
  /** The empty choice's text, once a product is chosen. */
  placeholder?: string;
  byWeight?: boolean;
  /** The field's name in the form; an invoice's lines each have their own. */
  name?: string;
}) {
  const money = useBusinessFormat();
  const choices = sizeChoices(type, byWeight, money, current);
  const only = choices.length === 1 ? choices[0] : undefined;

  return (
    <div className="field">
      {only ? (
        <>
          <input type="hidden" name={name} value={only.value} />
          <span className="label" id={id}>
            {label}
          </span>
          <p className="muted" aria-labelledby={id}>
            {only.value === BY_WEIGHT && type ? byMeasureLabel(type.unitKind) : only.text}
          </p>
        </>
      ) : (
        <>
          <label htmlFor={id}>{label}</label>
          <ControlledSelect
            id={id}
            name={name}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            required
            disabled={disabled || !type}
          >
            <option value="" disabled>
              {type ? placeholder : 'Choose a product first'}
            </option>
            {choices.map((option) => (
              <option key={option.value} value={option.value}>
                {option.text}
              </option>
            ))}
          </ControlledSelect>
          {type && choices.length === 0 ? (
            <p className="muted small">
              {type.name} has no sizes yet. Add one under Stock → Product types.
            </p>
          ) : null}
        </>
      )}
      <FieldError message={error} />
    </div>
  );
}
