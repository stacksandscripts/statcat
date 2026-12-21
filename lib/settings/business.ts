/**
 * The business settings: reading them, and the owner saving them.
 *
 * One row at most. Before the owner first saves there is
 * none, and every read answers the install's defaults: the product's name,
 * US dollars, en-US and the install's APP_TIMEZONE.
 *
 * Read once per request (React's cache), so a page that formats a hundred
 * amounts asks the database once.
 */
import { cache } from 'react';
import type { PoolClient } from 'pg';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { serverEnv } from '@/lib/env';
import type { Principal } from '@/lib/auth/authorize';
import {
  asGramsPerOunce,
  defaultSettings,
  isAccent,
  isCurrency,
  isDayEndsHour,
  isLocale,
  NEEDS_STOCK_MESSAGE,
  type Accent,
  type BusinessSettings,
  type CurrencyCode,
  type DayEndsHour,
  type Features,
  type GramsPerOunce,
  type InvoiceDetails,
  type LocaleCode,
  type LogoType,
} from './options';

interface SettingsRow {
  name: string;
  short_name: string | null;
  currency: string;
  locale: string;
  timezone: string;
  day_ends_hour: number;
  grams_per_ounce: string;
  accent: string;
  logo_id: number | null;
  feature_packs: boolean;
  feature_stock: boolean;
  feature_credit: boolean;
  feature_loans: boolean;
  invoice_prefix: string;
  invoice_start: number;
  legal_name: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  tax_number: string | null;
  payment_instructions: string | null;
  invoice_footer: string | null;
  default_tax_rate_id: number | null;
  prices_include_tax: boolean;
  version: number;
}

const SELECT_SETTINGS = `SELECT name, short_name, currency, locale, timezone, day_ends_hour,
         grams_per_ounce::text AS grams_per_ounce, accent, logo_id::int AS logo_id,
         feature_packs, feature_stock, feature_credit, feature_loans, invoice_prefix,
         invoice_start, legal_name, address, phone, email, tax_number, payment_instructions,
         invoice_footer, default_tax_rate_id::int AS default_tax_rate_id, prices_include_tax,
         version
    FROM business_settings WHERE id = 1`;

/**
 * A stored row as settings. A value the code no longer offers (the lists here
 * and the database's checks are kept equal by a test, so this means a bad
 * deploy) fails loudly rather than formatting money in a guessed currency.
 */
function fromRow(row: SettingsRow): BusinessSettings {
  const gramsPerOunce = asGramsPerOunce(row.grams_per_ounce);
  if (
    !isCurrency(row.currency) ||
    !isLocale(row.locale) ||
    !isAccent(row.accent) ||
    !isDayEndsHour(row.day_ends_hour) ||
    !gramsPerOunce
  ) {
    throw new Error('The stored business settings hold a value this version does not know.');
  }
  return {
    name: row.name,
    shortName: row.short_name,
    currency: row.currency,
    locale: row.locale,
    timezone: row.timezone,
    dayEndsHour: row.day_ends_hour,
    gramsPerOunce,
    accent: row.accent,
    logoId: row.logo_id,
    features: {
      packs: row.feature_packs,
      stock: row.feature_stock,
      credit: row.feature_credit,
      loans: row.feature_loans,
    },
    invoicePrefix: row.invoice_prefix,
    invoiceStart: row.invoice_start,
    invoiceDetails: {
      legalName: row.legal_name,
      address: row.address,
      phone: row.phone,
      email: row.email,
      taxNumber: row.tax_number,
      paymentInstructions: row.payment_instructions,
      invoiceFooter: row.invoice_footer,
    },
    defaultTaxRateId: row.default_tax_rate_id,
    pricesIncludeTax: row.prices_include_tax,
    version: row.version,
  };
}

/** The settings as stored, or the install's defaults before the first save. */
export async function readBusinessSettings(
  client: Pick<PoolClient, 'query'> = getPool(),
): Promise<BusinessSettings> {
  const { rows } = await client.query<SettingsRow>(SELECT_SETTINGS);
  return rows[0] ? fromRow(rows[0]) : defaultSettings(serverEnv().APP_TIMEZONE);
}

/** The settings, read once per request. */
export const getBusinessSettings = cache(() => readBusinessSettings());

/**
 * What is fixed, and why, so the Settings page can say so before the owner
 * tries. The database decides either way (SC024, SC025).
 */
export interface SettingsLocks {
  /** Money has been recorded, so the currency stays. */
  readonly currency: boolean;
  /** A weight size exists, so grams per ounce stays. */
  readonly gramsPerOunce: boolean;
  /** A credit sale is still owed, so Credit stays on. */
  readonly creditOpen: boolean;
  /** A loan is still owed, so Loans stays on. */
  readonly loansOpen: boolean;
}

export async function readSettingsLocks(): Promise<SettingsLocks> {
  const { rows } = await getPool().query<{
    money: boolean;
    weights: boolean;
    credit: boolean;
    loans: boolean;
  }>(
    `SELECT business_money_recorded() AS money, business_weights_recorded() AS weights,
            credit_balance_open() AS credit, loan_balance_open() AS loans`,
  );
  const row = rows[0]!;
  return {
    currency: row.money,
    gramsPerOunce: row.weights,
    creditOpen: row.credit,
    loansOpen: row.loans,
  };
}

/**
 * Saves which features the business uses. The settings must have been saved
 * once, as for a logo. The database refuses Credit or Packs without Products
 * & stock (SC034), and switching off Credit or Loans while money is owed
 * (SC035).
 */
export async function saveFeatures(
  principal: Principal,
  features: Features,
  version: number,
): Promise<BusinessSettings> {
  if (version === 0) throw new SettingsRefusedError('not_saved');
  return translated(() =>
    withActor(principal, async (client) => {
      const updated = await client.query(
        `UPDATE business_settings
            SET feature_packs = $1, feature_stock = $2, feature_credit = $3, feature_loans = $4
          WHERE id = 1 AND version = $5`,
        [features.packs, features.stock, features.credit, features.loans, version],
      );
      if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

/**
 * Saves how invoices are numbered: the prefix and the first number. The
 * settings must have been saved once. A new invoice takes the next number
 * after the highest issued, or this first number if higher, so a number is
 * never given twice; invoices already issued keep theirs.
 */
export async function saveInvoiceNumbering(
  principal: Principal,
  numbering: { readonly invoicePrefix: string; readonly invoiceStart: number },
  version: number,
): Promise<BusinessSettings> {
  if (version === 0) throw new SettingsRefusedError('not_saved');
  return translated(() =>
    withActor(principal, async (client) => {
      const updated = await client.query(
        `UPDATE business_settings SET invoice_prefix = $1, invoice_start = $2
          WHERE id = 1 AND version = $3`,
        [numbering.invoicePrefix, numbering.invoiceStart, version],
      );
      if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

/**
 * Saves the business's own details as an invoice prints them (migration
 * 0013). The settings must have been saved once. Invoices already issued
 * keep the details they were issued with (SC045).
 */
export async function saveInvoiceDetails(
  principal: Principal,
  details: InvoiceDetails,
  version: number,
): Promise<BusinessSettings> {
  if (version === 0) throw new SettingsRefusedError('not_saved');
  return translated(() =>
    withActor(principal, async (client) => {
      const updated = await client.query(
        `UPDATE business_settings
            SET legal_name = $1, address = $2, phone = $3, email = $4, tax_number = $5,
                payment_instructions = $6, invoice_footer = $7
          WHERE id = 1 AND version = $8`,
        [
          details.legalName,
          details.address,
          details.phone,
          details.email,
          details.taxNumber,
          details.paymentInstructions,
          details.invoiceFooter,
          version,
        ],
      );
      if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

/**
 * Chooses the sales tax a new invoice starts with, or none (migration 0016),
 * and whether a product's price already has its tax in it (migration 0050).
 * The second changes sales written from now on: each sale keeps how it was
 * taxed. Owner only (SC023); the settings must have been saved once.
 */
export async function saveDefaultTaxRate(
  principal: Principal,
  taxRateId: number | null,
  pricesIncludeTax: boolean,
  version: number,
): Promise<BusinessSettings> {
  if (version === 0) throw new SettingsRefusedError('not_saved');
  return translated(() =>
    withActor(principal, async (client) => {
      const updated = await client.query(
        `UPDATE business_settings SET default_tax_rate_id = $1, prices_include_tax = $2
          WHERE id = 1 AND version = $3`,
        [taxRateId, pricesIncludeTax, version],
      );
      if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

export interface SettingsInput {
  readonly name: string;
  readonly shortName: string | null;
  readonly currency: CurrencyCode;
  readonly locale: LocaleCode;
  readonly timezone: string;
  readonly dayEndsHour: DayEndsHour;
  readonly gramsPerOunce: GramsPerOunce;
  readonly accent: Accent;
}

/** Why the database refused the settings, in terms the page can explain. */
export type SettingsRefusal =
  | 'owner_only'
  | 'grams_fixed'
  | 'currency_fixed'
  | 'unknown_timezone'
  | 'stale'
  | 'logo_invalid'
  | 'needs_stock'
  | 'balance_open'
  | 'not_saved';

export class SettingsRefusedError extends Error {
  readonly reason: SettingsRefusal;

  constructor(reason: SettingsRefusal) {
    super(SETTINGS_REFUSAL_MESSAGES[reason]);
    this.name = 'SettingsRefusedError';
    this.reason = reason;
  }
}

export const SETTINGS_REFUSAL_MESSAGES: Record<SettingsRefusal, string> = {
  owner_only: 'Only the owner can change the business settings.',
  grams_fixed:
    'Grams per ounce cannot change now: sizes are already recorded in grams worked out from it.',
  currency_fixed:
    'The currency cannot change now: money is already recorded in it, and changing it would relabel every amount.',
  unknown_timezone: 'That timezone is not one this install knows. Choose one from the list.',
  stale:
    'Someone else changed the settings while you had them open, so nothing was saved. Reload the page to see their version, then make your change again.',
  logo_invalid: 'That file is not a PNG, JPEG or WebP image of 512 KB or less.',
  needs_stock: NEEDS_STOCK_MESSAGE,
  balance_open:
    'Money is still owed there, so it cannot be switched off yet. Settle or write off what is open first.',
  not_saved: 'Save the business settings once before choosing features.',
};

const REFUSAL_BY_CODE: Record<string, SettingsRefusal> = {
  SC023: 'owner_only',
  SC024: 'grams_fixed',
  SC025: 'currency_fixed',
  SC026: 'unknown_timezone',
  SC034: 'needs_stock',
  SC035: 'balance_open',
};

function refusalOf(error: unknown): SettingsRefusal | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? (REFUSAL_BY_CODE[code] ?? null) : null;
}

async function translated<T>(
  work: () => Promise<T>,
  extra: Record<string, SettingsRefusal> = {},
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const reason = refusalOf(error) ?? (typeof code === 'string' ? extra[code] : undefined);
    if (reason) throw new SettingsRefusedError(reason);
    throw error;
  }
}

/**
 * Saves the settings. `version` is the one the form was opened with: 0 when
 * there was no row yet. A form opened before someone else's save is refused,
 * so nobody overwrites a change they never saw.
 */
export async function saveBusinessSettings(
  principal: Principal,
  input: SettingsInput,
  version: number,
): Promise<BusinessSettings> {
  return translated(() =>
    withActor(principal, async (client) => {
      const values = [
        input.name,
        input.shortName,
        input.currency,
        input.locale,
        input.timezone,
        String(input.gramsPerOunce),
        input.accent,
        input.dayEndsHour,
      ];
      const result =
        version === 0
          ? await client.query(
              `INSERT INTO business_settings
                 (id, name, short_name, currency, locale, timezone, grams_per_ounce, accent,
                  day_ends_hour)
               VALUES (1, $1, $2, $3, $4, $5, $6::numeric, $7, $8)
               ON CONFLICT (id) DO NOTHING`,
              values,
            )
          : await client.query(
              `UPDATE business_settings
                  SET name = $1, short_name = $2, currency = $3, locale = $4, timezone = $5,
                      grams_per_ounce = $6::numeric, accent = $7, day_ends_hour = $8
                WHERE id = 1 AND version = $9`,
              [...values, version],
            );
      if (result.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

/**
 * Stores a new logo and makes it the business's. The settings must have been
 * saved once: a logo belongs to a named business.
 */
export async function replaceLogo(
  principal: Principal,
  logo: { readonly contentType: LogoType; readonly bytes: Buffer },
  version: number,
): Promise<BusinessSettings> {
  return translated(
    () =>
      withActor(principal, async (client) => {
        const inserted = await client.query<{ id: number }>(
          `INSERT INTO business_logos (content_type, image) VALUES ($1, $2) RETURNING id::int AS id`,
          [logo.contentType, logo.bytes],
        );
        const updated = await client.query(
          `UPDATE business_settings SET logo_id = $1 WHERE id = 1 AND version = $2`,
          [inserted.rows[0]!.id, version],
        );
        if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
        return readBusinessSettings(client);
      }),
    // The logo's own checks: its type, its size and its first bytes.
    { '23514': 'logo_invalid' },
  );
}

/** Stops showing a logo. The image stays stored, like everything else. */
export async function removeLogo(principal: Principal, version: number): Promise<BusinessSettings> {
  return translated(() =>
    withActor(principal, async (client) => {
      const updated = await client.query(
        `UPDATE business_settings SET logo_id = NULL WHERE id = 1 AND version = $1`,
        [version],
      );
      if (updated.rowCount !== 1) throw new SettingsRefusedError('stale');
      return readBusinessSettings(client);
    }),
  );
}

export interface StoredLogo {
  readonly contentType: LogoType;
  readonly bytes: Buffer;
  readonly sha256: string;
}

/** The current logo, if the business has one. */
export async function readCurrentLogo(): Promise<StoredLogo | null> {
  const { rows } = await getPool().query<{
    content_type: LogoType;
    image: Buffer;
    sha256: string;
  }>(
    `SELECT l.content_type, l.image, l.sha256
       FROM business_settings s JOIN business_logos l ON l.id = s.logo_id
      WHERE s.id = 1`,
  );
  const row = rows[0];
  return row ? { contentType: row.content_type, bytes: row.image, sha256: row.sha256 } : null;
}
