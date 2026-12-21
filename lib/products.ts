/**
 * Products, their types and sizes, the parts safe to send to
 * a browser: the shapes, how a product is named, how an amount is written, and
 * what one item costs. No database access here, so the sale forms can work out
 * stock and profit as they are typed.
 *
 * A product type says how its products are measured. A weight type keeps
 * stock in grams, shows it in the unit the owner chose for the type (grams,
 * kilograms, ounces or pounds) and is costed per the unit chosen for that; a
 * count type counts stock in units and is costed per unit. A product's stock
 * is only ever in its own type's unit, so nothing here adds grams to units.
 *
 * Amounts typed in a type's unit become grams exactly or are refused: a pound
 * takes two decimals and an ounce one, so 0.01 lb and 0.1 oz are a whole
 * number of milligrams at either ounce (28 g or 28.35 g). Nothing is rounded
 * on the way in.
 */

import type { BusinessFormat, GramsPerOunce } from '@/lib/settings/options';

export type UnitKind = 'weight' | 'volume' | 'count';

/** The units a weight type can be shown and costed in. Stock is always grams. */
export type WeightUnit = 'g' | 'kg' | 'oz' | 'lb';

/**
 * The units a volume type can be shown and costed in (migration 0052). Stock
 * is always millilitres, kept to the microlitre as grams are to the milligram.
 */
export type VolumeUnit = 'ml' | 'l' | 'floz';

/** Any unit a measured (weight or volume) type is shown, costed or priced in. */
export type MeasureUnit = WeightUnit | VolumeUnit;

export interface MeasureUnitInfo {
  readonly value: MeasureUnit;
  /** "Kilograms", for a field's label. */
  readonly plural: string;
  /** "kilogram", after "per". */
  readonly singular: string;
  /** "kg", "L", "fl oz": how an amount in it is written. */
  readonly symbol: string;
  /** Decimals an amount typed in this unit may have, so it is whole thousandths. */
  readonly decimals: number;
}

export const WEIGHT_UNITS: readonly MeasureUnitInfo[] = [
  { value: 'g', plural: 'Grams', singular: 'gram', symbol: 'g', decimals: 3 },
  { value: 'kg', plural: 'Kilograms', singular: 'kilogram', symbol: 'kg', decimals: 3 },
  { value: 'oz', plural: 'Ounces', singular: 'ounce', symbol: 'oz', decimals: 1 },
  { value: 'lb', plural: 'Pounds', singular: 'pound', symbol: 'lb', decimals: 2 },
];

/**
 * A fluid ounce is the US one to the hundredth of a millilitre, 29.57 ml
 * (29.5735 exactly), so a tenth of one is a whole number of microlitres and
 * 1.5 fl oz can be typed. The difference is under a millilitre in 70 fl oz.
 */
export const VOLUME_UNITS: readonly MeasureUnitInfo[] = [
  { value: 'ml', plural: 'Millilitres', singular: 'millilitre', symbol: 'ml', decimals: 3 },
  { value: 'l', plural: 'Litres', singular: 'litre', symbol: 'L', decimals: 3 },
  { value: 'floz', plural: 'Fluid ounces', singular: 'fluid ounce', symbol: 'fl oz', decimals: 1 },
];

const MEASURE_UNITS: readonly MeasureUnitInfo[] = [...WEIGHT_UNITS, ...VOLUME_UNITS];

export function isWeightUnit(value: unknown): value is WeightUnit {
  return WEIGHT_UNITS.some((unit) => unit.value === value);
}

/** Whether a type is measured (by weight or volume) rather than counted. */
export function isMeasured(kind: UnitKind): kind is 'weight' | 'volume' {
  return kind !== 'count';
}

/** The units a type of this kind may be shown and costed in; none for a count type. */
export function unitsOf(kind: UnitKind): readonly MeasureUnitInfo[] {
  return kind === 'weight' ? WEIGHT_UNITS : kind === 'volume' ? VOLUME_UNITS : [];
}

/** The unit a measured type's stock is kept in: grams or millilitres. */
export function baseUnitOf(kind: UnitKind): 'g' | 'ml' {
  return kind === 'volume' ? 'ml' : 'g';
}

function unitInfo(unit: MeasureUnit) {
  return MEASURE_UNITS.find((each) => each.value === unit)!;
}

/** "kg", "L", "fl oz": how an amount in a unit is written. */
export function unitSymbol(unit: MeasureUnit): string {
  return unitInfo(unit).symbol;
}

/**
 * How a type is measured: by count, or by weight shown in one unit and costed
 * per another. A weight type made before units could be chosen is grams,
 * costed per pound, and a bare 'weight' still means that.
 */
export interface Measure {
  readonly unitKind: UnitKind;
  readonly measureUnit?: MeasureUnit | null;
  readonly costUnit?: MeasureUnit | null;
}

/** Anything that says how it is measured: a type, a product, or a bare kind. */
export type MeasureLike = UnitKind | Measure;

function measureOf(measure: MeasureLike): {
  unitKind: UnitKind;
  measureUnit: MeasureUnit;
  costUnit: MeasureUnit;
} {
  const m = typeof measure === 'string' ? { unitKind: measure } : measure;
  // A volume type with no units given is millilitres costed per litre, as
  // the database fills them (migration 0052).
  const volume = m.unitKind === 'volume';
  return {
    unitKind: m.unitKind,
    measureUnit: m.measureUnit ?? (volume ? 'ml' : 'g'),
    costUnit: m.costUnit ?? (volume ? 'l' : 'lb'),
  };
}

/**
 * Thousandths of the base unit in one of a unit: milligrams in a weight unit,
 * at the business's ounce, or microlitres in a volume unit. Whole, so sums
 * are exact.
 */
export function milligramsPer(unit: MeasureUnit, gramsPerOunce: GramsPerOunce): number {
  const ounceMg = Math.round(gramsPerOunce * 1000);
  switch (unit) {
    case 'g':
      return 1000;
    case 'kg':
      return 1_000_000;
    case 'oz':
      return ounceMg;
    case 'lb':
      return 16 * ounceMg;
    case 'ml':
      return 1000;
    case 'l':
      return 1_000_000;
    case 'floz':
      return 29_570;
  }
}

/** "Kilograms", "Grams" or "Units": what an amount field of this type is in. */
export function amountUnitWord(measure: MeasureLike): string {
  const m = measureOf(measure);
  return m.unitKind === 'count' ? 'Units' : unitInfo(m.measureUnit).plural;
}

/** The symbol an amount of this type is written with: "kg", "g", or "units". */
export function amountUnitSymbol(measure: MeasureLike): string {
  const m = measureOf(measure);
  return m.unitKind === 'count' ? 'units' : unitSymbol(m.measureUnit);
}

/** The symbol a type's cost is per: "lb", "L", or "unit". */
export function costUnitSymbol(measure: MeasureLike): string {
  const m = measureOf(measure);
  return m.unitKind === 'count' ? 'unit' : unitSymbol(m.costUnit);
}

/**
 * An amount typed in a type's unit, as the grams (or units) it is stored in.
 *
 * Exact or refused: null when the number has more decimals than the unit
 * takes, so it would not be a whole number of milligrams. A count amount is
 * passed through; the database refuses a fraction of a unit (SC022).
 */
export function toBaseAmount(
  typed: string,
  measure: MeasureLike,
  gramsPerOunce: GramsPerOunce,
): string | null {
  const m = measureOf(measure);
  const value = typed.trim();
  if (m.unitKind === 'count') return value;
  const unit = unitInfo(m.measureUnit);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  const digits = fraction.replace(/0+$/, '');
  if (digits.length > unit.decimals) return null;
  // Exact integer arithmetic: the typed number in 10^-decimals, times the
  // unit's milligrams, divided back down. The decimals allowed make it whole.
  const scale = 10n ** BigInt(unit.decimals);
  const scaled = BigInt(whole ?? '0') * scale + BigInt(digits.padEnd(unit.decimals, '0') || '0');
  const product = scaled * BigInt(milligramsPer(m.measureUnit, gramsPerOunce));
  if (product % scale !== 0n) return null;
  const mg = product / scale;
  const grams = `${mg / 1000n}.${String(mg % 1000n).padStart(3, '0')}`;
  return `${sign}${grams}`;
}

/**
 * Grams (or units) as the number typed in a type's unit: what a form shows
 * for an amount already recorded, so saving it unchanged sends the same
 * grams back. At most six decimals; an amount that is not exact in the unit
 * (only possible for one recorded in another) is shown to six and would be
 * refused on save rather than changed.
 */
export function fromBaseAmount(
  amount: number | string,
  measure: MeasureLike,
  gramsPerOunce: GramsPerOunce,
): string {
  const m = measureOf(measure);
  if (m.unitKind === 'count') return String(Number(amount));
  const mg = Math.round(Number(amount) * 1000);
  const value = mg / milligramsPer(m.measureUnit, gramsPerOunce);
  return String(Math.round(value * 1e6) / 1e6);
}

export const UNIT_KINDS: readonly { value: UnitKind; label: string }[] = [
  { value: 'weight', label: 'By weight' },
  { value: 'volume', label: 'By volume (ml, L, fl oz)' },
  { value: 'count', label: 'By count (units)' },
];

/** How the business writes quantities, and how many grams make its ounce. */
export type UnitFormat = Pick<BusinessFormat, 'locale' | 'gramsPerOunce'>;

/**
 * The pound a weight type is costed by: sixteen of the business's ounces, so
 * 448 g at the trade's 28 g and 453.6 g at the true 28.35 g. Worked in
 * milligrams, so 16 × 28.35 is exactly 453.6 rather than a hair under.
 */
export function gramsPerPound(gramsPerOunce: GramsPerOunce): number {
  return (16 * Math.round(gramsPerOunce * 1000)) / 1000;
}

export interface ProductSize {
  readonly id: number;
  readonly label: string;
  /** One item's amount in the type's base unit: grams, or units. */
  readonly amount: number;
  readonly isActive: boolean;
  readonly version: number;
}

export interface ProductType {
  readonly id: number;
  readonly name: string;
  readonly unitKind: UnitKind;
  /** For a weight or volume type: the unit amounts are shown in, and the one cost is per. */
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  /**
   * The sales tax a sale of this type charges off an invoice (migration
   * 0050), or null for none. Each sale keeps the rate it was made under.
   */
  readonly taxRateId: number | null;
  readonly isActive: boolean;
  readonly version: number;
  /** In the order the forms offer them. */
  readonly sizes: readonly ProductSize[];
}

export interface Product {
  readonly id: number;
  readonly typeId: number;
  readonly typeName: string;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  readonly brandName: string;
  readonly varietyName: string;
  /**
   * In the type's base unit: one shop's, when the list was asked for a shop
   * (stock is kept per shop, migration 0010), else the install's.
   */
  readonly onHand: number;
  /** In the type's base unit, across every shop. */
  readonly onHandAllShops?: number;
  /**
   * Its variants (migration 0009), each with its own stock, in the order
   * offered; empty for a product sold as one thing. A product with variants
   * is received, counted and sold by variant.
   */
  readonly variants?: readonly ProductVariant[];
  readonly isActive: boolean;
  readonly version: number;
  /**
   * Per the type's cost unit (a kilogram, a pound…) for a weight type, per
   * unit for a count type. Present only
   * when the list was asked for cost; null if unset.
   */
  readonly costCents?: number | null;
  /**
   * Its saved selling prices (migration 0027), one per size, and for a
   * weight type one per unit of its measure unit (sizeId null). A sale form
   * starts with the one that matches.
   */
  readonly prices?: readonly ProductPrice[];
}

/** A product's saved selling price for one size, or per unit of weight (sizeId null). */
export interface ProductPrice {
  readonly sizeId: number | null;
  /** Null once cleared. */
  readonly priceCents: number | null;
  /** For saving it again without overwriting someone else's change unseen. */
  readonly version: number;
}

/** The saved price a sale of `product` in `sizeId` (or BY_WEIGHT as null) starts with. */
export function savedPrice(
  product: Pick<Product, 'prices'> | undefined,
  sizeId: number | null,
): number | null {
  return product?.prices?.find((price) => price.sizeId === sizeId)?.priceCents ?? null;
}

/** One size or colour of a product, with its own stock (migration 0009). */
export interface ProductVariant {
  readonly id: number;
  readonly label: string;
  /** In the type's base unit: one shop's, or the install's, as the product's is. */
  readonly onHand: number;
  /** In the type's base unit, across every shop. */
  readonly onHandAllShops?: number;
  readonly isActive: boolean;
  readonly version: number;
}

/** "Brand · Name (Type)", the way a product is named everywhere. */
export function productLabel(product: {
  brandName: string;
  varietyName: string;
  typeName: string;
}): string {
  return `${product.brandName} · ${product.varietyName} (${product.typeName})`;
}

/** A product, and the variant if a line names one: "Brand · Name (Type) · M / Red". */
export function goodsLabel(line: {
  brandName: string;
  varietyName: string;
  typeName: string;
  variantLabel?: string | null;
  /** A charge on an invoice that is not stock (migration 0017): named by its label alone. */
  chargeLabel?: string | null;
}): string {
  if (line.chargeLabel) return line.chargeLabel;
  return line.variantLabel ? `${productLabel(line)} · ${line.variantLabel}` : productLabel(line);
}

/** What a product's cost is per: "kilogram", "pound", "gram", "ounce" or "unit". */
export function costPer(measure: MeasureLike): string {
  const m = measureOf(measure);
  return m.unitKind === 'count' ? 'unit' : unitInfo(m.costUnit).singular;
}

/** How many base units the cost is for: the grams in the cost unit, or one unit. */
export function costBasis(measure: MeasureLike, gramsPerOunce: GramsPerOunce): number {
  const m = measureOf(measure);
  return m.unitKind === 'count' ? 1 : milligramsPer(m.costUnit, gramsPerOunce) / 1000;
}

/**
 * What one item of a size costs, to the cent: its share of the cost unit for a
 * weight type, or the unit cost times the units in it for a count type.
 *
 * Rounded, because a cost per kilogram or pound does not always divide by the
 * size; the error is under a cent an item and is the same rounding the money
 * columns force.
 */
export function unitCostCents(
  costCents: number,
  measure: MeasureLike,
  sizeAmount: number | string,
  gramsPerOunce: GramsPerOunce,
): number {
  const m = measureOf(measure);
  if (m.unitKind === 'count') return Math.round(costCents * Number(sizeAmount));
  // In milligrams, so the division is of whole numbers: a size is stored to
  // the milligram (numeric(14, 3)) and a cost unit is a whole number of them.
  const sizeMg = Math.round(Number(sizeAmount) * 1000);
  return Math.round((costCents * sizeMg) / milligramsPer(m.costUnit, gramsPerOunce));
}

const numbers = new Map<string, Intl.NumberFormat>();

function quantity(value: number, locale: string): string {
  let format = numbers.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
    numbers.set(locale, format);
  }
  return format.format(value);
}

/**
 * An amount in a type's unit. Grams read "1,344 g (3 lb)" when they are a
 * whole number of the cost unit, "1,300 g" otherwise; other units read
 * "12.5 kg" or "3 lb"; a count reads "12 units".
 */
export function amountText(amount: number, measure: MeasureLike, format: UnitFormat): string {
  const m = measureOf(measure);
  if (m.unitKind === 'count') {
    return `${quantity(amount, format.locale)} ${amount === 1 ? 'unit' : 'units'}`;
  }
  const amountMg = Math.round(amount * 1000);
  const base = baseUnitOf(m.unitKind);
  if (m.measureUnit !== base) {
    const value = amountMg / milligramsPer(m.measureUnit, format.gramsPerOunce);
    return `${quantity(value, format.locale)} ${unitSymbol(m.measureUnit)}`;
  }
  const text = `${quantity(amount, format.locale)} ${base}`;
  if (m.costUnit === base) return text;
  const costMg = milligramsPer(m.costUnit, format.gramsPerOunce);
  return amount > 0 && amountMg % costMg === 0
    ? `${text} (${quantity(amountMg / costMg, format.locale)} ${unitSymbol(m.costUnit)})`
    : text;
}

/** A size as a select offers it: "QP (112 g)", "Case (10 kg)", or "Each". */
export function sizeText(
  size: { label: string; amount: number },
  measure: MeasureLike,
  format: Pick<UnitFormat, 'locale'> & Partial<Pick<UnitFormat, 'gramsPerOunce'>>,
): string {
  const m = measureOf(measure);
  if (m.unitKind === 'count') {
    return size.amount === 1
      ? size.label
      : `${size.label} (${quantity(size.amount, format.locale)} units)`;
  }
  const base = baseUnitOf(m.unitKind);
  if (m.measureUnit === base) {
    return `${size.label} (${quantity(size.amount, format.locale)} ${base})`;
  }
  const value =
    Math.round(size.amount * 1000) / milligramsPer(m.measureUnit, format.gramsPerOunce ?? 28);
  return `${size.label} (${quantity(value, format.locale)} ${unitSymbol(m.measureUnit)})`;
}

/**
 * The sizes a form may offer for a type: the active ones, plus the one a
 * correction was recorded with, so saving it unchanged never changes it.
 */
export function sizeOptionsFor(
  type: Pick<ProductType, 'sizes'> | undefined,
  currentSizeId?: number | null,
): readonly ProductSize[] {
  if (!type) return [];
  return type.sizes.filter((size) => size.isActive || size.id === currentSizeId);
}

/** How much stock one line of a sale takes: its size times its quantity. */
export function amountOfSale(sizeAmount: number | undefined, quantity: string): number | null {
  const count = Number(quantity);
  if (sizeAmount === undefined || !Number.isInteger(count) || count <= 0) return null;
  return sizeAmount * count;
}

/**
 * Grams as whole milligrams, exactly: read digit by digit from the text the
 * database stores (numeric(14, 3)), which a float would round past 2^53.
 */
function milligramsOf(grams: number | string): bigint {
  const match = typeof grams === 'string' ? /^(\d+)(?:\.(\d{1,3}))?$/.exec(grams.trim()) : null;
  if (match) return BigInt(match[1]!) * 1000n + BigInt((match[2] ?? '').padEnd(3, '0'));
  return BigInt(Math.round(Number(grams) * 1000));
}

/** What a size select sends for goods sold by their actual weight. */
export const BY_WEIGHT = 'weight';

/** The label a sale sold by weight carries where a size's would be. */
export const BY_WEIGHT_LABEL = 'By weight';

/** The label a sale sold by volume carries (migration 0052). */
export const BY_VOLUME_LABEL = 'By volume';

/** "By weight" or "By volume": what a sale sold by its measure is labelled. */
export function byMeasureLabel(kind: UnitKind): string {
  return kind === 'volume' ? BY_VOLUME_LABEL : BY_WEIGHT_LABEL;
}

/**
 * What goods sold by their actual weight come to: the weight at the price
 * per unit, to the cent, half a cent and over rounded up (the owner, 2026-12-03).
 * 1.37 kg at $8.99 a kilogram is $12.3163, so $12.32.
 *
 * Exact: whole milligrams and cents in BigInt, the same arithmetic the
 * database prices the line with (migration 0006), so the total a form shows
 * is the total recorded. `exact` says whether anything was rounded, so the
 * form can say so.
 */
export function weighedPrice(
  grams: number | string,
  pricePerUnitCents: number,
  unit: MeasureUnit,
  gramsPerOunce: GramsPerOunce,
): { cents: number; exact: boolean } {
  const mg = milligramsOf(grams);
  const per = BigInt(milligramsPer(unit, gramsPerOunce));
  const scaled = mg * BigInt(pricePerUnitCents);
  return {
    cents: Number((2n * scaled + per) / (2n * per)),
    exact: scaled % per === 0n,
  };
}

/** What a weight type's goods are priced per when sold by weight: its own unit. */
export function priceUnitOf(measure: MeasureLike): MeasureUnit {
  return measureOf(measure).measureUnit;
}

/** "kilogram", "pound": what a price per unit is per, after "per". */
export function weightUnitName(unit: MeasureUnit): string {
  return unitInfo(unit).singular;
}

/**
 * Why an adjustment changed the count (migration 0030), so losses add up by
 * cause. 'count' is a recount, and every stocktake's.
 */
export const ADJUSTMENT_REASONS = [
  'count',
  'damaged',
  'expired',
  'stolen',
  'own_use',
  'found',
  'correction',
  'other',
] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const ADJUSTMENT_REASON_TEXT: Record<AdjustmentReason, string> = {
  count: 'Recounted',
  damaged: 'Damaged',
  expired: 'Expired or spoiled',
  stolen: 'Stolen or missing',
  own_use: 'Used in the shop',
  found: 'Found',
  correction: 'Entered wrongly',
  other: 'Other',
};
