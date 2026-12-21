/**
 * What the business settings can hold, and the install's defaults.
 *
 * No database access and no imports, so the Settings form and every client
 * component can use the same lists the database checks against
 * (drizzle/0000_baseline.sql). A value added here needs a new migration
 * that replaces the matching CHECK, written as
 * `CONSTRAINT <name> CHECK (...)`; tests/unit/settings-options.test.ts compares
 * the lists with the newest such line.
 */

/**
 * Currencies with two decimal places only. Every amount is stored as an
 * integer number of hundredths, so a currency with none (yen) or three
 * (dinar) would read every figure wrong.
 */
export const CURRENCIES = [
  { code: 'USD', label: 'US dollar' },
  { code: 'CAD', label: 'Canadian dollar' },
  { code: 'EUR', label: 'Euro' },
  { code: 'GBP', label: 'Pound sterling' },
  { code: 'AUD', label: 'Australian dollar' },
  { code: 'NZD', label: 'New Zealand dollar' },
  { code: 'MXN', label: 'Mexican peso' },
  { code: 'CHF', label: 'Swiss franc' },
  { code: 'SEK', label: 'Swedish krona' },
  { code: 'NOK', label: 'Norwegian krone' },
  { code: 'DKK', label: 'Danish krone' },
  { code: 'PLN', label: 'Polish złoty' },
  { code: 'ZAR', label: 'South African rand' },
  { code: 'SGD', label: 'Singapore dollar' },
  { code: 'HKD', label: 'Hong Kong dollar' },
  { code: 'INR', label: 'Indian rupee' },
  { code: 'BRL', label: 'Brazilian real' },
  { code: 'PHP', label: 'Philippine peso' },
  { code: 'THB', label: 'Thai baht' },
  { code: 'JMD', label: 'Jamaican dollar' },
  { code: 'TTD', label: 'Trinidad and Tobago dollar' },
  { code: 'BSD', label: 'Bahamian dollar' },
  { code: 'XCD', label: 'East Caribbean dollar' },
] as const;

export type CurrencyCode = (typeof CURRENCIES)[number]['code'];

/**
 * How money and quantities are written: where the currency sign goes, and
 * how thousands are grouped ("1,234.56", or "1,23,456.78" in en-IN). Dates are
 * not affected; they are written the same way everywhere
 * (lib/reporting/days.ts).
 *
 * Only locales that write a decimal point. Amounts are typed as "12.50"
 * everywhere, and a locale that writes "12,50" would show amounts in a form
 * nobody may type them in; worse, "1,250" typed meaning one and a quarter
 * would be read as twelve hundred and fifty. Comma-decimal locales wait until
 * entry follows the locale too. tests/unit/settings-options.test.ts holds
 * every locale here to that.
 */
export const LOCALES = [
  { code: 'en-US', label: 'English (United States)' },
  { code: 'en-CA', label: 'English (Canada)' },
  { code: 'en-GB', label: 'English (United Kingdom)' },
  { code: 'en-AU', label: 'English (Australia)' },
  { code: 'en-NZ', label: 'English (New Zealand)' },
  { code: 'en-IE', label: 'English (Ireland)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-JM', label: 'English (Jamaica)' },
  { code: 'en-SG', label: 'English (Singapore)' },
  { code: 'en-PH', label: 'English (Philippines)' },
  { code: 'es-MX', label: 'Spanish (Mexico)' },
  { code: 'es-US', label: 'Spanish (United States)' },
  { code: 'th-TH', label: 'Thai (Thailand)' },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];

/**
 * The trade's round ounce, or the true one. Weight sizes, and with them the
 * packs and sales of them, are stored in grams worked out from it, so it is
 * fixed once a weight size exists (SC024).
 */
export const GRAMS_PER_OUNCE_OPTIONS = [
  { value: 28, label: '28 g (trade ounce: a pound is 448 g)' },
  { value: 28.35, label: '28.35 g (true ounce: a pound is 453.6 g)' },
] as const;

export type GramsPerOunce = (typeof GRAMS_PER_OUNCE_OPTIONS)[number]['value'];

/** Accent colours, each a set of tokens in app/globals.css for light and dark. */
export const ACCENTS = [
  { value: 'sage', label: 'Sage' },
  { value: 'slate', label: 'Slate' },
  { value: 'plum', label: 'Plum' },
  { value: 'ochre', label: 'Ochre' },
  { value: 'brick', label: 'Brick' },
  { value: 'teal', label: 'Teal' },
] as const;

export type Accent = (typeof ACCENTS)[number]['value'];

/** How the business writes money and weights: what every formatter needs. */
export interface BusinessFormat {
  readonly currency: CurrencyCode;
  readonly locale: LocaleCode;
  readonly gramsPerOunce: GramsPerOunce;
}

/**
 * The parts of the app a business can switch off. Counter
 * revenue, expenses, reports, search and corrections are always on.
 */
export const FEATURES = [
  {
    key: 'packs',
    label: 'Delivery checks',
    hint: 'Deliveries from suppliers, checked against what was expected.',
  },
  {
    key: 'stock',
    label: 'Products & stock',
    hint: 'Products, the stock of each, and product sales on the day page.',
  },
  {
    key: 'credit',
    label: 'Credit',
    hint: 'Products sold now and paid for later, and what each buyer still owes.',
  },
  {
    key: 'loans',
    label: 'Loans',
    hint: 'Cash lent out, its repayments and any interest.',
  },
] as const;

export type FeatureKey = (typeof FEATURES)[number]['key'];
export type Features = Readonly<Record<FeatureKey, boolean>>;

/** What an install reads before its owner chooses: everything on. */
export const ALL_FEATURES: Features = { packs: true, stock: true, credit: true, loans: true };

export function isFeatureKey(value: string): value is FeatureKey {
  return FEATURES.some((feature) => feature.key === value);
}

/** What an action answers for a feature the business switched off. */
export const FEATURE_OFF_MESSAGE =
  'That part of the app is switched off in Settings, so nothing new can be recorded in it.';

/** The features that name products, which are managed with Products & stock. */
export const NEEDS_STOCK: readonly FeatureKey[] = ['credit', 'packs'];

/** Why Credit and Delivery checks need Products & stock, in one sentence. */
export const NEEDS_STOCK_MESSAGE =
  'Credit sales and delivery checks are of products, so Credit and Delivery checks need Products & stock switched on too.';

/**
 * Why a choice of features cannot be saved, before the database says so
 * (SC034), and the feature whose box to point at: Credit sales and pack
 * receipts both name products.
 */
export function featuresProblem(
  features: Features,
): { readonly key: FeatureKey; readonly message: string } | null {
  if (features.stock) return null;
  const key = NEEDS_STOCK.find((each) => features[each]);
  if (!key) return null;
  const label = FEATURES.find((each) => each.key === key)!.label;
  const what =
    key === 'credit' ? 'Credit sales are product sales' : 'Delivery checks name products';
  const needs = key === 'credit' ? 'needs' : 'need';
  return { key, message: `${what}, so ${label} ${needs} Products & stock switched on too.` };
}

/** The business's own details as an invoice prints them; any may be empty. */
export interface InvoiceDetails {
  readonly legalName: string | null;
  readonly address: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly taxNumber: string | null;
  readonly paymentInstructions: string | null;
  readonly invoiceFooter: string | null;
}

export const NO_INVOICE_DETAILS: InvoiceDetails = {
  legalName: null,
  address: null,
  phone: null,
  email: null,
  taxNumber: null,
  paymentInstructions: null,
  invoiceFooter: null,
};

export interface BusinessSettings extends BusinessFormat {
  readonly name: string;
  /** Null when the owner has not set one; shortNameOf() falls back to name. */
  readonly shortName: string | null;
  readonly timezone: string;
  /** The hour, in the timezone, the business's day ends (migration 0048): 0 is midnight. */
  readonly dayEndsHour: DayEndsHour;
  readonly accent: Accent;
  readonly logoId: number | null;
  /** Which features the business uses. */
  readonly features: Features;
  /** Invoice numbers: the prefix, and the first number of the series (migration 0008). */
  readonly invoicePrefix: string;
  readonly invoiceStart: number;
  /** Who the business is on an invoice it sends (migration 0013). */
  readonly invoiceDetails: InvoiceDetails;
  /** The sales tax a new invoice starts with (migration 0016), or null for none. */
  readonly defaultTaxRateId: number | null;
  /**
   * A product's price already has its sales tax in it (VAT, GST) rather than
   * the tax being added on top (migration 0050).
   */
  readonly pricesIncludeTax: boolean;
  /** 0 until the owner first saves: there is no row yet. */
  readonly version: number;
}

/** The settings a browser may know: the name and the formats, nothing else. */
export type ClientBusiness = BusinessFormat & Pick<BusinessSettings, 'name'>;

export function clientBusiness(settings: BusinessSettings): ClientBusiness {
  return {
    name: settings.name,
    currency: settings.currency,
    locale: settings.locale,
    gramsPerOunce: settings.gramsPerOunce,
  };
}

/**
 * When the business's day can end (migration 0048): midnight, or an hour of
 * the morning for a business open past midnight. The database allows 0 to 11.
 */
export const DAY_END_HOURS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
export type DayEndsHour = (typeof DAY_END_HOURS)[number];

export function isDayEndsHour(value: number): value is DayEndsHour {
  return (DAY_END_HOURS as readonly number[]).includes(value);
}

/** An hour the day can end, as a clock reads it: "Midnight", "6:00 am". */
export function dayEndLabel(hour: DayEndsHour): string {
  return hour === 0 ? 'Midnight' : `${hour}:00 am`;
}

/** The product's name, shown until the owner names the business. */
export const PRODUCT_NAME = 'Statcat';

export const NAME_MAX = 80;
export const SHORT_NAME_MAX = 24;

/** At most 512 KB, and only these types: an SVG can carry script. */
export const LOGO_MAX_BYTES = 512 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

/**
 * What an install reads before its owner saves settings. The timezone comes
 * from the install's APP_TIMEZONE, so it is passed in.
 */
export function defaultSettings(timezone: string): BusinessSettings {
  return {
    name: PRODUCT_NAME,
    shortName: null,
    currency: 'USD',
    locale: 'en-US',
    gramsPerOunce: 28,
    timezone,
    dayEndsHour: 0,
    accent: 'sage',
    logoId: null,
    features: ALL_FEATURES,
    invoicePrefix: 'INV-',
    invoiceStart: 1001,
    invoiceDetails: NO_INVOICE_DETAILS,
    defaultTaxRateId: null,
    pricesIncludeTax: false,
    version: 0,
  };
}

export function isCurrency(value: string): value is CurrencyCode {
  return CURRENCIES.some((currency) => currency.code === value);
}

export function isLocale(value: string): value is LocaleCode {
  return LOCALES.some((locale) => locale.code === value);
}

export function isAccent(value: string): value is Accent {
  return ACCENTS.some((accent) => accent.value === value);
}

export function asGramsPerOunce(value: number | string): GramsPerOunce | null {
  const number = Number(value);
  return GRAMS_PER_OUNCE_OPTIONS.find((option) => option.value === number)?.value ?? null;
}
