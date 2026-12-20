import type { PoolClient } from 'pg';
import type { GramsPerOunce } from '@/lib/settings/options';
import { LedgerRefusalError } from './errors';
import { MAX_MONEY_CENTS } from '@/lib/money';
import { discountCents, type Discount } from '@/lib/discount';
import { readBusinessSettings } from '@/lib/settings/business';
import {
  byMeasureLabel,
  isMeasured,
  priceUnitOf,
  toBaseAmount,
  unitCostCents,
  weighedPrice,
  type UnitKind,
  type MeasureUnit,
} from '@/lib/products';
import type { SaleGoods } from './schemas';

/**
 * The product and size a sale names. Kept apart from
 * products.ts so the sale mutations can use them without the two modules
 * importing each other.
 */

export interface ProductForSale {
  readonly id: number;
  readonly typeId: number;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  readonly brandId: number;
  readonly varietyId: number;
  readonly brandName: string;
  readonly varietyName: string;
  /** Per the type's cost unit for a weight type, per unit for a count type. */
  readonly costCents: number | null;
  readonly isActive: boolean;
}

export interface SizeForSale {
  readonly id: number;
  readonly label: string;
  /** In the product's base unit, as the column stores it. */
  readonly amount: string;
}

/** The product a sale names, inside the sale's transaction. */
export async function productForSale(
  client: PoolClient,
  productId: number,
  { allowRetired = false } = {},
): Promise<ProductForSale> {
  const { rows } = await client.query<ProductForSale>(
    `SELECT p.id::int, p.product_type_id::int AS "typeId", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
            p.brand_id::int AS "brandId", p.variety_id::int AS "varietyId",
            b.name AS "brandName", v.canonical_name AS "varietyName",
            p.cost_cents AS "costCents", p.is_active AS "isActive"
       FROM products p
       JOIN product_types t ON t.id = p.product_type_id
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties v ON v.id = p.variety_id
      WHERE p.id = $1`,
    [productId],
  );
  const product = rows[0];
  if (!product) throw new LedgerRefusalError('product_unknown');
  if (!product.isActive && !allowRetired) throw new LedgerRefusalError('product_retired');
  return product;
}

/**
 * The size a sale names, which must be one of its product's type. The
 * database refuses any other (SC020); this says so before it is asked. A
 * retired size is refused on a new sale and allowed where a correction keeps
 * the size it was recorded with.
 */
export async function sizeForSale(
  client: PoolClient,
  product: ProductForSale,
  sizeId: number,
  { allowRetired = false } = {},
): Promise<SizeForSale> {
  const { rows } = await client.query<SizeForSale & { typeId: number; isActive: boolean }>(
    `SELECT id::int, label, amount::text AS amount, product_type_id::int AS "typeId",
            is_active AS "isActive"
       FROM product_sizes WHERE id = $1`,
    [sizeId],
  );
  const size = rows[0];
  if (!size || size.typeId !== product.typeId) throw new LedgerRefusalError('size_not_of_type');
  if (!size.isActive && !allowRetired) throw new LedgerRefusalError('size_retired');
  return { id: size.id, label: size.label, amount: size.amount };
}

/** One item's cost at the product's cost now, or null while it has none. */
export function costOfItem(
  product: ProductForSale,
  size: SizeForSale,
  gramsPerOunce: GramsPerOunce,
): number | null {
  return product.costCents === null
    ? null
    : unitCostCents(product.costCents, product, size.amount, gramsPerOunce);
}

/**
 * An amount typed in a product type's unit (kilograms, pounds…) as the grams
 * or units stored. Refused rather than rounded when it has more decimals than
 * the unit takes.
 */
export async function baseAmount(
  client: PoolClient,
  typed: string,
  measure: { unitKind: UnitKind; measureUnit: MeasureUnit | null; costUnit: MeasureUnit | null },
): Promise<string> {
  const { gramsPerOunce } = await readBusinessSettings(client);
  const amount = toBaseAmount(typed, measure, gramsPerOunce);
  if (amount === null) throw new LedgerRefusalError('unit_precision');
  return amount;
}

/**
 * One line of a sale as it is written: a number of a size at a price each, or
 * goods sold by their actual weight at a price per unit.
 */
export interface SaleLine {
  /** Which variant of the product (migration 0009), or null for one sold as one thing. */
  readonly variantId: number | null;
  readonly sizeId: number | null;
  readonly sizeLabel: string;
  /** One item's amount in grams or units; for goods sold by weight, the weight. */
  readonly sizeAmount: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly priceUnit: MeasureUnit | null;
  readonly pricePerUnitCents: number | null;
  readonly unitCostCents: number | null;
  /**
   * The discount (migration 0027): a percent as typed, whose cents the
   * database works out, or null with the cents given; 0 cents for none.
   */
  readonly discountPercent: string | null;
  readonly discountCents: number;
}

/**
 * Goods sold by their actual weight, a weight in grams at a price per the
 * type's unit, priced as the database prices it: rounded half up to the cent.
 */
export function weighedLine(
  product: ProductForSale,
  grams: string,
  goods: {
    readonly pricePerUnitCents: number;
    readonly variantId?: number | null | undefined;
    readonly discount?: Discount | null;
  },
  gramsPerOunce: GramsPerOunce,
): SaleLine {
  const priceUnit = priceUnitOf(product);
  const weighed = weighedPrice(grams, goods.pricePerUnitCents, priceUnit, gramsPerOunce).cents;
  // A weight at a price is the one figure no form field states, so its
  // limit is kept here rather than in the form's checks.
  if (weighed > MAX_MONEY_CENTS) throw new LedgerRefusalError('line_too_large');
  return {
    ...lineDiscount(weighed, goods.discount),
    variantId: goods.variantId ?? null,
    sizeId: null,
    sizeLabel: byMeasureLabel(product.unitKind),
    sizeAmount: grams,
    quantity: 1,
    unitPriceCents: weighed,
    priceUnit,
    pricePerUnitCents: goods.pricePerUnitCents,
    unitCostCents:
      product.costCents === null
        ? null
        : unitCostCents(product.costCents, product, grams, gramsPerOunce),
  };
}

/** A line's discount as it is written, checked against what the line comes to. */
function lineDiscount(
  grossCents: number,
  discount: Discount | null | undefined,
): { discountPercent: string | null; discountCents: number } {
  const given = discount ?? null;
  const cents = discountCents(grossCents, given);
  if (cents > grossCents) throw new LedgerRefusalError('discount_too_large');
  return {
    discountPercent: given !== null && 'percent' in given ? given.percent : null,
    discountCents: cents,
  };
}

/**
 * What a sale's goods come to, inside its transaction. A size is checked as
 * `sizeForSale` does. Goods sold by weight must be of a weight type (the
 * database refuses any other, SC041); the weight typed in the type's unit
 * becomes grams, or is refused if too precise, and is priced at the price per
 * that unit, rounded half up to the cent, as the database prices it too.
 */
export async function saleLine(
  client: PoolClient,
  product: ProductForSale,
  goods: SaleGoods,
  { allowRetiredSize = false } = {},
): Promise<SaleLine> {
  const { gramsPerOunce } = await readBusinessSettings(client);
  if (goods.sizeId === null) {
    if (!isMeasured(product.unitKind)) throw new LedgerRefusalError('not_by_weight');
    const grams = await baseAmount(client, goods.weight, product);
    return weighedLine(product, grams, goods, gramsPerOunce);
  }
  const size = await sizeForSale(client, product, goods.sizeId, {
    allowRetired: allowRetiredSize,
  });
  return {
    ...lineDiscount(goods.quantity * goods.unitPriceCents, goods.discount),
    variantId: goods.variantId ?? null,
    sizeId: size.id,
    sizeLabel: size.label,
    sizeAmount: size.amount,
    quantity: goods.quantity,
    unitPriceCents: goods.unitPriceCents,
    priceUnit: null,
    pricePerUnitCents: null,
    unitCostCents: costOfItem(product, size, gramsPerOunce),
  };
}
