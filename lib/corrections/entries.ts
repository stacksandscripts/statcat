import { formatDay } from '@/lib/reporting/days';
import { getPool } from '@/lib/db/client';
import { getBusinessSettings } from '@/lib/settings/business';
import { formatCents, type MoneyFormat } from '@/lib/money';
import { discountText } from '@/lib/discount';
import { listBuyers } from '@/lib/revenue/buyers';
import { listRevenueLines } from '@/lib/revenue/lines';
import { lineField } from '@/lib/revenue/line-amounts';
import { listExpenseCategories } from '@/lib/revenue/queries';
import { PAY_IS_THE_OWNERS } from '@/lib/revenue/errors';
import { listStaff } from '@/lib/revenue/staff';
import { listPayees } from '@/lib/revenue/payees';
import { listProducts, listProductTypes } from '@/lib/revenue/products';
import {
  BY_WEIGHT,
  amountText,
  baseUnitOf,
  byMeasureLabel,
  unitSymbol,
  amountUnitWord,
  fromBaseAmount,
  productLabel,
  sizeText,
  type UnitFormat,
  type UnitKind,
  type MeasureUnit,
} from '@/lib/products';
import type { FieldSpec } from './fields';
import type { EntryKind } from './kinds';

/**
 * One recorded entry, as its correction page shows it: what it is, the fields
 * a correction may change with their values now, and what voiding it does.
 */
export interface CorrectableEntry {
  readonly kind: EntryKind;
  readonly id: number;
  readonly version: number;
  readonly businessDate: string;
  /** "Expense · Supplies · $12.00" */
  readonly title: string;
  readonly fields: readonly FieldSpec[];
  /** For a shop that counts in lines: the fields whose sum is the figure. */
  readonly totalOf?: readonly string[];
  /** What voiding takes away, in a sentence. */
  readonly voidEffect: string;
  /** Why it cannot be changed, if it cannot: already voided or written off. */
  readonly closedBecause: string | null;
  /** A charge sold off an invoice (migration 0051), corrected as a charge. */
  readonly charge?: true;
}

const money = (cents: number) => (cents / 100).toFixed(2);

const notesField = (value: string | null): FieldSpec => ({
  name: 'notes',
  label: 'Notes',
  type: 'text',
  value: value ?? '',
  wide: true,
});

/**
 * The options, with the recorded one added if it is no longer offered. A
 * select whose options omit its value falls back to the first, so correcting
 * an amount would quietly move the entry to another buyer or category.
 */
function withCurrent(
  options: readonly { id: number; name: string }[],
  id: number,
  name: string,
): { value: string; label: string }[] {
  const list = options.map((option) => ({ value: String(option.id), label: option.name }));
  return list.some((option) => option.value === String(id))
    ? list
    : [{ value: String(id), label: `${name} (retired)` }, ...list];
}

/**
 * What a sale was of: its product, chosen from the catalog, and its size.
 *
 * Each select includes the value the sale was recorded with, even when that
 * product or size has since been retired, so saving unchanged changes
 * nothing. Sizes are offered across every type, named with their type; a
 * size of another type than the product's is refused when saved (SC020).
 */
async function goodsFields(
  row: {
    product_id: number;
    brand_name: string;
    variety_name: string;
    type_name: string;
    size_id: number | null;
    size_label: string;
  },
  format: UnitFormat,
): Promise<FieldSpec[]> {
  const [products, types] = await Promise.all([listProducts(), listProductTypes()]);
  const sizes = types.flatMap((type) =>
    type.sizes
      .filter((size) => size.isActive)
      .map((size) => ({
        id: size.id,
        name: `${type.name} · ${sizeText(size, type, format)}`,
      })),
  );
  return [
    {
      name: 'productId',
      label: 'Product',
      type: 'select',
      value: String(row.product_id),
      options: withCurrent(
        products.map((product) => ({ id: product.id, name: productLabel(product) })),
        row.product_id,
        productLabel({
          brandName: row.brand_name,
          varietyName: row.variety_name,
          typeName: row.type_name,
        }),
      ),
      required: true,
      wide: true,
    },
    {
      name: 'sizeId',
      label: 'Size',
      type: 'select',
      value: String(row.size_id),
      options: withCurrent(sizes, row.size_id!, `${row.type_name} · ${row.size_label}`),
      required: true,
    },
  ];
}

/**
 * What goods sold by their actual weight were (migration 0006): the product,
 * the weight in its type's unit and the price per that unit. The line stays
 * sold by weight; its price is worked out again from these when saved.
 */
async function weighedFields(row: GoodsRow, format: UnitFormat): Promise<FieldSpec[]> {
  const [product] = await goodsFields(row, format);
  const unit = unitSymbol(row.price_unit ?? row.measure_unit ?? baseUnitOf(row.unitKind));
  return [
    product!,
    {
      name: 'sizeId',
      label: 'Size',
      type: 'select',
      value: BY_WEIGHT,
      options: [{ value: BY_WEIGHT, label: byMeasureLabel(row.unitKind) }],
      required: true,
    },
    {
      name: 'weight',
      label: `${row.unitKind === 'volume' ? 'Amount' : 'Weight'} (${unit})`,
      type: 'text',
      value: fromBaseAmount(row.size_amount, row, format.gramsPerOunce),
      required: true,
    },
    {
      name: 'pricePerUnit',
      label: `Price per ${unit}`,
      type: 'money',
      value: money(row.price_per_unit_cents ?? 0),
      required: true,
    },
  ];
}

/**
 * Which variant of its product a sale was (migration 0009), when any product
 * has them or the sale names one. Offered across every product, named with
 * it, as sizes are; one of another product is refused when saved. "None" is
 * for a product sold as one thing.
 */
function variantField(
  row: GoodsRow,
  products: Awaited<ReturnType<typeof listProducts>>,
): FieldSpec[] {
  const variants = products.flatMap((product) =>
    (product.variants ?? [])
      .filter((variant) => variant.isActive)
      .map((variant) => ({ id: variant.id, name: `${productLabel(product)} · ${variant.label}` })),
  );
  if (variants.length === 0 && row.variant_id === null) return [];
  const options = [
    { value: '', label: 'None' },
    ...(row.variant_id === null
      ? variants.map((v) => ({ value: String(v.id), label: v.name }))
      : withCurrent(
          variants,
          row.variant_id,
          `${productLabel({
            brandName: row.brand_name,
            varietyName: row.variety_name,
            typeName: row.type_name,
          })} · ${row.variant_label ?? ''}`,
        )),
  ];
  return [
    {
      name: 'variantId',
      label: 'Variant',
      type: 'select',
      value: row.variant_id === null ? '' : String(row.variant_id),
      options,
      wide: true,
    },
  ];
}

/**
 * The goods fields of a sale, the way it was sold: a size, how many and the
 * price of one, or the weight and the price per unit.
 */
async function saleGoodsFields(
  row: GoodsRow & { quantity: number; unit_price_cents: number },
  format: UnitFormat,
): Promise<FieldSpec[]> {
  const variant = variantField(row, await listProducts());
  // Kept as it was given: a percent is worked out again on the corrected line.
  const discount: FieldSpec = {
    name: 'discount',
    label: 'Discount (amount or %)',
    type: 'text',
    value: discountText(row.discount_percent, row.discount_cents),
  };
  if (row.size_id === null) {
    const [product, ...rest] = await weighedFields(row, format);
    return [product!, ...variant, ...rest, discount];
  }
  const [product, size] = await goodsFields(row, format);
  return [
    product!,
    ...variant,
    size!,
    {
      name: 'quantity',
      label: 'Quantity',
      type: 'integer',
      value: String(row.quantity),
      required: true,
    },
    {
      name: 'unitPrice',
      label: 'Unit price',
      type: 'money',
      value: money(row.unit_price_cents),
      required: true,
    },
    discount,
  ];
}

/** The columns goodsFields reads, from a sale aliased `s`. */
const GOODS_COLUMNS = `s.product_id::int, br.name AS brand_name,
                v.canonical_name AS variety_name, t.name AS type_name,
                s.size_id::int, s.size_label, s.size_amount::text, s.price_unit,
                s.price_per_unit_cents, t.unit_kind AS "unitKind",
                t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
                t.measure_unit, s.variant_id::int, s.variant_label,
                s.discount_percent::text, s.discount_cents::int`;
/** The columns goodsFields reads from a delivery check, which has no weighed lines. */
const PACK_GOODS_COLUMNS = `s.product_id::int, br.name AS brand_name,
                v.canonical_name AS variety_name, t.name AS type_name,
                s.size_id::int, s.size_label`;
const GOODS_JOINS = `JOIN brands br ON br.id = s.brand_id
         JOIN varieties v ON v.id = s.variety_id
         JOIN products p ON p.id = s.product_id
         JOIN product_types t ON t.id = p.product_type_id`;

interface GoodsRow {
  product_id: number;
  brand_name: string;
  variety_name: string;
  type_name: string;
  size_id: number | null;
  size_label: string;
  size_amount: string;
  price_unit: MeasureUnit | null;
  price_per_unit_cents: number | null;
  /** Null for a product sold as one thing, and for a delivery check. */
  variant_id: number | null;
  variant_label: string | null;
  /** The line's discount (migration 0027): a percent as given, and its cents. */
  discount_percent: string | null;
  discount_cents: number;
  unitKind: UnitKind;
  measureUnit: MeasureUnit | null;
  costUnit: MeasureUnit | null;
  measure_unit: MeasureUnit | null;
}

function closedBecause(
  row: { voided_at: Date | null; written_off_at?: Date | null },
  what = 'credit sale',
) {
  if (row.voided_at) return 'This entry has been voided, so it can no longer be changed.';
  if (row.written_off_at)
    return `This ${what} has been written off, so it can no longer be changed.`;
  return null;
}

/**
 * The entry, if it exists in this shop. An entry in another shop is not found,
 * exactly as one that does not exist.
 */
export async function loadCorrectable(
  shopId: number,
  kind: EntryKind,
  id: number,
  /** Whether the person correcting may see who a salary expense paid: the owner. */
  viewer: { readonly seesPay: boolean } = { seesPay: false },
): Promise<CorrectableEntry | null> {
  const entry = await loadEntry(shopId, kind, id, viewer);
  if (!entry || entry.closedBecause) return entry;

  // A closed period holds for everyone (migration 0003), so the page says so
  // before a correction is typed rather than after it is refused.
  const { rows } = await getPool().query(
    `SELECT 1 FROM closed_periods
      WHERE shop_id = $1 AND reopened_at IS NULL
        AND $2::date BETWEEN period_start AND period_end
      LIMIT 1`,
    [shopId, entry.businessDate],
  );
  return rows.length > 0 ? { ...entry, closedBecause: IN_CLOSED_PERIOD } : entry;
}

/** Said on an entry's correction page while its date is in a closed period. */
export const IN_CLOSED_PERIOD =
  'This entry is dated in a closed period, so it cannot be changed or voided. Reopen the period under Periods first.';

/**
 * A charge (migration 0017). On an invoice it is the invoice's, so it is
 * changed by voiding the invoice, never on its own. Sold on the day's page
 * (migration 0051) it is corrected here: what it comes to, as its label and
 * tax stay as rung up. Null for a line of goods.
 */
async function chargeEntry(
  shopId: number,
  kind: 'bulk-sale' | 'credit-sale',
  id: number,
  business: MoneyFormat,
): Promise<CorrectableEntry | null> {
  const { rows } = await getPool().query<{
    version: number;
    business_date: string;
    charge_label: string;
    total: number;
    number: string | null;
    invoice_id: number | null;
    quantity: number;
    unit_price_cents: number;
    discount_percent: string | null;
    discount_cents: number;
    voided_at: Date | null;
  }>(
    `SELECT s.version, s.business_date::text, s.charge_label,
            (s.quantity * s.unit_price_cents - s.discount_cents)::float8 AS total, i.number,
            s.invoice_id::int, s.quantity, s.unit_price_cents::float8 AS unit_price_cents,
            s.discount_percent::text, s.discount_cents::int, s.voided_at
       FROM ${kind === 'bulk-sale' ? 'bulk_sales' : 'deferred_sales'} s
       LEFT JOIN invoices i ON i.id = s.invoice_id
      WHERE s.id = $1 AND s.shop_id = $2 AND s.charge_label IS NOT NULL`,
    [id, shopId],
  );
  const row = rows[0];
  if (!row) return null;
  const title = `Charge · ${row.charge_label} · ${formatCents(row.total, business)}`;
  if (row.invoice_id !== null) {
    return {
      kind,
      id,
      version: row.version,
      businessDate: row.business_date,
      title,
      fields: [],
      voidEffect: '',
      closedBecause: `This is a charge on invoice ${row.number ?? ''}. Void the invoice to change it.`,
    };
  }
  return {
    kind,
    id,
    version: row.version,
    businessDate: row.business_date,
    title,
    charge: true,
    fields: [
      {
        name: 'quantity',
        label: 'Quantity',
        type: 'integer',
        value: String(row.quantity),
        required: true,
      },
      {
        name: 'unitPrice',
        label: 'Unit price',
        type: 'money',
        value: money(row.unit_price_cents),
        required: true,
      },
      {
        name: 'discount',
        label: 'Discount (amount or %)',
        type: 'text',
        value: discountText(row.discount_percent, row.discount_cents),
      },
    ],
    voidEffect: `Removes the ${formatCents(row.total, business)} charge from ${formatDay(row.business_date)}'s sales.`,
    closedBecause: closedBecause(row),
  };
}

async function loadEntry(
  shopId: number,
  kind: EntryKind,
  id: number,
  viewer: { readonly seesPay: boolean },
): Promise<CorrectableEntry | null> {
  const pool = getPool();
  const business = await getBusinessSettings();

  if (kind === 'bulk-sale' || kind === 'credit-sale') {
    const charge = await chargeEntry(shopId, kind, id, business);
    if (charge) return charge;
  }

  switch (kind) {
    case 'counter': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        amount_cents: number;
        notes: string | null;
        voided_at: Date | null;
      }>(
        `SELECT version, business_date::text, amount_cents, notes, voided_at
         FROM daily_revenue WHERE id = $1 AND shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const lines = await listRevenueLines(shopId, {
        from: row.business_date,
        to: row.business_date,
      });
      const amounts = await pool.query<{ line_id: number; amount_cents: number }>(
        `SELECT line_id::int, amount_cents FROM counter_revenue_lines
         WHERE daily_revenue_id = $1`,
        [id],
      );
      const amountOf = (lineId: number) =>
        amounts.rows.find((each) => each.line_id === lineId)?.amount_cents ?? 0;
      const lineFields: FieldSpec[] = lines.map((line) => ({
        name: lineField(line.id),
        label: line.name,
        type: 'money',
        value: money(amountOf(line.id)),
        required: true,
      }));
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Counter revenue · ${row.business_date} · ${formatCents(row.amount_cents, business)}`,
        fields: [
          ...(lineFields.length > 0
            ? lineFields
            : [
                {
                  name: 'amount',
                  label: 'Counter revenue',
                  type: 'money' as const,
                  value: money(row.amount_cents),
                  required: true,
                },
              ]),
          notesField(row.notes),
        ],
        ...(lineFields.length > 0 ? { totalOf: lineFields.map((field) => field.name) } : {}),
        voidEffect: `Removes ${formatCents(row.amount_cents, business)} of counter revenue from ${formatDay(row.business_date)}. The day can then be recorded again.`,
        closedBecause: closedBecause(row),
      };
    }

    case 'expense': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        amount_cents: number;
        category_id: number;
        category_name: string;
        notes: string | null;
        voided_at: Date | null;
        cash_loan_id: number | null;
        pays_staff: boolean;
        staff_id: number | null;
        staff_name: string | null;
        payee_id: number | null;
        payee_name: string | null;
      }>(
        `SELECT e.version, e.business_date::text, e.amount_cents, e.category_id::int,
                c.name AS category_name, e.notes, e.voided_at, e.cash_loan_id::int,
                c.pays_staff, e.staff_id::int, s.name AS staff_name,
                e.payee_id::int, p.name AS payee_name
         FROM expenses e JOIN expense_categories c ON c.id = e.category_id
         LEFT JOIN staff s ON s.id = e.staff_id
         LEFT JOIN payees p ON p.id = e.payee_id
         WHERE e.id = $1 AND e.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const categories = await listExpenseCategories();
      // Who an expense paid is shown only to the owner, who alone may correct
      // salary; for anyone else the field is not there at all.
      const paidTo: FieldSpec[] = viewer.seesPay
        ? [
            {
              name: 'staffId',
              label: 'Paid to (salary only)',
              type: 'select',
              value: row.staff_id === null ? '' : String(row.staff_id),
              options: [
                { value: '', label: 'Nobody' },
                ...(row.staff_id === null
                  ? (await listStaff(shopId)).map((m) => ({ value: String(m.id), label: m.name }))
                  : withCurrent(
                      await listStaff(shopId),
                      row.staff_id,
                      row.staff_name ?? 'Unknown',
                    )),
              ],
            },
          ]
        : [];
      // Who any other expense paid (migration 0033), which anyone correcting
      // it may see and set. Each payee says which categories it is paid
      // under, because the database refuses one that is not tagged for the
      // category chosen here.
      const payees = await listPayees();
      const categoryName = new Map(categories.map((c) => [c.id, c.name]));
      const payeeOptions = payees.map((payee) => ({
        id: payee.id,
        name: `${payee.name} (${payee.categoryIds
          .map((c) => categoryName.get(c))
          .filter(Boolean)
          .join(', ')})`,
      }));
      const payee: FieldSpec = {
        name: 'payeeId',
        label: 'Paid to (other expenses)',
        type: 'select',
        value: row.payee_id === null ? '' : String(row.payee_id),
        options: [
          { value: '', label: 'Choose who was paid' },
          ...(row.payee_id === null
            ? payeeOptions.map((p) => ({ value: String(p.id), label: p.name }))
            : withCurrent(payeeOptions, row.payee_id, row.payee_name ?? 'Unknown')),
        ],
      };
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Expense · ${row.category_name} · ${formatCents(row.amount_cents, business)}`,
        fields: [
          {
            name: 'amount',
            label: 'Amount',
            type: 'money',
            value: money(row.amount_cents),
            required: true,
          },
          {
            name: 'categoryId',
            label: 'Category',
            type: 'select',
            value: String(row.category_id),
            options: withCurrent(categories, row.category_id, row.category_name),
            required: true,
          },
          ...paidTo,
          payee,
          notesField(row.notes),
        ],
        voidEffect: `Removes the ${formatCents(row.amount_cents, business)} ${row.category_name} expense from ${formatDay(row.business_date)}.`,
        // The loss a written-off loan left: it is the loan's, and changes only
        // with it (migration 0031).
        closedBecause:
          row.cash_loan_id !== null && !row.voided_at
            ? 'This is the bad debt of a written-off cash loan, so it cannot be changed on its own.'
            : row.pays_staff && !viewer.seesPay && !row.voided_at
              ? PAY_IS_THE_OWNERS
              : closedBecause(row),
      };
    }

    case 'bulk-sale': {
      const { rows } = await pool.query<
        GoodsRow & {
          version: number;
          business_date: string;
          quantity: number;
          unit_price_cents: number;
          voided_at: Date | null;
        }
      >(
        `SELECT s.version, s.business_date::text, ${GOODS_COLUMNS},
                s.quantity, s.unit_price_cents, s.voided_at
         FROM bulk_sales s
         ${GOODS_JOINS}
         WHERE s.id = $1 AND s.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const total = row.quantity * row.unit_price_cents - row.discount_cents;
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Product sale · ${row.brand_name} ${row.variety_name} · ${formatCents(total, business)}`,
        fields: [...(await saleGoodsFields(row, business))],
        voidEffect: `Removes the ${formatCents(total, business)} sale from ${formatDay(row.business_date)}'s product sales, and puts its stock back.`,
        closedBecause: closedBecause(row),
      };
    }

    case 'credit-sale': {
      const { rows } = await pool.query<
        GoodsRow & {
          version: number;
          business_date: string;
          buyer_id: number;
          buyer_name: string;
          quantity: number;
          unit_price_cents: number;
          due_date: string | null;
          notes: string | null;
          voided_at: Date | null;
          written_off_at: Date | null;
        }
      >(
        `SELECT s.version, s.business_date::text, s.buyer_id::int, b.name AS buyer_name,
                ${GOODS_COLUMNS}, s.quantity, s.unit_price_cents, s.due_date::text, s.notes,
                s.voided_at, s.written_off_at
         FROM deferred_sales s
         JOIN buyers b ON b.id = s.buyer_id
         ${GOODS_JOINS}
         WHERE s.id = $1 AND s.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const buyers = await listBuyers(shopId);
      const total = row.quantity * row.unit_price_cents - row.discount_cents;
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Credit sale · ${row.buyer_name} · ${formatCents(total, business)}`,
        fields: [
          {
            name: 'buyerId',
            label: 'Buyer',
            type: 'select',
            value: String(row.buyer_id),
            options: withCurrent(buyers, row.buyer_id, row.buyer_name),
            required: true,
          },
          ...(await saleGoodsFields(row, business)),
          { name: 'dueDate', label: 'Payment due', type: 'date', value: row.due_date ?? '' },
          notesField(row.notes),
        ],
        voidEffect: `Removes ${row.buyer_name}'s ${formatCents(total, business)} debt from the credit ledger. A sale with payments against it cannot be voided.`,
        closedBecause: closedBecause(row),
      };
    }

    case 'stock': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        kind: 'receipt' | 'adjustment' | 'transfer';
        amount: string;
        to_shop: string | null;
        unit_kind: UnitKind;
        measure_unit: MeasureUnit | null;
        cost_unit: MeasureUnit | null;
        notes: string | null;
        product: string;
        voided_at: Date | null;
      }>(
        `SELECT m.version, m.business_date::text, m.kind, m.amount::text, t.unit_kind,
                t.measure_unit, t.cost_unit, m.notes,
                concat_ws(' · ', b.name, v.canonical_name) || ' (' || t.name || ')'
                  || coalesce(' · ' || pv.label, '') AS product, m.voided_at,
                ts.name AS to_shop
         FROM stock_movements m
         LEFT JOIN shops ts ON ts.id = m.to_shop_id
         JOIN products p ON p.id = m.product_id
         JOIN product_types t ON t.id = p.product_type_id
         JOIN brands b ON b.id = p.brand_id
         JOIN varieties v ON v.id = p.variety_id
         LEFT JOIN product_variants pv ON pv.id = m.variant_id
         WHERE m.id = $1 AND m.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const amount = Number(row.amount);
      const measure = {
        unitKind: row.unit_kind,
        measureUnit: row.measure_unit,
        costUnit: row.cost_unit,
      };
      const shown = amountText(amount, measure, business);
      const unit = amountUnitWord(measure);
      const what =
        row.kind === 'receipt'
          ? 'Stock received'
          : row.kind === 'transfer'
            ? `Stock moved to ${row.to_shop}`
            : 'Stock adjusted';
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `${what} · ${row.product} · ${row.kind === 'adjustment' && amount > 0 ? '+' : ''}${shown}`,
        fields: [
          {
            name: 'amount',
            label:
              row.kind === 'receipt'
                ? `${unit} received`
                : row.kind === 'transfer'
                  ? `${unit} moved`
                  : `${unit} (minus for less)`,
            type: 'text',
            // In the type's unit, as it was typed: saved unchanged, the same grams.
            value: fromBaseAmount(row.amount, measure, business.gramsPerOunce),
            required: true,
          },
          notesField(row.notes),
        ],
        voidEffect:
          row.kind === 'receipt'
            ? `Takes the ${shown} received back out of ${row.product}'s stock. Refused if that much has already been sold.`
            : row.kind === 'transfer'
              ? `Brings the ${shown} of ${row.product} back from ${row.to_shop}. Refused if ${row.to_shop} has already sold it.`
              : `Undoes this ${shown} adjustment to ${row.product}'s stock.`,
        closedBecause: closedBecause(row),
      };
    }

    case 'credit-payment': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        amount_cents: number;
        notes: string | null;
        buyer_name: string;
        voided_at: Date | null;
        sale_written_off_at: Date | null;
      }>(
        `SELECT p.version, p.business_date::text, p.amount_cents, p.notes,
                b.name AS buyer_name, p.voided_at, d.written_off_at AS sale_written_off_at
         FROM deferred_payments p
         JOIN deferred_sales d ON d.id = p.deferred_sale_id
         JOIN buyers b ON b.id = d.buyer_id
         WHERE p.id = $1 AND p.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Credit payment · ${row.buyer_name} · ${formatCents(row.amount_cents, business)}`,
        fields: [
          {
            name: 'amount',
            label: 'Amount',
            type: 'money',
            value: money(row.amount_cents),
            required: true,
          },
          notesField(row.notes),
        ],
        voidEffect: `Removes the ${formatCents(row.amount_cents, business)} payment from ${formatDay(row.business_date)}'s revenue, and puts it back on ${row.buyer_name}'s balance.`,
        // The amount a write-off gave up is what its payments left unpaid, so
        // once the sale is written off they are fixed, as a written-off
        // loan's repayments are (SC037, migration 0002).
        closedBecause:
          row.sale_written_off_at && !row.voided_at
            ? 'The credit sale this pays has been written off, so its payments can no longer be changed.'
            : closedBecause(row),
      };
    }

    case 'cash-loan': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        buyer_id: number;
        buyer_name: string;
        principal_cents: number;
        interest_cents: number;
        due_date: string | null;
        notes: string | null;
        voided_at: Date | null;
        written_off_at: Date | null;
      }>(
        `SELECT l.version, l.business_date::text, l.buyer_id::int, b.name AS buyer_name,
                l.principal_cents::bigint, l.interest_cents::bigint, l.due_date::text, l.notes,
                l.voided_at, l.written_off_at
         FROM cash_loans l JOIN buyers b ON b.id = l.buyer_id
         WHERE l.id = $1 AND l.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      const buyers = await listBuyers(shopId);
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Cash loan · ${row.buyer_name} · ${formatCents(row.principal_cents, business)}`,
        fields: [
          {
            name: 'buyerId',
            label: 'Borrower',
            type: 'select',
            value: String(row.buyer_id),
            options: withCurrent(buyers, row.buyer_id, row.buyer_name),
            required: true,
          },
          {
            name: 'principal',
            label: 'Amount lent',
            type: 'money',
            value: money(row.principal_cents),
            required: true,
          },
          { name: 'interest', label: 'Interest', type: 'money', value: money(row.interest_cents) },
          { name: 'dueDate', label: 'Repayment due', type: 'date', value: row.due_date ?? '' },
          notesField(row.notes),
        ],
        voidEffect: `Removes the ${formatCents(row.principal_cents, business)} loan to ${row.buyer_name}. A loan with repayments against it cannot be voided.`,
        closedBecause: closedBecause(row, 'loan'),
      };
    }

    case 'loan-repayment': {
      const { rows } = await pool.query<{
        version: number;
        business_date: string;
        amount_cents: number;
        notes: string | null;
        buyer_name: string;
        voided_at: Date | null;
        loan_written_off_at: Date | null;
      }>(
        `SELECT r.version, r.business_date::text, r.amount_cents::bigint, r.notes,
                b.name AS buyer_name, r.voided_at, l.written_off_at AS loan_written_off_at
         FROM loan_repayments r
         JOIN cash_loans l ON l.id = r.cash_loan_id
         JOIN buyers b ON b.id = l.buyer_id
         WHERE r.id = $1 AND r.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Loan repayment · ${row.buyer_name} · ${formatCents(row.amount_cents, business)}`,
        fields: [
          {
            name: 'amount',
            label: 'Amount',
            type: 'money',
            value: money(row.amount_cents),
            required: true,
          },
          notesField(row.notes),
        ],
        voidEffect: `Removes the ${formatCents(row.amount_cents, business)} repayment from ${formatDay(row.business_date)}, and puts it back on what ${row.buyer_name} owes.`,
        // The loan's loss was booked from what had been repaid when it was
        // written off, so its repayments are fixed from then.
        closedBecause:
          row.loan_written_off_at && !row.voided_at
            ? 'The loan this repays has been written off, so its repayments can no longer be changed.'
            : closedBecause(row),
      };
    }

    case 'pack': {
      const { rows } = await pool.query<
        GoodsRow & {
          version: number;
          business_date: string;
          expected_quantity: number;
          actual_quantity: number;
          notes: string | null;
          voided_at: Date | null;
        }
      >(
        `SELECT s.version, s.business_date::text, ${PACK_GOODS_COLUMNS},
                s.expected_quantity, s.actual_quantity, s.notes, s.voided_at
         FROM pack_receipts s
         ${GOODS_JOINS}
         WHERE s.id = $1 AND s.shop_id = $2`,
        [id, shopId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        kind,
        id,
        version: row.version,
        businessDate: row.business_date,
        title: `Delivery check · ${row.brand_name} ${row.variety_name} · ${row.business_date}`,
        fields: [
          ...(await goodsFields(row, business)),
          {
            name: 'expectedQuantity',
            label: 'Expected',
            type: 'integer',
            value: String(row.expected_quantity),
            required: true,
          },
          {
            name: 'actualQuantity',
            label: 'Received',
            type: 'integer',
            value: String(row.actual_quantity),
            required: true,
          },
          notesField(row.notes),
        ],
        voidEffect: `Removes this receipt of ${row.actual_quantity} from the delivery checks for ${formatDay(row.business_date)}.`,
        closedBecause: closedBecause(row),
      };
    }
  }
}
