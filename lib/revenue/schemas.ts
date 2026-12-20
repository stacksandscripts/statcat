import { z } from 'zod';
import { discountProblem, parseDiscount, type Discount } from '@/lib/discount';
import { MAX_MONEY_CENTS, parseMoneyToCents } from '@/lib/money';
import { ADJUSTMENT_REASONS, BY_WEIGHT, unitsOf } from '@/lib/products';
import { MAX_CHARGE_LABEL } from './invoice-text';
import { LIST_NAME_MAX, NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';

/**
 * A record's id from a form: a select or a hidden field. Anything that is not
 * one says to reload, rather than zod's "expected int to be <=9007199254740991".
 */
export function recordId(
  message = 'This page is out of date, so nothing was saved. Reload it and try again.',
) {
  return z.coerce
    .number({ error: message })
    .int(message)
    .positive(message)
    .max(Number.MAX_SAFE_INTEGER, message);
}

/**
 * A whole number as a person types it: digits only. A loose number parse read
 * "0x10" as 16 and "1e3" as 1,000, a guess where a refusal was owed.
 */
export function wholeNumber(message: string) {
  return z.union([z.string(), z.number()], { error: message }).transform((value, ctx) => {
    const text = String(value).trim();
    if (typeof value === 'number' ? !Number.isSafeInteger(value) : !/^\d{1,15}$/.test(text)) {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
    return Number(text);
  });
}

/** Control characters other than line breaks and tabs. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Typed text, refused if it holds a control character: an invisible NUL from
 * a paste or a CSV file reached the database, which refuses it, as an error
 * page.
 */
export const NO_CONTROL_MESSAGE =
  'That text has an invisible control character in it. Type it again rather than pasting it.';
export function hasControlCharacter(text: string): boolean {
  return CONTROL.test(text);
}

/**
 * Input validation for the daily workflow.
 *
 * These mirror the database constraints rather than replacing them. The
 * database is what actually guarantees the rules; validating here exists to
 * give a person a useful message instead of a constraint violation.
 */

/** A calendar date, rejected if it is not a real day. */
export const businessDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in YYYY-MM-DD form.')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y!, m! - 1, d!));
    // Round-tripping catches 2026-02-30 and similar, which Date would roll over.
    return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
  }, 'That date does not exist.');

/** Money typed by a person: accepts `1,234.56`, `$12`, and rejects `12.345` and `12,50`. */
export const moneyCents = z.string().transform((value, ctx) => {
  const parsed = parseMoneyToCents(value);
  if (!parsed.ok) {
    const message =
      parsed.reason === 'too_many_decimal_places'
        ? 'Enter an amount with at most two decimal places.'
        : parsed.reason === 'misplaced_separator'
          ? 'Use a point before the cents, like 12.50. A comma can only separate thousands, like 1,250.00.'
          : parsed.reason === 'empty'
            ? 'Enter an amount.'
            : parsed.reason === 'out_of_range'
              ? 'That amount is too large. The most that can be entered is 1,000,000,000.00.'
              : 'Enter a valid amount.';
    ctx.addIssue({ code: 'custom', message });
    return z.NEVER;
  }
  return parsed.cents;
});

const notes = z
  .string()
  .trim()
  .max(NOTES_MAX, `Notes must be ${NOTES_MAX.toLocaleString('en-US')} characters or fewer.`)
  .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE)
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

/**
 * The largest quantity the database can store: the columns are `integer`.
 *
 * Above it, a quantity passed validation and failed at the column with a
 * numeric-range error, which reached the person as an error page. This is the
 * storage limit, not a judgement about plausible sales.
 */
const MAX_QUANTITY = 2_147_483_647;

/** Present on every mutation so a retry resolves to the original row. */
const idempotencyKey = z.uuid('Missing or malformed submission key.');

export const counterRevenueInput = z.object({
  businessDate,
  amountCents: moneyCents.refine((cents) => cents >= 0, 'Revenue cannot be negative.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});

/** Cash in a till: blank is nothing, and it is never negative. */
const tillCash = (blank: 'zero' | 'required') =>
  z.preprocess(
    (value) => (blank === 'zero' && (value === '' || value === undefined) ? '0' : value),
    moneyCents.refine((cents) => cents >= 0, 'An amount of cash cannot be negative.'),
  );

/**
 * A day's till check (migration 0047): the cash the till started with, the
 * cash taken, the cash paid out of it and the cash counted at the end.
 */
export const tillCheckInput = z.object({
  businessDate,
  floatCents: tillCash('zero'),
  cashInCents: tillCash('required'),
  cashOutCents: tillCash('zero'),
  countedCents: tillCash('required'),
  notes: notes.optional().default(null),
  idempotencyKey,
});
export type TillCheckInput = z.infer<typeof tillCheckInput>;

/**
 * Who a salary expense paid: a staff id, or null for any other expense. Blank
 * is null, because a select left on its empty option submits "". Whether one
 * is required depends on the category, which the database knows (migration
 * 0032).
 */
const staffId = z.preprocess(
  (value) => (value === undefined || value === null || value === '' ? null : value),
  recordId('Choose who was paid.').nullable(),
);

/**
 * Who any other expense paid: a payee id, or null for salary. Read the same
 * way as staffId; the database decides when one is required and that it is
 * tagged for the category (migration 0033).
 */
const payeeId = z.preprocess(
  (value) => (value === undefined || value === null || value === '' ? null : value),
  recordId('Choose who was paid.').nullable(),
);

export const expenseInput = z.object({
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'An expense must be greater than zero.'),
  categoryId: recordId('Choose a category.'),
  staffId,
  payeeId,
  notes: notes.optional().default(null),
  idempotencyKey,
});

/** A day that may be left empty, which is null. */
const optionalDay = z.preprocess(
  (value) => (value === undefined || value === null || value === '' ? null : value),
  businessDate.nullable(),
);

/**
 * Pay recorded from the Pay page: an expense that names a staff member, with
 * what kind of pay it was and, optionally, the days it was for (migration
 * 0024). The database holds the same rules.
 */
export const payInput = expenseInput
  .omit({ payeeId: true, staffId: true })
  .extend({
    staffId: recordId('Choose who was paid.'),
    payKind: z.enum(['regular', 'bonus', 'advance'], {
      error: 'Choose what kind of pay this is.',
    }),
    payPeriodStart: optionalDay,
    payPeriodEnd: optionalDay,
    /** Days or hours worked, for someone paid by a rate (migration 0026); empty is none. */
    payUnits: z.preprocess(
      (value) => (value === undefined || value === null || value === '' ? null : value),
      z
        .string()
        .trim()
        .regex(/^\d{1,4}(\.\d{1,2})?$/, 'Enter a number such as 5 or 7.5.')
        .transform(Number)
        .refine((units) => units > 0, 'Enter a number above zero.')
        .nullable(),
    ),
    /** Taken off this pay for advances (migration 0025); empty is none. */
    advanceSettledCents: z.preprocess(
      (value) => (value === undefined || value === null || value === '' ? null : value),
      moneyCents
        .refine((cents) => cents > 0, 'Enter an amount above zero, or leave it empty.')
        .nullable(),
    ),
  })
  .superRefine((value, ctx) => {
    if (value.payKind === 'advance' && value.advanceSettledCents !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['advanceSettledCents'],
        message: 'An advance cannot take off another advance.',
      });
    }
    if (value.payKind === 'advance' && value.payPeriodStart !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['payPeriodStart'],
        message: 'An advance is for no period. Leave the days empty.',
      });
    }
    if ((value.payPeriodStart === null) !== (value.payPeriodEnd === null)) {
      ctx.addIssue({
        code: 'custom',
        path: [value.payPeriodStart === null ? 'payPeriodStart' : 'payPeriodEnd'],
        message: 'Give both days of the period, or neither.',
      });
    } else if (
      value.payPeriodStart !== null &&
      value.payPeriodEnd !== null &&
      value.payPeriodEnd < value.payPeriodStart
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['payPeriodEnd'],
        message: 'The period cannot end before it starts.',
      });
    }
  });

/**
 * The product a sale is of. A bulk or credit sale names one from the catalog,
 * rather than typing a brand and name, so the stock it draws on and the cost
 * it is measured against are both known.
 */
const productId = recordId('Choose a product.');

/**
 * The size a sale is in, one of its product type's. Which
 * sizes belong to which product the database checks (SC020); this only
 * insists that one is chosen.
 */
const sizeId = recordId('Choose a size.');

const saleQuantity = wholeNumber('Quantity must be a whole number above zero.')
  .refine((n) => n > 0, 'Quantity must be a whole number above zero.')
  .refine((n) => n <= MAX_QUANTITY, 'That quantity is too large.');

/**
 * What a sale is of, past its product: a number of one of its sizes at a
 * price each, or goods sold by their actual weight at a price per unit
 * (BY_WEIGHT in the size select). Only the fields of the way chosen are
 * read; the database prices a line sold by weight itself (migration 0006).
 */
export type SaleGoods =
  | {
      readonly sizeId: number;
      readonly quantity: number;
      readonly unitPriceCents: number;
      /** Which variant (migration 0009), for a product that has them. */
      readonly variantId?: number | null | undefined;
      readonly weight?: null;
      readonly pricePerUnitCents?: null;
      /** Taken off the line (migration 0027), or null for none. */
      readonly discount?: Discount | null;
    }
  | {
      readonly sizeId: null;
      readonly quantity: 1;
      readonly unitPriceCents: null;
      readonly variantId?: number | null | undefined;
      /** As typed, in the product type's unit; the mutation turns it into grams. */
      readonly weight: string;
      readonly pricePerUnitCents: number;
      /** Taken off the line once it is priced by weight, or null for none. */
      readonly discount?: Discount | null;
    };

/** Blank is "not given": an input left empty submits "", not nothing. */
const typedOrBlank = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value) =>
    value === null || value === undefined || String(value).trim() === '' ? null : String(value),
  );

/** A size's id, or null for BY_WEIGHT: goods sold by their actual weight. */
const saleSize = z.unknown().transform((value, ctx) => {
  if (value === BY_WEIGHT) return null;
  const parsed = sizeId.safeParse(value);
  if (parsed.success) return parsed.data;
  ctx.addIssue({ code: 'custom', message: 'Choose a size.' });
  return z.NEVER;
});

/**
 * Which variant of the product (migration 0009), or null for a product sold
 * as one thing. Whether one is needed is the product's to say; the database
 * refuses a line without one of a product that has them (SC043).
 */
const variantId = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      ctx.addIssue({ code: 'custom', message: 'Choose which one.' });
      return z.NEVER;
    }
    return id;
  })
  // Optional both ways: a caller with no variants to name leaves it out.
  .optional();

const saleGoodsFields = {
  variantId,
  sizeId: saleSize,
  quantity: typedOrBlank,
  unitPriceCents: typedOrBlank,
  weight: typedOrBlank,
  pricePerUnitCents: typedOrBlank,
  /** Blank for none, an amount, or a percent such as "10%" (migration 0027). */
  discount: typedOrBlank,
};

const saleWeight = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,3})?$/, 'Enter the amount sold as a number, with at most three decimals.')
  .refine((value) => Number(value) > 0, 'Enter an amount above zero.');

/**
 * The goods of a sale, checked the way they were sold. `positive` is for a
 * credit sale, whose price must be above zero: a debt of nothing never closes.
 */
/** Where a check reports what is wrong: a zod context, or one that prefixes a path. */
interface IssueSink {
  addIssue(issue: { code: 'custom'; message: string; path: PropertyKey[] }): void;
}

function soldGoods(
  value: {
    sizeId: number | null;
    quantity: string | null;
    unitPriceCents: string | null;
    weight: string | null;
    pricePerUnitCents: string | null;
    discount?: string | null;
  },
  ctx: IssueSink,
  positive: boolean,
): SaleGoods {
  const parsedDiscount = parseDiscount(value.discount);
  if (!parsedDiscount.ok) {
    ctx.addIssue({ code: 'custom', message: parsedDiscount.message, path: ['discount'] });
  }
  const discount = parsedDiscount.ok ? parsedDiscount.discount : null;
  const price = moneyCents.refine(
    (cents) => (positive ? cents > 0 : cents >= 0),
    positive ? 'Enter a price above zero.' : 'Price cannot be negative.',
  );
  const check = <T>(schema: z.ZodType<T>, raw: string | null, path: string, missing: string) => {
    if (raw === null) {
      ctx.addIssue({ code: 'custom', message: missing, path: [path] });
      return undefined;
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: 'custom', message: issue.message, path: [path] });
    }
    return undefined;
  };

  if (value.sizeId === null) {
    const weight = check(saleWeight, value.weight, 'weight', 'Enter how much was sold.');
    const perUnit = check(
      price,
      value.pricePerUnitCents,
      'pricePerUnitCents',
      'Enter the price per unit.',
    );
    if (weight === undefined || perUnit === undefined || !parsedDiscount.ok) return z.NEVER;
    // What a weighed line comes to is known once its weight is in grams, so
    // its discount is checked against it when the line is written.
    return {
      sizeId: null,
      quantity: 1,
      unitPriceCents: null,
      weight,
      pricePerUnitCents: perUnit,
      discount,
    };
  }
  const quantity = check(
    saleQuantity,
    value.quantity,
    'quantity',
    'Quantity must be a whole number above zero.',
  );
  const unitPrice = check(price, value.unitPriceCents, 'unitPriceCents', 'Enter the price.');
  if (quantity === undefined || unitPrice === undefined || !parsedDiscount.ok) return z.NEVER;
  if (quantity * unitPrice > MAX_MONEY_CENTS) {
    ctx.addIssue({
      code: 'custom',
      message: 'That quantity at that price comes to more than can be recorded on one line.',
      path: ['quantity'],
    });
    return z.NEVER;
  }
  const tooMuch = discountProblem(quantity * unitPrice, discount, positive);
  if (tooMuch !== null) {
    ctx.addIssue({ code: 'custom', message: tooMuch, path: ['discount'] });
    return z.NEVER;
  }
  return {
    sizeId: value.sizeId,
    quantity,
    unitPriceCents: unitPrice,
    weight: null,
    pricePerUnitCents: null,
    discount,
  };
}

export const bulkSaleInput = z
  .object({ businessDate, productId, ...saleGoodsFields, idempotencyKey })
  .transform(
    ({ sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount, ...rest }, ctx) => ({
      ...rest,
      ...soldGoods(
        { sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount },
        ctx,
        false,
      ),
    }),
  );

/**
 * What a charge sold on the day's page comes to (migration 0051): a
 * quantity and a price as on any charge, and a discount as on goods.
 */
function chargePrice(
  value: { quantity: string | null; unitPriceCents: string | null; discount: string | null },
  ctx: IssueSink,
): { quantity: number; unitPriceCents: number; discount: Discount | null } {
  const parsedDiscount = parseDiscount(value.discount);
  if (!parsedDiscount.ok) {
    ctx.addIssue({ code: 'custom', message: parsedDiscount.message, path: ['discount'] });
  }
  const quantity = saleQuantity.safeParse(value.quantity ?? '');
  if (!quantity.success) {
    ctx.addIssue({
      code: 'custom',
      message: 'Quantity must be a whole number above zero.',
      path: ['quantity'],
    });
  }
  const price = moneyCents
    .refine((cents) => cents >= 0, 'Price cannot be negative.')
    .safeParse(value.unitPriceCents ?? '');
  if (!price.success) {
    ctx.addIssue({
      code: 'custom',
      message:
        value.unitPriceCents === null
          ? 'Enter the price.'
          : (price.error.issues[0]?.message ?? 'Enter the price.'),
      path: ['unitPriceCents'],
    });
  }
  if (!quantity.success || !price.success || !parsedDiscount.ok) return z.NEVER;
  if (quantity.data * price.data > MAX_MONEY_CENTS) {
    ctx.addIssue({
      code: 'custom',
      message: 'That quantity at that price comes to more than can be recorded on one line.',
      path: ['quantity'],
    });
    return z.NEVER;
  }
  const tooMuch = discountProblem(quantity.data * price.data, parsedDiscount.discount, false);
  if (tooMuch !== null) {
    ctx.addIssue({ code: 'custom', message: tooMuch, path: ['discount'] });
    return z.NEVER;
  }
  return { quantity: quantity.data, unitPriceCents: price.data, discount: parsedDiscount.discount };
}

const chargePriceFields = {
  quantity: typedOrBlank,
  unitPriceCents: typedOrBlank,
  discount: typedOrBlank,
};

/**
 * A charge sold on the day's page, off an invoice (migration 0051): a
 * service, or an item the shop does not keep in stock. Its label, what it
 * comes to, and the sales tax it is rung up with, or none. It takes no
 * stock.
 */
export const chargeSaleInput = z
  .object({
    businessDate,
    charge: typedOrBlank,
    ...chargePriceFields,
    taxRateId: optionalId('Choose the sales tax, or none.'),
    idempotencyKey,
  })
  .transform(({ charge, quantity, unitPriceCents, discount, ...rest }, ctx) => {
    const label = (charge ?? '').trim();
    if (label === '') {
      ctx.addIssue({ code: 'custom', message: 'Say what was sold.', path: ['charge'] });
    } else if (hasControlCharacter(label)) {
      ctx.addIssue({ code: 'custom', message: NO_CONTROL_MESSAGE, path: ['charge'] });
    } else if (label.length > MAX_CHARGE_LABEL) {
      ctx.addIssue({
        code: 'custom',
        message: `Keep it to ${MAX_CHARGE_LABEL} characters or fewer.`,
        path: ['charge'],
      });
    }
    const priced = chargePrice({ quantity, unitPriceCents, discount }, ctx);
    return { ...rest, label, ...priced };
  });

/** Blank is "not given": an empty input submits "", not nothing. */
const optionalMoney = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === null || value === undefined || value.trim() === '') return null;
    const parsed = parseMoneyToCents(value);
    if (!parsed.ok || parsed.cents < 0) {
      ctx.addIssue({ code: 'custom', message: 'Enter the cost as an amount, or leave it blank.' });
      return z.NEVER;
    }
    return parsed.cents;
  });

const nameField = (what: string) =>
  z
    .string({ error: `Enter a ${what}.` })
    .trim()
    .min(1, `Enter a ${what}.`)
    .max(
      LIST_NAME_MAX,
      `${what[0]!.toUpperCase()}${what.slice(1)} names must be ${LIST_NAME_MAX} characters or fewer.`,
    )
    .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE);

const typeId = recordId('Choose a product type.');

/**
 * A product for the catalog: a type, a brand and a name, and optionally its
 * cost, per pound or per unit as its type is measured.
 */
export const productInput = z.object({
  typeId,
  brandName: nameField('brand'),
  varietyName: nameField('name'),
  costCents: optionalMoney,
});

/**
 * A product's selling prices (migration 0027), as its form sends them: for
 * each size, and per unit of weight (sizeId null), the price or blank to
 * clear it, and the version it was opened at (null for one never saved).
 */
export const productPricesInput = z.object({
  productId: recordId(),
  prices: z
    .array(
      z.object({
        sizeId: z.number().int().positive().nullable(),
        priceCents: z.union([z.string(), z.null()]).transform((value, ctx) => {
          if (value === null || value.trim() === '') return null;
          const parsed = moneyCents.safeParse(value);
          if (!parsed.success || parsed.data < 0) {
            ctx.addIssue({
              code: 'custom',
              message: 'Enter each price as an amount, or leave it blank.',
            });
            return z.NEVER;
          }
          return parsed.data;
        }),
        version: z.number().int().positive().nullable(),
      }),
    )
    .min(1)
    .max(200),
});

export const productCostInput = z.object({
  id: recordId(),
  version: recordId(),
  costCents: moneyCents.refine((cents) => cents >= 0, 'Cost cannot be negative.'),
});

/** A unit a weight or volume type is shown and costed in. */
const measureUnit = z.enum(['g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz'], {
  error: 'Choose a unit.',
});

/**
 * A product type: its name, whether it is sold by weight, by volume or by
 * count, and for a weight or volume type the unit amounts are shown in and
 * the one cost is per, both of its own kind. Left out, the database makes
 * them grams and pounds for weight, millilitres and litres for volume.
 */
export const productTypeInput = z
  .object({
    name: nameField('product type'),
    unitKind: z.enum(['weight', 'volume', 'count'], {
      error: 'Choose how this type is measured.',
    }),
    measureUnit: measureUnit.optional(),
    costUnit: measureUnit.optional(),
  })
  .superRefine((value, context) => {
    const allowed = unitsOf(value.unitKind).map((unit) => unit.value);
    for (const field of ['measureUnit', 'costUnit'] as const) {
      const unit = value[field];
      if (unit !== undefined && value.unitKind !== 'count' && !allowed.includes(unit)) {
        context.addIssue({
          code: 'custom',
          path: [field],
          message: `Choose a unit of ${value.unitKind}.`,
        });
      }
    }
  });

/**
 * An amount of stock as typed, in the product type's unit: grams, kilograms,
 * ounces or pounds for a weight type, units for a count type. At most three
 * decimals here; the unit may take fewer (two for pounds, one for ounces),
 * which is checked when it becomes grams (lib/products.ts toBaseAmount).
 * Bounded so a kilogram figure still fits numeric(14, 3) as grams. Whether a
 * counted product's amount is whole, the database checks (SC022).
 */
const amount = z
  .string({ error: 'Enter the amount.' })
  .trim()
  .regex(/^-?\d{1,8}(\.\d{1,3})?$/, 'Enter the amount as a number, with at most three decimals.')
  .refine((value) => Number(value) !== 0, 'Enter an amount other than zero.');

/** A size a weight type is sold in: a label and the grams in one. */
export const productSizeInput = z.object({
  typeId,
  label: z
    .string({ error: 'Enter a label.' })
    .trim()
    .min(1, 'Enter a label.')
    .max(50, 'Labels must be 50 characters or fewer.'),
  amount: amount.refine((value) => Number(value) > 0, 'Enter how much is in one.'),
});

/** A size or colour of a product (migration 0009): "M / Red", "Large". */
const variantLabel = z
  .string({ error: 'Enter a label.' })
  .trim()
  .min(1, 'Enter a label.')
  .max(60, 'Labels must be 60 characters or fewer.');

export const productVariantInput = z.object({
  productId,
  label: variantLabel,
});

export const renameVariantInput = z.object({
  id: recordId(),
  version: recordId(),
  label: variantLabel,
});

/** Stock coming in. The cost, when given, becomes the product's cost. */
export const stockReceiptInput = z.object({
  businessDate,
  productId,
  variantId,
  amount: amount.refine((value) => Number(value) > 0, 'Enter the amount received.'),
  costCents: optionalMoney,
  notes: notes.optional().default(null),
  idempotencyKey,
});

/**
 * Stock moved from this shop to another (migration 0010). The shop it leaves
 * is the form's own; the database refuses one to the same shop.
 */
export const stockTransferInput = z.object({
  businessDate,
  productId,
  variantId,
  toShopId: recordId('Choose the shop it goes to.'),
  amount: amount.refine((value) => Number(value) > 0, 'Enter the amount moved.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});

/** A recount: plus or minus, always with a reason (migration 0030) and a note. */
export const stockAdjustmentInput = z.object({
  businessDate,
  productId,
  variantId,
  amount,
  reason: z.enum(ADJUSTMENT_REASONS, { message: 'Choose why the count changed.' }),
  notes: z
    .string({ error: 'Say why the count changed.' })
    .trim()
    .min(3, 'Say why the count changed.')
    .max(2000, 'Notes must be 2000 characters or fewer.'),
  idempotencyKey,
});

/** The quantities on a pack receipt. Zero received is real: nothing arrived. */
const packQuantities = {
  expectedQuantity: wholeNumber('Expected quantity must be a whole number above zero.')
    .refine((n) => n > 0, 'Expected quantity must be a whole number above zero.')
    .refine((n) => n <= MAX_QUANTITY, 'That quantity is too large.'),
  actualQuantity: wholeNumber('Actual quantity must be a whole number, zero or more.').refine(
    (n) => n <= MAX_QUANTITY,
    'That quantity is too large.',
  ),
};

/**
 * Packs received: the product, the pack size, one of its
 * type's, and how many were expected and arrived.
 */
export const packReceiptInput = z.object({
  businessDate,
  productId,
  sizeId,
  ...packQuantities,
  notes: notes.optional().default(null),
  idempotencyKey,
});

/**
 * An optional date from a form.
 *
 * An untouched date input submits an empty string rather than nothing, which a
 * plain optional date would reject. Empty means "no date agreed", which is a
 * real answer and not a mistake.
 */
const optionalDate = z
  .union([businessDate, z.literal(''), z.null(), z.undefined()])
  .transform((value) => (value === '' || value === undefined ? null : value));

/** Goods handed over to be paid for later. */
export const deferredSaleInput = z
  .object({
    businessDate,
    buyerId: recordId('Choose who is taking it.'),
    productId,
    // Above zero rather than merely non-negative: a debt of nothing is not a
    // debt, and it could never be closed by a payment.
    ...saleGoodsFields,
    dueDate: optionalDate,
    notes: notes.optional().default(null),
    idempotencyKey,
  })
  .transform(
    ({ sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount, ...rest }, ctx) => ({
      ...rest,
      ...soldGoods(
        { sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount },
        ctx,
        true,
      ),
    }),
  )
  .refine((value) => value.dueDate === null || value.dueDate >= value.businessDate, {
    message: 'Payment cannot be due before the goods went out.',
    path: ['dueDate'],
  });

/**
 * Money received against a deferred sale.
 *
 * The date is when the money arrived, which is the date it counts as revenue —
 * not the date of the sale it settles.
 */
export const deferredPaymentInput = z.object({
  saleId: recordId(),
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});

/**
 * Cash lent, to be paid back. Interest is optional: blank means none was
 * agreed, which is a real answer.
 */
const optionalInterest = z.union([z.string(), z.null(), z.undefined()]).transform((value, ctx) => {
  if (value === null || value === undefined || value.trim() === '') return 0;
  const parsed = parseMoneyToCents(value);
  if (!parsed.ok || parsed.cents < 0) {
    ctx.addIssue({
      code: 'custom',
      message: 'Enter the interest as an amount, or leave it blank for none.',
    });
    return z.NEVER;
  }
  return parsed.cents;
});

export const cashLoanInput = z
  .object({
    businessDate,
    buyerId: recordId('Choose who is borrowing it.'),
    principalCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
    interestCents: optionalInterest,
    dueDate: optionalDate,
    notes: notes.optional().default(null),
    idempotencyKey,
  })
  .refine((value) => value.dueDate === null || value.dueDate >= value.businessDate, {
    message: 'Repayment cannot be due before the money went out.',
    path: ['dueDate'],
  });

/** Money paid back against a loan, dated by when it arrived. */
export const loanRepaymentInput = z.object({
  loanId: recordId(),
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});

/** Correcting an existing row requires the version it was read at. */
export const correctionInput = z.object({
  id: recordId(),
  version: recordId(),
});

/**
 * Corrections.
 *
 * Each carries the version the form was rendered at, so a change someone else
 * made in the meantime is refused rather than overwritten.
 *
 * None of them can move `business_date`. Re-dating an entry shifts revenue
 * between days and has to satisfy the closed-period rule at both the old date
 * and the new one; voiding and re-entering already covers "recorded on the
 * wrong day" without that complication.
 */
export const correctExpenseInput = correctionInput.extend({
  amountCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
  categoryId: recordId('Choose a category.'),
  staffId,
  payeeId,
  notes: notes.optional().default(null),
});

/** A product sale, corrected: the product and size say what it was. */
export const correctBulkSaleInput = correctionInput
  .extend({ productId, ...saleGoodsFields })
  .transform(
    ({ sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount, ...rest }, ctx) => ({
      ...rest,
      ...soldGoods(
        { sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount },
        ctx,
        false,
      ),
    }),
  );

/**
 * A charge off an invoice, corrected: what it comes to. Its label is fixed
 * (a charge is voided and sold again under another), and its tax stays as
 * it was rung up.
 */
export const correctChargeSaleInput = correctionInput
  .extend(chargePriceFields)
  .transform(({ quantity, unitPriceCents, discount, ...rest }, ctx) => ({
    ...rest,
    ...chargePrice({ quantity, unitPriceCents, discount }, ctx),
  }));

/** The stock movement's amount and notes; product and kind stay as recorded. */
export const correctStockMovementInput = correctionInput.extend({
  amount,
  notes: notes.optional().default(null),
});

/** A pack receipt, corrected: the product and size say what it was. */
export const correctPackReceiptInput = correctionInput.extend({
  productId,
  sizeId,
  ...packQuantities,
  notes: notes.optional().default(null),
});

/**
 * `businessDate` is carried for validation only — the due date may not fall
 * before the goods went out — and is never written back.
 */
export const correctDeferredSaleInput = correctionInput
  .extend({
    businessDate,
    buyerId: recordId('Choose who is taking it.'),
    productId,
    ...saleGoodsFields,
    dueDate: optionalDate,
    notes: notes.optional().default(null),
  })
  .transform(
    ({ sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount, ...rest }, ctx) => ({
      ...rest,
      ...soldGoods(
        { sizeId, quantity, unitPriceCents, weight, pricePerUnitCents, discount },
        ctx,
        true,
      ),
    }),
  )
  .refine((value) => value.dueDate === null || value.dueDate >= value.businessDate, {
    message: 'Payment cannot be due before the goods went out.',
    path: ['dueDate'],
  });

export const correctDeferredPaymentInput = correctionInput.extend({
  amountCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
  notes: notes.optional().default(null),
});

/** `businessDate` is carried for the due-date check only, as for a credit sale. */
export const correctCashLoanInput = correctionInput
  .extend({
    businessDate,
    buyerId: recordId('Choose who is borrowing it.'),
    principalCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
    interestCents: optionalInterest,
    dueDate: optionalDate,
    notes: notes.optional().default(null),
  })
  .refine((value) => value.dueDate === null || value.dueDate >= value.businessDate, {
    message: 'Repayment cannot be due before the money went out.',
    path: ['dueDate'],
  });

export const correctLoanRepaymentInput = correctDeferredPaymentInput;

/** Why an entry is being corrected or voided. Kept in the audit trail. */
export const changeReason = z
  .string({ error: 'Give a short reason so the history explains itself.' })
  .trim()
  .min(REASON_MIN, 'Give a short reason so the history explains itself.')
  .max(REASON_MAX, `Keep the reason to ${REASON_MAX} characters or fewer.`)
  .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE);

export const voidInput = correctionInput.extend({
  reason: changeReason,
});

export const correctCounterInput = correctionInput.extend({
  amountCents: moneyCents.refine((cents) => cents >= 0, 'An amount cannot be negative.'),
  notes: notes.optional().default(null),
});

export const closePeriodInput = z
  .object({
    periodStart: businessDate,
    periodEnd: businessDate,
    note: notes.optional().default(null),
  })
  .refine((value) => value.periodEnd >= value.periodStart, {
    message: 'The end date cannot be before the start date.',
    path: ['periodEnd'],
  });

/** The most lines one invoice takes: a long order, not a catalog. */
export const MAX_INVOICE_LINES = 100;

/** The longest payment terms an invoice gives: a year. */
export const MAX_TERMS_DAYS = 365;

/** Days given to pay: blank for none agreed, 0 for due on receipt, up to a year. */
const paymentTermsDays = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const text = String(value).trim();
    const days = /^\d{1,3}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(days) || days < 0 || days > MAX_TERMS_DAYS) {
      ctx.addIssue({
        code: 'custom',
        message: `Give the days to pay as a whole number from 0 to ${MAX_TERMS_DAYS}.`,
      });
      return z.NEVER;
    }
    return days;
  });

/** A short optional text: blank is none. */
function optionalText(max: number, label: string) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => (value ?? '').trim())
    .refine((value) => value.length <= max, `${label} must be ${max} characters or fewer.`)
    .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE)
    .transform((value) => (value.length === 0 ? null : value));
}

/** A date plus some days, as YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/**
 * One line of an invoice as its form sent it, every field a string or
 * blank. A draft keeps its lines this way, so editing it shows exactly what
 * was typed and issuing it checks them exactly as a new invoice is checked.
 */
export interface InvoiceLineFields {
  /** A charge that is not stock (migration 0017): its label; absent on a line of goods. */
  readonly charge?: string | null;
  readonly productId: string;
  readonly variantId: string | null;
  readonly sizeId: string;
  readonly quantity: string | null;
  readonly unitPriceCents: string | null;
  readonly weight: string | null;
  readonly pricePerUnitCents: string | null;
  /** The discount as typed (migration 0027); absent or null for none. */
  readonly discount?: string | null;
  /** "false" when the line is not taxed (migration 0016); absent or null when it is. */
  readonly taxable?: string | null;
}

function lineFieldsOf(raw: Record<string, unknown>): InvoiceLineFields {
  const text = (value: unknown) =>
    value === null || value === undefined || String(value).trim() === ''
      ? null
      : String(value).trim();
  const charge = text(raw.charge);
  return {
    ...(charge === null ? {} : { charge }),
    productId: text(raw.productId) ?? '',
    variantId: text(raw.variantId),
    sizeId: text(raw.sizeId) ?? '',
    quantity: text(raw.quantity),
    unitPriceCents: text(raw.unitPriceCents),
    weight: text(raw.weight),
    pricePerUnitCents: text(raw.pricePerUnitCents),
    ...(text(raw.discount) === null ? {} : { discount: text(raw.discount) }),
    // Only a line that is not taxed says so, so a draft from before tax reads the same.
    ...(lineTaxable(raw.taxable) ? {} : { taxable: 'false' }),
  };
}

/**
 * Whether a line is taxed: yes unless it says otherwise ("false", "no" or
 * false), so a caller that knows nothing of tax taxes every line. The form
 * always sends the line's choice.
 */
function lineTaxable(value: unknown): boolean {
  if (value === false) return false;
  if (typeof value === 'string')
    return !['false', 'no', 'off'].includes(value.trim().toLowerCase());
  return true;
}

/** A chosen id, or null when blank; anything else is `message`. */
function optionalId(message: string) {
  return z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value, ctx) => {
      if (value === null || value === undefined || String(value).trim() === '') return null;
      const id = Number(value);
      if (!Number.isInteger(id) || id <= 0) {
        ctx.addIssue({ code: 'custom', message });
        return z.NEVER;
      }
      return id;
    });
}

/**
 * A charge on an invoice that is not stock (migration 0017): delivery, a
 * service, a fee. A label, a quantity and a price each; above zero on credit,
 * as any credit line.
 */
export interface ChargeLine {
  readonly charge: string;
  readonly productId: null;
  readonly sizeId: null;
  readonly variantId?: null;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly weight?: null;
  readonly pricePerUnitCents?: null;
}

/** A line of goods on an invoice: a product and the goods, as a single sale. */
export type GoodsLine = { readonly charge: null; readonly productId: number } & SaleGoods;

/** One line of an invoice to write: goods, or a charge. */
export type InvoiceLineInput = (GoodsLine | ChargeLine) & { readonly taxable: boolean };

export { MAX_CHARGE_LABEL };

function chargeOf(
  label: string,
  value: { quantity: string | null; unitPriceCents: string | null },
  ctx: IssueSink,
  positive: boolean,
): ChargeLine {
  let ok = true;
  if (hasControlCharacter(label)) {
    ctx.addIssue({ code: 'custom', message: NO_CONTROL_MESSAGE, path: ['charge'] });
    ok = false;
  }
  if (label.length > MAX_CHARGE_LABEL) {
    ctx.addIssue({
      code: 'custom',
      message: `Keep the charge to ${MAX_CHARGE_LABEL} characters or fewer.`,
      path: ['charge'],
    });
    ok = false;
  }
  const quantity = saleQuantity.safeParse(value.quantity ?? '');
  if (value.quantity === null || !quantity.success) {
    ctx.addIssue({
      code: 'custom',
      message: 'Quantity must be a whole number above zero.',
      path: ['quantity'],
    });
    ok = false;
  }
  const price = moneyCents
    .refine(
      (cents) => (positive ? cents > 0 : cents >= 0),
      positive ? 'Enter a price above zero.' : 'Price cannot be negative.',
    )
    .safeParse(value.unitPriceCents ?? '');
  if (value.unitPriceCents === null || !price.success) {
    ctx.addIssue({
      code: 'custom',
      message:
        value.unitPriceCents === null
          ? 'Enter the price.'
          : (price.error?.issues[0]?.message ?? 'Enter the price.'),
      path: ['unitPriceCents'],
    });
    ok = false;
  }
  if (!ok || !quantity.success || !price.success) return z.NEVER;
  // As for goods: a charge of 100,000 at 1,000,000,000.00 was saved as one
  // line, and the Reports totals for its range then failed.
  if (quantity.data * price.data > MAX_MONEY_CENTS) {
    ctx.addIssue({
      code: 'custom',
      message: 'That quantity at that price comes to more than can be recorded on one line.',
      path: ['quantity'],
    });
    return z.NEVER;
  }
  return {
    charge: label,
    productId: null,
    sizeId: null,
    quantity: quantity.data,
    unitPriceCents: price.data,
  };
}

/**
 * An invoice (migration 0008): one sale of several lines, under one number.
 *
 * A cash invoice's lines are product sales, its buyer optional; a credit
 * invoice's are credit sales, so it names its buyer, may have a due date and
 * prices every line above zero. Each line is a product and the goods, as on
 * a single sale: a number of a size, or a weight at a price per unit. A
 * line's mistakes are reported at lines.<n>.<field>.
 */
export const invoiceInput = z
  .object({
    businessDate,
    kind: z.enum(['cash', 'credit'], { error: 'Choose cash or credit.' }),
    buyerId: z
      .union([z.string(), z.number(), z.null()])
      .optional()
      .transform((value, ctx) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const id = Number(value);
        if (!Number.isInteger(id) || id <= 0) {
          ctx.addIssue({ code: 'custom', message: 'Choose who it is for.' });
          return z.NEVER;
        }
        return id;
      }),
    dueDate: optionalDate,
    paymentTermsDays,
    customerReference: optionalText(60, 'The reference'),
    /** The sales tax charged (migration 0016), or null for none. */
    taxRateId: optionalId('Choose the sales tax, or none.'),
    notes: notes.optional().default(null),
    lines: z
      .array(
        z.object({
          /** A charge's label (migration 0017); blank or absent for a line of goods. */
          charge: typedOrBlank,
          // Checked once it is known whether the line is goods or a charge.
          productId: z.unknown().optional(),
          ...saleGoodsFields,
          sizeId: z.unknown().optional(),
          taxable: z.union([z.string(), z.boolean(), z.null()]).optional(),
        }),
      )
      .min(1, 'Add at least one line.')
      .max(MAX_INVOICE_LINES, `An invoice takes at most ${MAX_INVOICE_LINES} lines.`),
    idempotencyKey,
  })
  .transform(({ lines, ...given }, ctx) => {
    const credit = given.kind === 'credit';
    if (!credit && given.paymentTermsDays !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Only a credit invoice has payment terms.',
        path: ['paymentTermsDays'],
      });
    }
    // Terms set the due date: the invoice date plus the days given.
    const rest =
      credit && given.paymentTermsDays !== null
        ? { ...given, dueDate: addDays(given.businessDate, given.paymentTermsDays) }
        : given;
    if (credit && rest.buyerId === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Choose who is taking it: a credit invoice names its buyer.',
        path: ['buyerId'],
      });
    }
    if (!credit && rest.dueDate !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Only a credit invoice has a payment due date.',
        path: ['dueDate'],
      });
    }
    if (rest.dueDate !== null && rest.dueDate < rest.businessDate) {
      ctx.addIssue({
        code: 'custom',
        message: 'Payment cannot be due before the goods went out.',
        path: ['dueDate'],
      });
    }
    const draftLines = lines.map((line) => lineFieldsOf(line as Record<string, unknown>));
    const goods = lines.map(
      ({ charge, productId: id, sizeId: size, taxable, ...line }, index): InvoiceLineInput => {
        const sink: IssueSink = {
          addIssue: (issue) => ctx.addIssue({ ...issue, path: ['lines', index, ...issue.path] }),
        };
        if (charge !== null) {
          return { ...chargeOf(charge.trim(), line, sink, credit), taxable: lineTaxable(taxable) };
        }
        const product = productId.safeParse(id);
        if (!product.success) {
          sink.addIssue({ code: 'custom', message: 'Choose a product.', path: ['productId'] });
        }
        const sized = saleSize.safeParse(size);
        if (!sized.success) {
          sink.addIssue({ code: 'custom', message: 'Choose a size.', path: ['sizeId'] });
        }
        if (!product.success || !sized.success) return z.NEVER;
        return {
          charge: null,
          productId: product.data,
          taxable: lineTaxable(taxable),
          ...soldGoods({ ...line, sizeId: sized.data }, sink, credit),
        };
      },
    );
    return { ...rest, lines: goods, draftLines };
  });

/** Money received against a credit invoice, spread over its lines oldest first. */
export const invoicePaymentInput = z.object({
  invoiceId: recordId(),
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'Enter an amount above zero.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});

/** What the owner sets for invoice numbers: the prefix and the first number. */
export const invoiceNumberingInput = z.object({
  invoicePrefix: z.string().trim().max(12, 'Keep the prefix to twelve characters or fewer.'),
  invoiceStart: wholeNumber('Enter the first invoice number as a whole number.')
    .refine((n) => n >= 1, 'Start at 1 or above.')
    .refine((n) => n <= 999_999_999, 'That number is too large.'),
});

/** A line with `taxable` left optional, each kind of line kept apart. */
type OptionalTaxable<T> = T extends unknown
  ? Omit<T, 'taxable'> & { readonly taxable?: boolean | undefined }
  : never;

/**
 * An invoice to record. `draftLines` is the lines as typed, which a draft
 * keeps; a caller that only ever issues may leave it out.
 */
export type InvoiceInput = Omit<
  z.infer<typeof invoiceInput>,
  'draftLines' | 'paymentTermsDays' | 'customerReference' | 'taxRateId' | 'lines'
> & {
  /** Each line is taxed unless `taxable` is false; a line of goods may leave out `charge`. */
  readonly lines: readonly OptionalTaxable<
    | InvoiceLineInput
    | (Omit<GoodsLine, 'charge'> & { readonly charge?: null; readonly taxable: boolean })
  >[];
  /** The sales tax charged, or null or left out for none. */
  readonly taxRateId?: number | null | undefined;
  readonly draftLines?: readonly InvoiceLineFields[] | undefined;
  readonly paymentTermsDays?: number | null | undefined;
  readonly customerReference?: string | null | undefined;
};

/** Issuing a draft: the version it was opened at and the date it goes out on. */
export const issueInvoiceInput = z.object({
  id: recordId(),
  version: recordId(),
  businessDate,
});

/** The day an invoice went to its buyer. */
export const markSentInput = z.object({
  id: recordId(),
  version: recordId(),
  sentOn: businessDate,
});

const optionalEmail = optionalText(120, 'The email').refine(
  (value) => value === null || /^[^@\s]+@[^@\s]+$/.test(value),
  'Enter an email address like name@example.com.',
);

/** A buyer's billing details (migration 0013). Every field may be left blank. */
export const buyerDetailsInput = z.object({
  id: recordId(),
  version: recordId(),
  contactName: optionalText(80, 'The contact name'),
  billingAddress: optionalText(400, 'The address'),
  email: optionalEmail,
  phone: optionalText(40, 'The phone number'),
  taxNumber: optionalText(40, 'The tax number'),
  paymentTermsDays,
  taxExemptNumber: optionalText(60, 'The exemption number'),
});

/** The business's own details as an invoice prints them (migration 0013). */
export const invoiceDetailsInput = z.object({
  legalName: optionalText(120, 'The legal name'),
  address: optionalText(400, 'The address'),
  phone: optionalText(40, 'The phone number'),
  email: optionalEmail,
  taxNumber: optionalText(40, 'The tax number'),
  paymentInstructions: optionalText(1000, 'The payment instructions'),
  invoiceFooter: optionalText(500, 'The closing note'),
});

export type BuyerDetailsInput = z.infer<typeof buyerDetailsInput>;
export type InvoiceDetailsInput = z.infer<typeof invoiceDetailsInput>;
export type InvoicePaymentInput = z.infer<typeof invoicePaymentInput>;
export type InvoiceNumberingInput = z.infer<typeof invoiceNumberingInput>;
export type CounterRevenueInput = z.infer<typeof counterRevenueInput>;
export type ExpenseInput = z.infer<typeof expenseInput>;
export type PayInput = z.infer<typeof payInput>;
export type BulkSaleInput = z.infer<typeof bulkSaleInput>;
export type ChargeSaleInput = z.infer<typeof chargeSaleInput>;
export type CorrectChargeSaleInput = z.infer<typeof correctChargeSaleInput>;
export type PackReceiptInput = z.infer<typeof packReceiptInput>;
export type DeferredSaleInput = z.infer<typeof deferredSaleInput>;
export type DeferredPaymentInput = z.infer<typeof deferredPaymentInput>;
export type CorrectExpenseInput = z.infer<typeof correctExpenseInput>;
export type CorrectBulkSaleInput = z.infer<typeof correctBulkSaleInput>;
export type ProductInput = z.infer<typeof productInput>;
export type ProductTypeInput = z.infer<typeof productTypeInput>;
export type ProductSizeInput = z.infer<typeof productSizeInput>;
export type ProductVariantInput = z.infer<typeof productVariantInput>;
export type StockTransferInput = z.infer<typeof stockTransferInput>;
export type RenameVariantInput = z.infer<typeof renameVariantInput>;
export type ProductCostInput = z.infer<typeof productCostInput>;
export type ProductPricesInput = z.infer<typeof productPricesInput>;
export type StockReceiptInput = z.infer<typeof stockReceiptInput>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentInput>;
export type CorrectStockMovementInput = z.infer<typeof correctStockMovementInput>;
export type CorrectPackReceiptInput = z.infer<typeof correctPackReceiptInput>;
export type CorrectDeferredSaleInput = z.infer<typeof correctDeferredSaleInput>;
export type CorrectDeferredPaymentInput = z.infer<typeof correctDeferredPaymentInput>;
export type CashLoanInput = z.infer<typeof cashLoanInput>;
export type LoanRepaymentInput = z.infer<typeof loanRepaymentInput>;
export type CorrectCashLoanInput = z.infer<typeof correctCashLoanInput>;
export type CorrectLoanRepaymentInput = z.infer<typeof correctLoanRepaymentInput>;

/**
 * Adding a buyer to the list.
 *
 * Deliberately separate from recording a debt. Creating the buyer as a side
 * effect of typing a name is what allowed "Marcus", "Marcus M" and "marcus" to
 * become three debtors with three balances, and no amount of care in the form
 * prevents that when the form itself is the thing creating them.
 */
export const buyerInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name.')
    .max(LIST_NAME_MAX, `Buyer names must be ${LIST_NAME_MAX} characters or fewer.`)
    .refine((value) => !hasControlCharacter(value), NO_CONTROL_MESSAGE),
});

export type BuyerInput = z.infer<typeof buyerInput>;

/**
 * Goods brought back (migration 0029): some or all of one sale line. The
 * refund is the database's to work out, from the line; the form says how
 * many came back, how the money goes back, whether they go back on the
 * shelf, and why.
 */
export const saleReturnInput = z.object({
  saleKind: z.enum(['bulk', 'deferred']),
  saleId: recordId(),
  businessDate,
  quantity: wholeNumber('Enter how many came back, as a whole number.')
    .refine((n) => n > 0, 'Enter how many came back.')
    .refine((n) => n <= MAX_QUANTITY, 'That is more than was sold.'),
  refundMethod: z.enum(['cash', 'account'], { message: 'Choose how the money goes back.' }),
  restock: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(1, 'Say why it came back.')
    .max(200, 'Keep the reason to 200 characters.'),
  idempotencyKey,
});
export type SaleReturnInput = z.infer<typeof saleReturnInput>;

/**
 * A stocktake (migration 0030): what was counted of each product, and of
 * each variant, in the product's own unit. Only what was counted is sent; a
 * product left blank is not part of the count. Zero is a count: none left.
 */
export const stocktakeInput = z.object({
  businessDate,
  notes: notes.optional().default(null),
  lines: z
    .array(
      z.object({
        productId,
        variantId,
        counted: z
          .string({ error: 'Enter what was counted.' })
          .trim()
          .regex(
            /^\d{1,8}(\.\d{1,3})?$/,
            'Enter the count as a number, with at most three decimals.',
          ),
      }),
    )
    .min(1, 'Count at least one product.')
    .max(5000, 'Count at most 5,000 products at a time.')
    // One count per product and variant: a second reached the database's
    // unique index as an error page.
    .refine(
      (lines) =>
        new Set(lines.map((line) => `${line.productId}:${line.variantId ?? ''}`)).size ===
        lines.length,
      'A product is counted twice. Reload the count page and enter each product once.',
    ),
  idempotencyKey,
});
export type StocktakeInput = z.infer<typeof stocktakeInput>;

/** An amount counted on the shelf, in the product type's unit, as typed. */
const shelfAmount = (message: string) =>
  z
    .string({ error: message })
    .trim()
    .regex(/^\d{1,8}(\.\d{1,3})?$/, message);

/** Blank is none: a column left empty counts nothing given away or damaged. */
const shelfAmountOrNone = (message: string) =>
  z.preprocess(
    (value) => (value === undefined || value === null || String(value).trim() === '' ? '0' : value),
    shelfAmount(message),
  );

/**
 * Sales from a count (migration 0049): what is left of each product at the
 * end of the day, what of it was given away or damaged, and the price what
 * sold went at. What is gone since the books, less what was given away or
 * damaged, was sold.
 */
export const countSalesInput = z.object({
  businessDate,
  notes: notes.optional().default(null),
  lines: z
    .array(
      z.object({
        productId,
        variantId,
        left: shelfAmount('Enter what is left as a number, with at most three decimals.'),
        given: shelfAmountOrNone('Enter what was given away as a number.'),
        damaged: shelfAmountOrNone('Enter what was damaged as a number.'),
        /** The price of one, or per unit of weight; blank when nothing sold. */
        priceCents: z.preprocess(
          (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
          moneyCents
            .refine((cents) => cents >= 0, 'A price cannot be negative.')
            .nullable()
            .default(null),
        ),
      }),
    )
    .min(1, 'Count at least one product.')
    .max(5000, 'Count at most 5,000 products at a time.')
    .refine(
      (lines) =>
        new Set(lines.map((line) => `${line.productId}:${line.variantId ?? ''}`)).size ===
        lines.length,
      'A product is counted twice. Reload the page and enter each product once.',
    ),
  idempotencyKey,
});
export type CountSalesInput = z.infer<typeof countSalesInput>;

/**
 * A bill from a supplier (migration 0032): who sent it, under which expense
 * category its payments are filed, its amount, the day on it and when it is
 * due. The database checks the supplier is paid under the category.
 */
export const supplierBillInput = z
  .object({
    businessDate,
    dueDate: businessDate,
    categoryId: recordId('Choose a category.'),
    payeeId: recordId('Choose the supplier.'),
    reference: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
      z.string().trim().max(60, 'Keep the bill number to 60 characters.').nullable(),
    ),
    amountCents: moneyCents.refine((cents) => cents > 0, 'A bill must be greater than zero.'),
    notes: notes.optional().default(null),
    idempotencyKey,
  })
  .refine((bill) => bill.dueDate >= bill.businessDate, {
    path: ['dueDate'],
    message: 'A bill is due on or after its date.',
  });
export type SupplierBillInput = z.infer<typeof supplierBillInput>;

/** Money paid against a bill: an expense on the day it went out. */
export const billPaymentInput = z.object({
  billId: recordId(),
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'A payment must be greater than zero.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});
export type BillPaymentInput = z.infer<typeof billPaymentInput>;

/**
 * Money paid toward what a supplier is owed, across their bills (migration
 * 0032): settled oldest bill first, each part an expense in its bill's
 * category.
 */
export const supplierPaymentInput = z.object({
  payeeId: recordId('Choose the supplier.'),
  businessDate,
  amountCents: moneyCents.refine((cents) => cents > 0, 'A payment must be greater than zero.'),
  notes: notes.optional().default(null),
  idempotencyKey,
});
export type SupplierPaymentInput = z.infer<typeof supplierPaymentInput>;

/** How often a repeating bill comes round (migration 0033). */
export const BILL_CYCLES = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'yearly'] as const;
export type BillCycle = (typeof BILL_CYCLES)[number];

const checkbox = z.preprocess((value) => value === 'on' || value === 'true', z.boolean());

/**
 * A repeating bill (migration 0033): who from, under which category, how
 * often from its first date, how long until each is due, and the usual amount
 * unless it varies. A bill paid automatically has a fixed amount, since its
 * payment is recorded with it.
 */
export const billScheduleInput = z
  .object({
    categoryId: recordId('Choose a category.'),
    payeeId: recordId('Choose who it is from.'),
    cycle: z.enum(BILL_CYCLES, { error: 'Choose how often it comes.' }),
    firstDate: businessDate,
    endsOn: optionalDay,
    dueDays: wholeNumber('Enter a whole number of days.').refine(
      (n) => n <= 365,
      'Keep it to 365 days or fewer.',
    ),
    amountVaries: checkbox,
    amountCents: z.preprocess(
      (value) => (value === undefined || value === null || value === '' ? null : value),
      moneyCents.refine((cents) => cents > 0, 'The amount must be greater than zero.').nullable(),
    ),
    paidAutomatically: checkbox,
    notes: notes.optional().default(null),
    idempotencyKey,
  })
  .superRefine((input, ctx) => {
    if (input.endsOn !== null && input.endsOn < input.firstDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsOn'],
        message: 'It ends on or after its first bill.',
      });
    }
    if (!input.amountVaries && input.amountCents === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountCents'],
        message: 'Enter the usual amount, or tick that it varies.',
      });
    }
    if (input.amountVaries && input.paidAutomatically) {
      ctx.addIssue({
        code: 'custom',
        path: ['paidAutomatically'],
        message: 'A bill paid automatically needs a fixed amount.',
      });
    }
  })
  .transform(({ amountVaries, amountCents, ...rest }) => ({
    ...rest,
    amountCents: amountVaries ? null : amountCents,
  }));
export type BillScheduleInput = z.infer<typeof billScheduleInput>;

/**
 * A period of a repeating bill, added as a bill: its amount (the usual one,
 * or typed when it varies), when it is due, and the supplier's number.
 */
export const scheduledBillInput = z
  .object({
    scheduleId: recordId(),
    periodDate: businessDate,
    dueDate: businessDate,
    amountCents: moneyCents.refine((cents) => cents > 0, 'A bill must be greater than zero.'),
    reference: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
      z.string().trim().max(60, 'Keep the bill number to 60 characters.').nullable(),
    ),
    idempotencyKey,
  })
  .refine((bill) => bill.dueDate >= bill.periodDate, {
    path: ['dueDate'],
    message: 'A bill is due on or after its date.',
  });
export type ScheduledBillInput = z.infer<typeof scheduledBillInput>;

/** A period of a repeating bill passed over, and why. */
export const skipPeriodInput = z.object({
  scheduleId: recordId(),
  periodDate: businessDate,
  reason: z
    .string()
    .trim()
    .min(1, 'Say why it is skipped.')
    .max(200, 'Keep the reason to 200 characters.'),
});
export type SkipPeriodInput = z.infer<typeof skipPeriodInput>;

/** A skipped period taken back (migration 0041): why, as for any void. */
export const voidSkipInput = skipPeriodInput.extend({ reason: changeReason });

/**
 * The kinds of money in (migration 0044). All but 'income' (migration 0054)
 * are not revenue; income, such as rent received, fees or commissions, is
 * revenue as other income.
 */
export const MONEY_IN_KINDS = ['capital', 'borrowed', 'refund', 'other', 'income'] as const;
export type MoneyInKind = (typeof MONEY_IN_KINDS)[number];

/**
 * Money that came in and is not a sale (migration 0044). A supplier's refund
 * names the supplier and the category it was first spent under; the other
 * kinds name neither.
 */
export const moneyInInput = z
  .object({
    businessDate,
    kind: z.enum(MONEY_IN_KINDS, { error: 'Choose what kind of money this is.' }),
    amountCents: moneyCents.refine((cents) => cents > 0, 'The amount must be greater than zero.'),
    categoryId: z.preprocess(
      (value) => (value === '' || value === undefined ? null : value),
      recordId('Choose the category the refund is for.').nullable(),
    ),
    payeeId: z.preprocess(
      (value) => (value === '' || value === undefined ? null : value),
      recordId('Choose the supplier.').nullable(),
    ),
    notes: notes.optional().default(null),
    idempotencyKey,
  })
  .superRefine((entry, context) => {
    if (entry.kind !== 'refund') return;
    if (entry.categoryId === null) {
      context.addIssue({
        code: 'custom',
        path: ['categoryId'],
        message: 'Choose the category the refund is for.',
      });
    }
    if (entry.payeeId === null) {
      context.addIssue({ code: 'custom', path: ['payeeId'], message: 'Choose the supplier.' });
    }
  })
  .transform((entry) =>
    entry.kind === 'refund' ? entry : { ...entry, categoryId: null, payeeId: null },
  );
export type MoneyInInput = z.infer<typeof moneyInInput>;
