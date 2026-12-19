import { BY_WEIGHT, goodsLabel, unitSymbol, type MeasureUnit } from '@/lib/products';
import { formatCents, parseMoneyToCents, type MoneyFormat } from '@/lib/money';

/**
 * Pieces of the confirmation an entry form shows after a save, read from what
 * it submitted. A field that is missing or does not parse is left out rather
 * than guessed: the server has already accepted the entry, so this only says
 * what it was.
 */

/** A submitted amount as money ("$42.10"), or null. */
export function moneyOf(formData: FormData, name: string, format: MoneyFormat): string | null {
  const parsed = parseMoneyToCents(String(formData.get(name) ?? ''));
  return parsed.ok ? formatCents(parsed.cents, format) : null;
}

/** A submitted field's text, trimmed, or null when blank. */
export function textOf(formData: FormData, name: string): string | null {
  const value = String(formData.get(name) ?? '').trim();
  return value === '' ? null : value;
}

/** The name of the option a select submitted, from the list it was drawn from. */
export function nameOf(
  formData: FormData,
  name: string,
  options: readonly { id: number; name: string }[],
): string | null {
  const id = Number(formData.get(name));
  return options.find((option) => option.id === id)?.name ?? null;
}

/**
 * "3 × QP Brand · Name (Type)" or "2 × Each Brand · Name (Type)", from the
 * quantity, the size and the product chosen. A pack receipt counts what
 * arrived, so it names its own quantity field.
 */
export function unitsOfProduct(
  formData: FormData,
  catalog: {
    products: readonly {
      id: number;
      typeId: number;
      brandName: string;
      varietyName: string;
      typeName: string;
      variants?: readonly { id: number; label: string }[] | undefined;
    }[];
    types: readonly {
      id: number;
      measureUnit?: MeasureUnit | null;
      sizes: readonly { id: number; label: string }[];
    }[];
  },
  quantityField = 'quantity',
): string | null {
  const product = catalog.products.find((each) => each.id === Number(formData.get('productId')));
  const type = catalog.types.find((each) => each.id === product?.typeId);
  const variant = product?.variants?.find((each) => each.id === Number(formData.get('variantId')));
  // "Brand · Name (Type) · M / Red" for a product sold by variant.
  const label = product ? goodsLabel({ ...product, variantLabel: variant?.label ?? null }) : null;
  if (formData.get('sizeId') === BY_WEIGHT) {
    // "1.37 kg of Brand · Name (Type)": goods sold by their actual weight.
    const weight = textOf(formData, 'weight');
    if (!weight) return null;
    return [`${weight} ${type?.measureUnit ? unitSymbol(type.measureUnit) : 'g'}`, label]
      .filter(Boolean)
      .join(' of ');
  }
  const quantity = textOf(formData, quantityField);
  const sizeId = Number(formData.get('sizeId'));
  const size = type?.sizes.find((each) => each.id === sizeId);
  if (!quantity || !size) return null;
  return [`${quantity} × ${size.label}`, label].filter(Boolean).join(' ');
}

/** "at $10.00 each", or "at $8.99 per kg" for goods sold by weight; null if unreadable. */
export function priceOfSale(
  formData: FormData,
  catalog: {
    products: readonly { id: number; typeId: number }[];
    types: readonly { id: number; measureUnit?: MeasureUnit | null }[];
  },
  format: MoneyFormat,
): string | null {
  if (formData.get('sizeId') === BY_WEIGHT) {
    const price = moneyOf(formData, 'pricePerUnit', format);
    const product = catalog.products.find((each) => each.id === Number(formData.get('productId')));
    const type = catalog.types.find((each) => each.id === product?.typeId);
    const unit = type?.measureUnit ? unitSymbol(type.measureUnit) : 'g';
    return price ? `at ${price} per ${unit}` : null;
  }
  const price = moneyOf(formData, 'unitPrice', format);
  return price ? `at ${price} each` : null;
}

/** "Expense of $42.10 (Tab)". */
export function describeExpense(
  formData: FormData,
  categories: readonly { id: number; name: string }[],
  format: MoneyFormat,
): string {
  const amount = moneyOf(formData, 'amount', format);
  const category = nameOf(formData, 'categoryId', categories);
  return `Expense${amount ? ` of ${amount}` : ''}${category ? ` (${category})` : ''}`;
}
