/**
 * Drizzle schema.
 *
 * The tables behind the ledger, reference lists, accounts and backups. Rules
 * that the database must guarantee regardless of how a row arrives — money as integer
 * cents, positive expenses, one non-voided revenue row per business day — are
 * expressed as constraints here rather than left to application code.
 *
 * Behaviour that cannot be expressed as a column or constraint (auditing,
 * version bumping, the hard-delete block, and closed-period enforcement) lives
 * in hand-written trigger migrations under drizzle/.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  customType,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// --- Enumerations ------------------------------------------------------------

export const appRole = pgEnum('app_role', ['member', 'admin', 'owner']);
export const appUserStatus = pgEnum('app_user_status', ['active', 'inactive']);
export const auditOperation = pgEnum('audit_operation', ['INSERT', 'UPDATE', 'DELETE']);
export const authEvent = pgEnum('auth_event', [
  'login_success',
  'login_failure',
  'logout',
  'locked_out',
  'password_set',
  'password_reset_issued',
  'session_revoked',
  // First-run setup.
  'setup_code_issued',
  'setup_code_failure',
  'setup_locked',
  'setup_completed',
  // Sign-in limits (migration 0019).
  'throttled',
  'lock_cleared',
  // Two-step sign-in (migration 0020).
  'two_step_enabled',
  'two_step_disabled',
  'two_step_failure',
  'recovery_code_used',
  // Emailed password reset (migration 0021).
  'password_reset_requested',
]);

// --- Shared column groups ----------------------------------------------------

/**
 * Event timestamps are TIMESTAMPTZ recorded in UTC, kept separate from the
 * business date so that a late-evening entry is never filed under the wrong
 * trading day.
 */
const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

/** Who touched the row. Set by the application; triggers copy it into the audit. */
const actors = {
  createdBy: uuid('created_by').references(() => appUsers.id),
  updatedBy: uuid('updated_by').references(() => appUsers.id),
};

/**
 * Business rows are never hard-deleted. Voiding retires a row while leaving it
 * and its audit history readable.
 */
const voiding = {
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidedBy: uuid('voided_by').references(() => appUsers.id),
  voidReason: text('void_reason'),
};

/** Optimistic concurrency. A trigger increments this on every update. */
const version = {
  version: integer('version').notNull().default(1),
};

/**
 * Idempotency.
 *
 * The form carries a key generated when it was rendered. A retried or
 * double-submitted request reuses the same key, so the second attempt resolves
 * to the row the first one created instead of adding a duplicate. Null is
 * allowed for rows written outside a form.
 */
const idempotency = {
  idempotencyKey: uuid('idempotency_key'),
};

// --- Identity and reference data ---------------------------------------------

/**
 * A shop of the business: a row the owner adds, renames and retires on the
 * Shops page. Never deleted. A retired shop keeps every entry
 * it has, which can still be corrected, but the database refuses new ones
 * (SC027), and the last shop still trading cannot be retired (SC028).
 */
export const shops = pgTable(
  'shops',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    /**
     * Which of the shop colours it wears, 1 to SHOP_TONES (lib/shops/tone.ts).
     * Kept on the row, so retiring or adding a shop never repaints the others.
     * Left out on insert, the database picks the first one no trading shop wears.
     */
    tone: smallint('tone').notNull(),
    /** When the shop stopped trading; null while it trades. */
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    retiredBy: uuid('retired_by').references((): AnyPgColumn => appUsers.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('shops_name_uq').on(sql`lower(${table.name})`),
    check(
      'shops_name',
      sql`${table.name} = btrim(${table.name}) and char_length(${table.name}) between 1 and 60`,
    ),
    check('shops_tone', sql`${table.tone} between 1 and 8`),
  ],
);

/** Raw bytes. Drizzle has no bytea builder; pg hands back a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * Every logo the owner has uploaded. Rows are only ever
 * added: replacing the logo adds a row and points the settings at it, and
 * removing it clears the pointer, so an old logo is never lost.
 *
 * Only PNG, JPEG and WebP, at most 512 KB, and the first bytes must say so: an
 * SVG can carry script, and a file's claimed type is only a claim.
 */
export const businessLogos = pgTable(
  'business_logos',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    contentType: text('content_type').notNull(),
    image: bytea('image').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => appUsers.id),
  },
  (table) => [
    check(
      'business_logos_content_type',
      sql`${table.contentType} in ('image/png', 'image/jpeg', 'image/webp')`,
    ),
    check('business_logos_size', sql`octet_length(${table.image}) between 1 and 524288`),
    check(
      'business_logos_signature',
      sql`(${table.contentType} = 'image/png' and substring(${table.image} from 1 for 8) = '\\x89504e470d0a1a0a'::bytea)
        or (${table.contentType} = 'image/jpeg' and substring(${table.image} from 1 for 3) = '\\xffd8ff'::bytea)
        or (${table.contentType} = 'image/webp' and substring(${table.image} from 1 for 4) = '\\x52494646'::bytea
            and substring(${table.image} from 9 for 4) = '\\x57454250'::bytea)`,
    ),
    check('business_logos_sha256', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * The business this install runs for: one row at most, which
 * the owner writes from the Settings page. A fresh install has none, and reads
 * fall back to the install's defaults (lib/settings/defaults.ts) until the
 * owner saves.
 *
 * Currency is one of the listed two-decimal currencies, because every amount
 * is stored in cents. Grams per ounce is the trade's 28 or the true 28.35.
 * Triggers keep currency fixed once money is recorded (SC025) and grams per
 * ounce fixed once weights are (SC024), refuse anyone but the owner (SC023),
 * and refuse a timezone the database does not know (SC026).
 */
export const businessSettings = pgTable(
  'business_settings',
  {
    id: smallint('id').primaryKey().default(1),
    name: text('name').notNull(),
    shortName: text('short_name'),
    currency: text('currency').notNull().default('USD'),
    locale: text('locale').notNull().default('en-US'),
    timezone: text('timezone').notNull(),
    gramsPerOunce: numeric('grams_per_ounce', { precision: 5, scale: 2 }).notNull().default('28'),
    accent: text('accent').notNull().default('sage'),
    logoId: bigint('logo_id', { mode: 'number' }).references(() => businessLogos.id),
    // The parts of the app the business uses. A feature
    // switched off keeps its history but takes no new entries (SC033).
    featurePacks: boolean('feature_packs').notNull().default(true),
    featureStock: boolean('feature_stock').notNull().default(true),
    featureCredit: boolean('feature_credit').notNull().default(true),
    featureLoans: boolean('feature_loans').notNull().default(true),
    /**
     * Invoice numbers (migration 0008): one series for the whole business,
     * every shop drawing from it. A new invoice takes the next number after
     * the highest issued, or the starting number if that is higher, written
     * after the prefix: INV-1001, INV-1002…
     */
    invoicePrefix: text('invoice_prefix').notNull().default('INV-'),
    invoiceStart: integer('invoice_start').notNull().default(1001),
    /**
     * Who the business is on an invoice it sends (migration 0013): the legal
     * name if it trades under another, its address, how to reach it, its tax
     * or registration number, how to pay it and a closing line. An invoice
     * keeps a copy as it was when issued, so a later change here never alters
     * one already sent.
     */
    legalName: text('legal_name'),
    address: text('address'),
    phone: text('phone'),
    email: text('email'),
    taxNumber: text('tax_number'),
    paymentInstructions: text('payment_instructions'),
    invoiceFooter: text('invoice_footer'),
    /** The sales tax a new invoice starts with (migration 0016); none if null. */
    defaultTaxRateId: bigint('default_tax_rate_id', { mode: 'number' }).references(
      (): AnyPgColumn => taxRates.id,
    ),
    /**
     * The hour the business's day ends (migration 0048): 0 is midnight. A
     * club open until 4am sets 6, so a night's takings stay on one day.
     */
    dayEndsHour: smallint('day_ends_hour').default(0).notNull(),
    /**
     * Whether a product sale's price already has its sales tax in it
     * (migration 0050), as shelf prices do where VAT or GST is charged. Off,
     * the tax is added on top, as US sales tax is. Invoices always add it.
     */
    pricesIncludeTax: boolean('prices_include_tax').notNull().default(false),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    check('business_settings_single_row', sql`${table.id} = 1`),
    check(
      'business_settings_name',
      sql`${table.name} = btrim(${table.name}) and char_length(${table.name}) between 1 and 80`,
    ),
    check(
      'business_settings_short_name',
      sql`${table.shortName} is null or (${table.shortName} = btrim(${table.shortName}) and char_length(${table.shortName}) between 1 and 24)`,
    ),
    check(
      'business_settings_currency',
      sql`${table.currency} in ('USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'MXN', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'ZAR', 'SGD', 'HKD', 'INR', 'BRL', 'PHP', 'THB', 'JMD', 'TTD', 'BSD', 'XCD')`,
    ),
    check(
      'business_settings_locale',
      sql`${table.locale} ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'`,
    ),
    check('business_settings_grams_per_ounce', sql`${table.gramsPerOunce} in (28, 28.35)`),
    check('business_settings_day_ends_hour', sql`${table.dayEndsHour} between 0 and 11`),
    check(
      'business_settings_invoice_prefix',
      sql`${table.invoicePrefix} = btrim(${table.invoicePrefix}) and char_length(${table.invoicePrefix}) <= 12`,
    ),
    check('business_settings_invoice_start', sql`${table.invoiceStart} between 1 and 999999999`),
    check(
      'business_settings_legal_name',
      sql`${table.legalName} is null or (${table.legalName} = btrim(${table.legalName}) and char_length(${table.legalName}) between 1 and 120)`,
    ),
    check(
      'business_settings_address',
      sql`${table.address} is null or (${table.address} = btrim(${table.address}) and char_length(${table.address}) between 1 and 400)`,
    ),
    check(
      'business_settings_phone',
      sql`${table.phone} is null or (${table.phone} = btrim(${table.phone}) and char_length(${table.phone}) between 1 and 40)`,
    ),
    check(
      'business_settings_email',
      sql`${table.email} is null or (char_length(${table.email}) <= 120 and ${table.email} ~ '^[^@\\s]+@[^@\\s]+$')`,
    ),
    check(
      'business_settings_tax_number',
      sql`${table.taxNumber} is null or (${table.taxNumber} = btrim(${table.taxNumber}) and char_length(${table.taxNumber}) between 1 and 40)`,
    ),
    check(
      'business_settings_payment_instructions',
      sql`${table.paymentInstructions} is null or (${table.paymentInstructions} = btrim(${table.paymentInstructions}) and char_length(${table.paymentInstructions}) between 1 and 1000)`,
    ),
    check(
      'business_settings_invoice_footer',
      sql`${table.invoiceFooter} is null or (${table.invoiceFooter} = btrim(${table.invoiceFooter}) and char_length(${table.invoiceFooter}) between 1 and 500)`,
    ),
    check(
      'business_settings_accent',
      sql`${table.accent} in ('sage', 'slate', 'plum', 'ochre', 'brick', 'teal')`,
    ),
  ],
);

/**
 * The one-time code that opens first-run setup at /welcome.
 *
 * One row at most. `npm run setup -- code` writes it as the schema owner while
 * the install has no accounts; only the code's SHA-256 is kept, so a database
 * read or a restored backup yields nothing anyone can type. The application
 * role cannot read or write it: it asks the database's setup functions, which
 * count wrong tries and lock the page after five.
 */
export const setupCode = pgTable(
  'setup_code',
  {
    id: smallint('id').primaryKey().default(1),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    failedCount: integer('failed_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    usedAt: timestamp('used_at', { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    check('setup_code_single_row', sql`${table.id} = 1`),
    check('setup_code_failed_count', sql`${table.failedCount} between 0 and 4`),
  ],
);

export const appUsers = pgTable(
  'app_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    displayName: text('display_name'),
    role: appRole('role').notNull().default('member'),
    status: appUserStatus('status').notNull().default('active'),

    /**
     * scrypt hash in a self-describing format, so the work factor can be raised
     * later without invalidating existing credentials. Null until the user
     * completes setup.
     */
    passwordHash: text('password_hash'),
    passwordUpdatedAt: timestamp('password_updated_at', { withTimezone: true }),
    mustChangePassword: boolean('must_change_password').notNull().default(false),

    /** Throttling state. Held here so a lockout survives a process restart. */
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),

    /**
     * One-time setup or reset link. Stored hashed so the database, and any
     * backup of it, never contains a usable token.
     */
    setupTokenHash: text('setup_token_hash'),
    setupTokenExpiresAt: timestamp('setup_token_expires_at', { withTimezone: true }),

    /**
     * Works in every shop, including shops added later (migration 0018). The
     * owner always does, whatever this says. Anyone else without it works only
     * in the shops user_shops gives them. True for accounts that existed before
     * and for those made from the command line; an account added on the
     * Accounts page starts without it and is given its shops at once
     * (admin_create_user). Changed only by admin_set_user_shops.
     */
    allShops: boolean('all_shops').notNull().default(true),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('app_users_email_key').on(sql`lower(${table.email})`),
    check('app_users_failed_login_non_negative', sql`${table.failedLoginCount} >= 0`),
    check(
      'app_users_text_len',
      sql`char_length(${table.email}) <= 320 and (${table.displayName} is null or char_length(${table.displayName}) <= 120)`,
    ),
  ],
);

/**
 * Server-side sessions.
 *
 * Authentication happens entirely on this machine, so a session is a row rather
 * than a signed token. That makes revocation immediate: deactivating a user or
 * revoking a session takes effect on their next request instead of whenever a
 * token would have expired.
 *
 * The cookie carries a random opaque token; only its SHA-256 hash is stored, so
 * neither a database read nor a backup yields a usable session.
 */
/**
 * The shops an account works in, when it does not work in all of them
 * (migration 0018). A row is never deleted: access is ended with a date, so
 * who could work where, and when, stays on record. At most one open row per
 * account and shop. Written only by admin_set_user_shops, the owner's.
 */
export const userShops = pgTable(
  'user_shops',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    grantedBy: uuid('granted_by').references(() => appUsers.id),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: uuid('ended_by').references(() => appUsers.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('user_shops_open_uq')
      .on(table.userId, table.shopId)
      .where(sql`${table.endedAt} is null`),
    index('user_shops_shop_idx').on(table.shopId),
    check(
      'user_shops_ended_after_granted',
      sql`${table.endedAt} is null or ${table.endedAt} >= ${table.grantedAt}`,
    ),
  ],
);

/**
 * An authenticator app an account has set up for two-step sign-in (migration
 * 0020). At most one in use per account; replacing or turning it off ends the
 * row rather than deleting it. `confirmed_at` is set when the first code typed
 * from the app proves it holds the secret; until then the row is a set-up in
 * progress and signs nobody in. The secret never reaches the audit trail.
 */
export const twoStepSecrets = pgTable(
  'two_step_secrets',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id),
    secret: text('secret').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    /** The newest 30-second step accepted, so no code is accepted twice. */
    lastUsedStep: bigint('last_used_step', { mode: 'number' }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedReason: text('ended_reason'),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('two_step_secrets_open_uq')
      .on(table.userId)
      .where(sql`${table.endedAt} is null`),
    check('two_step_secrets_secret_len', sql`length(${table.secret}) between 16 and 128`),
  ],
);

/**
 * One-time recovery codes for when the authenticator app is lost. Only their
 * hashes are stored, and a used code is marked, never removed.
 */
export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id),
    secretId: bigint('secret_id', { mode: 'number' })
      .notNull()
      .references(() => twoStepSecrets.id),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('recovery_codes_code_hash_uq').on(table.codeHash),
    index('recovery_codes_user_idx').on(table.userId),
  ],
);

/**
 * A sign-in that has passed its password and waits for its second step. The
 * browser holds a token for it in a short-lived cookie; only the hash is here.
 * Becomes a session only through the code or a recovery code, once.
 */
export const signInChallenges = pgTable(
  'sign_in_challenges',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id),
    shopId: bigint('shop_id', { mode: 'number' }).references(() => shops.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    failures: integer('failures').notNull().default(0),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sign_in_challenges_token_hash_uq').on(table.tokenHash),
    check('sign_in_challenges_failures_range', sql`${table.failures} between 0 and 5`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Sliding expiry, extended while the session is in use. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Hard ceiling the sliding expiry can never push past. */
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    /**
     * The shop this session is working in, chosen from the switcher. Null until
     * one is chosen, which means the first shop. Kept on the session rather
     * than the account, so switching shop on a phone does not move the
     * computer at the counter.
     */
    shopId: bigint('shop_id', { mode: 'number' }).references(() => shops.id),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    /**
     * When this session proved its account's second step. The database refuses
     * a session without it for an account that has two-step sign-in (SC053).
     */
    secondStepAt: timestamp('second_step_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_uq').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expiry_idx').on(table.expiresAt),
    check('sessions_expiry_ordering', sql`${table.expiresAt} <= ${table.absoluteExpiresAt}`),
  ],
);

/**
 * Authentication events.
 *
 * Covers the login auditing the plan requires in Phase 7. Kept separate from
 * revenue_audit because it records attempts against addresses that may not
 * correspond to a user at all, so it cannot carry a foreign key.
 */
export const authEvents = pgTable(
  'auth_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id').references(() => appUsers.id),
    /** The address that was tried, recorded even when no such user exists. */
    emailAttempted: text('email_attempted'),
    event: authEvent('event').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    detail: text('detail'),
  },
  (table) => [
    index('auth_events_user_idx').on(table.userId),
    index('auth_events_time_idx').on(table.occurredAt),
    // Sign-in limits count recent failures per address and per account.
    index('auth_events_ip_time_idx').on(table.ipAddress, table.occurredAt),
    index('auth_events_user_time_idx').on(table.userId, table.occurredAt),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    /** Casefolded key so `Utilities` and `utilities` resolve to one category. */
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    /**
     * The row this one was merged into, if any. A merged name keeps its key, so
     * this is how entering it again reaches the row that absorbed it.
     */
    mergedInto: bigint('merged_into', { mode: 'number' }).references(
      (): AnyPgColumn => expenseCategories.id,
    ),
    sortOrder: integer('sort_order').notNull().default(0),
    /**
     * An expense in this category is pay, and names the person paid. A flag
     * rather than a match on the name, so renaming the category keeps the
     * rule. The owner sets it, at first-run setup or on the Lists page, and it
     * is fixed once the category has an expense (migration 0022: SC055,
     * SC056).
     */
    paysStaff: boolean('pays_staff').notNull().default(false),
    /**
     * An expense here bought stock to sell, so profit and loss counts it in
     * the cost of goods sold rather than with the running costs. The owner
     * sets it on the Lists page, and may change it at any time: it only
     * decides where past expenses are shown (migration 0031: SC069).
     */
    buysStock: boolean('buys_stock').notNull().default(false),
    /**
     * An expense here is money out that is not a cost of the business: what
     * the owner draws, tax paid over, a loan repaid, equipment bought. It
     * stays in the expenses, as money that went out, and profit and loss
     * leaves it out of the costs and lists it under the result. The owner
     * sets it on the Lists page and may change it at any time: it only
     * decides where past expenses are shown (migration 0042: SC085).
     */
    outsideProfit: boolean('outside_profit').notNull().default(false),
    /**
     * A category the app itself files into, found by this flag rather than by
     * its name, so the owner may rename it. The one in use is
     * 'bad_debt', where a written-off loan's loss goes. Fixed once set (SC030).
     */
    systemKey: text('system_key'),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('expense_categories_key_uq').on(table.normalizedKey),
    uniqueIndex('expense_categories_system_key_uq').on(table.systemKey),
    check('expense_categories_system_key', sql`${table.systemKey} in ('bad_debt')`),
    check('expense_categories_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check(
      'expense_categories_stock_not_pay',
      sql`not (${table.buysStock} and (${table.paysStaff} or ${table.systemKey} is not null))`,
    ),
    check(
      'expense_categories_outside_profit_alone',
      sql`not (${table.outsideProfit} and (${table.buysStock} or ${table.paysStaff} or ${table.systemKey} is not null))`,
    ),
    check('expense_categories_text_len', sql`char_length(${table.name}) <= 200`),
  ],
);

/**
 * The names products are sold under, shown as "Name" in the app. With the
 * brand and product type, a name says which product something is. One list
 * for every product type, so the same name can be sold as two types.
 */
export const varieties = pgTable(
  'varieties',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    canonicalName: text('canonical_name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    mergedInto: bigint('merged_into', { mode: 'number' }).references(
      (): AnyPgColumn => varieties.id,
    ),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('varieties_key_uq').on(table.normalizedKey),
    check('varieties_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check('varieties_text_len', sql`char_length(${table.canonicalName}) <= 200`),
  ],
);

/**
 * Suppliers that packs are received from.
 *
 * Like product names, these accrue as product arrives rather than being curated in
 * advance: a new brand appearing is ordinary, unlike a new expense category.
 */
export const brands = pgTable(
  'brands',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    mergedInto: bigint('merged_into', { mode: 'number' }).references((): AnyPgColumn => brands.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('brands_key_uq').on(table.normalizedKey),
    check('brands_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check('brands_text_len', sql`char_length(${table.name}) <= 200`),
  ],
);

/**
 * The people salary is paid to (migration 0032). One list for every shop,
 * because a person may be paid by more than one. Chosen on a salary expense instead of
 * typed into its notes, so a person is one name and their pay can be added up.
 *
 * Who was paid what is the owner's to see: the list itself is names only, and
 * every place that shows an expense's person checks pay:read.
 */
export const staff = pgTable(
  'staff',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    mergedInto: bigint('merged_into', { mode: 'number' }).references((): AnyPgColumn => staff.id),
    /**
     * What the person is usually paid each cycle, and how often (migration
     * 0023). The owner's to set and to see (SC057); they describe what is
     * expected and change no expense. All optional: someone paid now and then
     * has no usual amount.
     */
    payCents: bigint('pay_cents', { mode: 'number' }),
    payCycle: text('pay_cycle'),
    /**
     * How `pay_cents` is meant (migration 0026): a fixed amount each time
     * they are paid, or a rate for each day or hour worked.
     */
    payBasis: text('pay_basis').notNull().default('fixed'),
    /** The first and last day the person works for the business, if known. */
    startedOn: date('started_on'),
    endedOn: date('ended_on'),
    /**
     * Works in every shop, including ones added later. True for everyone who
     * was on the list before staff were kept to shops (migration 0023); a
     * person added since works in the shops named in staff_shops.
     */
    allShops: boolean('all_shops').notNull().default(false),
    /**
     * The person's own sign-in account, when they have one and the owner has
     * said which. Optional: many people who are paid never sign in.
     */
    userId: uuid('user_id').references(() => appUsers.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('staff_key_uq').on(table.normalizedKey),
    uniqueIndex('staff_user_uq').on(table.userId),
    check('staff_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check('staff_pay_positive', sql`${table.payCents} > 0`),
    check(
      'staff_pay_cycle',
      sql`${table.payCycle} in ('daily', 'weekly', 'fortnightly', 'monthly', 'irregular')`,
    ),
    check('staff_pay_basis', sql`${table.payBasis} in ('fixed', 'day', 'hour')`),
    check('staff_ended_after_started', sql`${table.endedOn} >= ${table.startedOn}`),
    check('staff_text_len', sql`char_length(${table.name}) <= 200`),
    check('staff_money_max', sql`(${table.payCents} is null or ${table.payCents} <= 100000000000)`),
  ],
);

/**
 * The shops a staff member works in (migration 0023). A salary expense in a
 * shop names only someone who works there (SC058), and a shop's lists show
 * only its own people. Switched off rather than deleted when someone stops
 * working at a shop: the app's role cannot delete. A row goes with its person
 * or shop only if the schema owner removes one, which only test cleanup does.
 */
export const staffShops = pgTable(
  'staff_shops',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    staffId: bigint('staff_id', { mode: 'number' })
      .notNull()
      .references(() => staff.id, { onDelete: 'cascade' }),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('staff_shops_pair_uq').on(table.staffId, table.shopId),
    index('staff_shops_shop_idx').on(table.shopId),
  ],
);

/**
 * Who an expense other than salary is paid to (migration 0033): a farm for a
 * tab, the landlord for rent, a driver for transportation. One list for every
 * shop, like staff. Unlike staff, who was paid is not private: anyone who sees
 * expenses sees the payee.
 */
export const payees = pgTable(
  'payees',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    mergedInto: bigint('merged_into', { mode: 'number' }).references((): AnyPgColumn => payees.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('payees_key_uq').on(table.normalizedKey),
    check('payees_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check('payees_text_len', sql`char_length(${table.name}) <= 200`),
  ],
);

/**
 * Which expense categories a payee is paid under (migration 0033), so a rent
 * expense offers the landlord and not a farm. A tag is switched off rather than
 * deleted: the application never deletes, and the audit trail keeps each change.
 */
export const payeeCategories = pgTable(
  'payee_categories',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    payeeId: bigint('payee_id', { mode: 'number' })
      .notNull()
      .references(() => payees.id),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => expenseCategories.id),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('payee_categories_pair_uq').on(table.payeeId, table.categoryId),
    index('payee_categories_category_idx').on(table.categoryId),
  ],
);

// --- Business data -----------------------------------------------------------

/** Counter revenue: the day's counted money total. One row per business day. */
export const dailyRevenue = pgTable(
  'daily_revenue',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('daily_revenue_amount_non_negative', sql`${table.amountCents} >= 0`),
    // Partial, so a voided entry can be replaced without losing its history.
    uniqueIndex('daily_revenue_shop_date_uq')
      .on(table.shopId, table.businessDate)
      .where(sql`${table.voidedAt} is null`),
    index('daily_revenue_date_idx').on(table.businessDate),
    // What a day's line amounts point at, pinning their shop and date to the day's.
    uniqueIndex('daily_revenue_id_shop_date_uq').on(table.id, table.shopId, table.businessDate),
    uniqueIndex('daily_revenue_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'daily_revenue_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'daily_revenue_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000)`,
    ),
  ],
);

/**
 * The kinds of counter sales a shop counts separately at close.
 *
 * A shop may count, say, Window and Floor apart, and its day's counter figure
 * is then their sum; a shop with no lines counts one figure. Kept per shop as
 * rows, not as columns, so a shop that starts counting another kind needs a
 * row rather than a release. A fresh install has none.
 */
export const revenueLines = pgTable(
  'revenue_lines',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    /**
     * The sales tax in this line's takings (migration 0046). Takings are
     * typed as taken, tax included; each day's entry keeps the rate it was
     * taken under, so changing this changes later days only. Null: none.
     */
    taxRateId: bigint('tax_rate_id', { mode: 'number' }).references((): AnyPgColumn => taxRates.id),
    /**
     * Takings held for others, such as tips for staff (migration 0053): in
     * the till but not the business's revenue. Each day's entry keeps what
     * its line was when first written. Such a line carries no sales tax.
     */
    heldForOthers: boolean('held_for_others').notNull().default(false),
    ...version,
    ...timestamps,
  },
  (table) => [
    check(
      'revenue_lines_held_untaxed',
      sql`not (${table.heldForOthers} and ${table.taxRateId} is not null)`,
    ),
    uniqueIndex('revenue_lines_shop_key_uq').on(table.shopId, table.normalizedKey),
    // What a day's line amounts point at, so a line from another shop is refused.
    uniqueIndex('revenue_lines_shop_id_uq').on(table.shopId, table.id),
    check('revenue_lines_text_len', sql`char_length(${table.name}) <= 60`),
  ],
);

/**
 * One line's share of a day's counter revenue.
 *
 * The day keeps its single counter figure in daily_revenue, which is what
 * every total, report and closed-day rule already reads; these rows say how
 * that figure splits. The database holds the two together: the amounts add up
 * to the day's figure (checked at commit), the shop and date are the day's own
 * (composite foreign key), and the closed-period, audit, version and no-delete
 * rules apply to these rows exactly as to the day's.
 */
export const counterRevenueLines = pgTable(
  'counter_revenue_lines',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    dailyRevenueId: bigint('daily_revenue_id', { mode: 'number' }).notNull(),
    lineId: bigint('line_id', { mode: 'number' }).notNull(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    /** The takings as typed, with any sales tax in them. */
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /**
     * The sales tax in the takings (migration 0046): the line's rate when
     * the entry was first written, set by the database and kept from then
     * on, and the part of the takings that is tax at that rate. Revenue is
     * the takings less this (the counter_revenue view).
     */
    taxName: text('tax_name'),
    taxPercent: numeric('tax_percent', { precision: 6, scale: 3 }).notNull().default('0'),
    taxCents: bigint('tax_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`round(amount_cents::numeric * tax_percent / (100 + tax_percent))::bigint`,
    ),
    /**
     * Held for others, such as tips (migration 0053): copied from the line
     * when the entry was first written and kept. Held takings are not
     * revenue; `revenue_cents` is what of the takings is.
     */
    held: boolean('held').notNull().default(false),
    heldCents: bigint('held_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`CASE WHEN held THEN amount_cents ELSE 0 END`,
    ),
    revenueCents: bigint('revenue_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`CASE WHEN held THEN 0 ELSE amount_cents - round(amount_cents::numeric * tax_percent / (100 + tax_percent))::bigint END`,
    ),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    check('counter_revenue_lines_amount_non_negative', sql`${table.amountCents} >= 0`),
    check(
      'counter_revenue_lines_tax',
      sql`${table.taxPercent} >= 0 and ${table.taxPercent} <= 100 and (${table.taxName} is null) = (${table.taxPercent} = 0)`,
    ),
    check(
      'counter_revenue_lines_held_untaxed',
      sql`not (${table.held} and ${table.taxPercent} <> 0)`,
    ),
    uniqueIndex('counter_revenue_lines_day_line_uq').on(table.dailyRevenueId, table.lineId),
    index('counter_revenue_lines_date_idx').on(table.businessDate),
    foreignKey({
      name: 'counter_revenue_lines_day_fk',
      columns: [table.dailyRevenueId, table.shopId, table.businessDate],
      foreignColumns: [dailyRevenue.id, dailyRevenue.shopId, dailyRevenue.businessDate],
    }),
    foreignKey({
      name: 'counter_revenue_lines_line_fk',
      columns: [table.shopId, table.lineId],
      foreignColumns: [revenueLines.shopId, revenueLines.id],
    }),
  ],
);

/** Categorized outgoings. Many rows per business day. */
export const expenses = pgTable(
  'expenses',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => expenseCategories.id),
    notes: text('notes'),
    /**
     * Set on the bad debt a written-off cash loan leaves behind (migration
     * 0031). Such a row belongs to the loan: it is written with the write-off
     * and cannot be corrected or voided on its own.
     */
    cashLoanId: bigint('cash_loan_id', { mode: 'number' }).references(
      (): AnyPgColumn => cashLoans.id,
    ),
    /**
     * Who a salary expense paid (migration 0032). Required on a new one in a
     * category that pays staff, refused on any other, and never taken away
     * once given. Older salary rows have none until the owner corrects them.
     */
    staffId: bigint('staff_id', { mode: 'number' }).references((): AnyPgColumn => staff.id),
    /**
     * Who any other expense paid (migration 0033), from the payees tagged for
     * its category. Required on a new one, except a loan's bad debt; refused
     * on salary; never taken away once given.
     */
    payeeId: bigint('payee_id', { mode: 'number' }).references((): AnyPgColumn => payees.id),
    /**
     * What kind of pay a salary expense was (migration 0024): the person's
     * regular pay or a bonus. Empty on salary recorded before then, or from
     * the expense forms, which counts as regular pay. Only on an expense
     * that names a staff member.
     */
    payKind: text('pay_kind'),
    /**
     * The days the pay was for (migration 0024), both or neither. The Pay
     * page works out who is due next from the last day paid for.
     */
    payPeriodStart: date('pay_period_start', { mode: 'string' }),
    payPeriodEnd: date('pay_period_end', { mode: 'string' }),
    /**
     * How much of the person's outstanding advances this pay settled
     * (migration 0025): taken off what they were due, so `amount_cents` is
     * what was paid after it. Never on an advance itself, and never more
     * than the person owes (SC059).
     */
    advanceSettledCents: bigint('advance_settled_cents', { mode: 'number' }),
    /**
     * For pay worked out from a rate (migration 0026): how many days or hours
     * it was for, which of the two, and the rate at the time, so the entry
     * still reads right after the person's rate changes. All three or none.
     * The amount is what was paid, and need not be their product.
     */
    payUnits: numeric('pay_units', { precision: 7, scale: 2 }),
    payUnit: text('pay_unit'),
    payRateCents: bigint('pay_rate_cents', { mode: 'number' }),
    /**
     * The supplier bill this expense paid, in part or in full (migration
     * 0032). Its category and payee are the bill's; it is dated on or after
     * the bill, and a bill's payments never come to more than the bill.
     * Fixed once written.
     */
    billId: bigint('bill_id', { mode: 'number' }).references((): AnyPgColumn => supplierBills.id),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    // The owner confirmed expenses are always positive, so a zero or negative
    // value is a data error rather than a credit.
    check('expenses_amount_positive', sql`${table.amountCents} > 0`),
    check('expenses_pay_kind', sql`${table.payKind} in ('regular', 'bonus', 'advance')`),
    check(
      'expenses_pay_units',
      sql`num_nulls(${table.payUnits}, ${table.payUnit}, ${table.payRateCents}) = 3 or (num_nulls(${table.payUnits}, ${table.payUnit}, ${table.payRateCents}, ${table.staffId}) = 0 and ${table.payUnits} > 0 and ${table.payUnit} in ('day', 'hour') and ${table.payRateCents} > 0)`,
    ),
    check(
      'expenses_advance_settled',
      sql`${table.advanceSettledCents} is null or (${table.advanceSettledCents} > 0 and ${table.payKind} in ('regular', 'bonus'))`,
    ),
    check(
      'expenses_pay_needs_staff',
      sql`${table.staffId} is not null or (${table.payKind} is null and ${table.payPeriodStart} is null and ${table.payPeriodEnd} is null)`,
    ),
    check(
      'expenses_pay_period',
      sql`(${table.payPeriodStart} is null) = (${table.payPeriodEnd} is null) and ${table.payPeriodEnd} >= ${table.payPeriodStart}`,
    ),
    // One bad debt per loan: a loan is written off once.
    uniqueIndex('expenses_cash_loan_uq')
      .on(table.cashLoanId)
      .where(sql`${table.cashLoanId} is not null`),
    index('expenses_date_idx').on(table.businessDate),
    index('expenses_category_idx').on(table.categoryId),
    index('expenses_staff_idx').on(table.staffId),
    index('expenses_payee_idx').on(table.payeeId),
    index('expenses_bill_idx').on(table.billId),
    uniqueIndex('expenses_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'expenses_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'expenses_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000) and (${table.advanceSettledCents} is null or ${table.advanceSettledCents} <= 100000000000) and (${table.payRateCents} is null or ${table.payRateCents} <= 100000000000)`,
    ),
  ],
);

/**
 * A bill from a supplier, to be paid later (migration 0032): what is owed,
 * to whom, for what (the expense category its payments are filed under) and
 * by when. Paying it records an expense on the day the money went out, so the
 * books, reports and profit and loss count it then; until then it is owed.
 * A bill with payments cannot be voided, nor made smaller than what was paid.
 */
export const supplierBills = pgTable(
  'supplier_bills',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    /** The day on the bill. */
    businessDate: date('business_date').notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    payeeId: bigint('payee_id', { mode: 'number' })
      .notNull()
      .references(() => payees.id),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => expenseCategories.id),
    /** The supplier's own number for the bill, if it has one. */
    reference: text('reference'),
    /**
     * The repeating bill it was added from, and which of its periods
     * (migration 0033). A bill from a schedule is dated its period, and one
     * period has at most one live bill.
     */
    scheduleId: bigint('schedule_id', { mode: 'number' }).references(
      (): AnyPgColumn => billSchedules.id,
    ),
    periodDate: date('period_date', { mode: 'string' }),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('supplier_bills_amount', sql`${table.amountCents} > 0`),
    check('supplier_bills_due', sql`${table.dueDate} >= ${table.businessDate}`),
    check(
      'supplier_bills_reference',
      sql`${table.reference} is null or (${table.reference} = btrim(${table.reference}) and char_length(${table.reference}) between 1 and 60)`,
    ),
    index('supplier_bills_shop_due_idx').on(table.shopId, table.dueDate),
    index('supplier_bills_payee_idx').on(table.payeeId),
    index('supplier_bills_category_idx').on(table.categoryId),
    uniqueIndex('supplier_bills_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'supplier_bills_period',
      sql`(${table.scheduleId} is null and ${table.periodDate} is null) or (${table.scheduleId} is not null and ${table.periodDate} = ${table.businessDate})`,
    ),
    uniqueIndex('supplier_bills_period_uq')
      .on(table.scheduleId, table.periodDate)
      .where(sql`${table.scheduleId} is not null and ${table.voidedAt} is null`),
    check(
      'supplier_bills_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'supplier_bills_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000)`,
    ),
  ],
);

/**
 * Money that came in and is not revenue (migration 0044): what the owner put
 * into the business, money it borrowed, a refund from a supplier, or anything
 * else that is not a sale. Until this table every amount in was a sale.
 *
 * A supplier's refund names the supplier and the expense category the
 * money was first spent under, and profit and loss takes it off that
 * category. The other kinds are in no figure of profit and loss and are
 * listed under the result. A row is fixed once written: a wrong one is
 * voided, with a reason, and entered again (SC090).
 */
export const moneyIn = pgTable(
  'money_in',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    /** 'capital', 'borrowed', 'refund' or 'other'. */
    kind: text('kind').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    /** A refund's supplier and the category it was spent under; null otherwise. */
    payeeId: bigint('payee_id', { mode: 'number' }).references(() => payees.id),
    categoryId: bigint('category_id', { mode: 'number' }).references(() => expenseCategories.id),
    /** Who it came from or what it was, in the recorder's words. */
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check(
      'money_in_kind',
      sql`${table.kind} in ('capital', 'borrowed', 'refund', 'other', 'income')`,
    ),
    check(
      'money_in_amount',
      sql`${table.amountCents} > 0 and ${table.amountCents} <= 100000000000`,
    ),
    check(
      'money_in_refund',
      sql`(${table.kind} = 'refund') = (${table.categoryId} is not null) and (${table.kind} = 'refund') = (${table.payeeId} is not null)`,
    ),
    check(
      'money_in_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    index('money_in_shop_date_idx').on(table.shopId, table.businessDate),
    index('money_in_category_idx').on(table.categoryId),
    index('money_in_payee_idx').on(table.payeeId),
    uniqueIndex('money_in_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

/**
 * A day's till check (migration 0047): the cash the till started with, the
 * cash taken, the cash paid out of it, and the cash counted at the end. What
 * should be there and how far the count is over or short are worked out
 * here, so no reader does the sum its own way.
 *
 * It measures the till and is in no figure of revenue or profit. A shop has
 * one standing check a day. A row is fixed once written: a wrong one is
 * voided, with a reason, and counted again (SC091).
 */
export const tillChecks = pgTable(
  'till_checks',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    /** Cash in the till before the day's trade. */
    floatCents: bigint('float_cents', { mode: 'number' }).notNull().default(0),
    /** Cash taken over the day. */
    cashInCents: bigint('cash_in_cents', { mode: 'number' }).notNull(),
    /** Cash paid out of the till over the day. */
    cashOutCents: bigint('cash_out_cents', { mode: 'number' }).notNull().default(0),
    /** Cash counted in the till at the end of the day. */
    countedCents: bigint('counted_cents', { mode: 'number' }).notNull(),
    expectedCents: bigint('expected_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`float_cents + cash_in_cents - cash_out_cents`,
    ),
    /** Over when positive, short when negative. */
    differenceCents: bigint('difference_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`counted_cents - (float_cents + cash_in_cents - cash_out_cents)`,
    ),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check(
      'till_checks_amounts',
      sql`${table.floatCents} between 0 and 100000000000 and ${table.cashInCents} between 0 and 100000000000 and ${table.cashOutCents} between 0 and 100000000000 and ${table.countedCents} between 0 and 100000000000`,
    ),
    check(
      'till_checks_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    uniqueIndex('till_checks_day_uq')
      .on(table.shopId, table.businessDate)
      .where(sql`${table.voidedAt} is null`),
    index('till_checks_shop_date_idx').on(table.shopId, table.businessDate),
    uniqueIndex('till_checks_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

/**
 * A bill that comes round again (migration 0033): rent, a utility, a
 * subscription or a supplier's regular charge. Nothing is owed until someone
 * adds a period's bill from the Bills page, which lists each period as it
 * comes due. The amount is the usual one, or null when it varies and is typed
 * in each time. Set up and changed by an administrator or the owner; changes
 * apply to bills added from then on.
 */
export const billSchedules = pgTable(
  'bill_schedules',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    payeeId: bigint('payee_id', { mode: 'number' })
      .notNull()
      .references(() => payees.id),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => expenseCategories.id),
    /** weekly, fortnightly, monthly, quarterly or yearly. */
    cycle: text('cycle').notNull(),
    /**
     * The first bill's date. Later ones fall a whole cycle on; a month without
     * its day takes its last day. Fixed once a period is added or skipped.
     */
    firstDate: date('first_date', { mode: 'string' }).notNull(),
    /** The last day a bill may fall on, if it stops. */
    endsOn: date('ends_on', { mode: 'string' }),
    /** How many days after its date each bill is due. */
    dueDays: integer('due_days').notNull().default(0),
    /** The usual amount, or null when it varies and is typed in each time. */
    amountCents: bigint('amount_cents', { mode: 'number' }),
    /** Taken by direct debit or card: adding a period records its payment too. */
    paidAutomatically: boolean('paid_automatically').notNull().default(false),
    /** Paused since this business day; its periods from then are not listed. */
    pausedOn: date('paused_on', { mode: 'string' }),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
  },
  (table) => [
    check(
      'bill_schedules_cycle',
      sql`${table.cycle} in ('weekly', 'fortnightly', 'monthly', 'quarterly', 'yearly')`,
    ),
    check('bill_schedules_amount', sql`${table.amountCents} is null or ${table.amountCents} > 0`),
    check('bill_schedules_due_days', sql`${table.dueDays} between 0 and 365`),
    check(
      'bill_schedules_ends',
      sql`${table.endsOn} is null or ${table.endsOn} >= ${table.firstDate}`,
    ),
    check(
      'bill_schedules_automatic',
      sql`not ${table.paidAutomatically} or ${table.amountCents} is not null`,
    ),
    index('bill_schedules_shop_idx').on(table.shopId),
    index('bill_schedules_payee_idx').on(table.payeeId),
    index('bill_schedules_category_idx').on(table.categoryId),
    uniqueIndex('bill_schedules_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'bill_schedules_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000)`,
    ),
    check(
      'bill_schedules_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000)`,
    ),
  ],
);

/**
 * A period of a repeating bill that was passed over (migration 0033), with
 * why: a month the rent was waived, or the weeks a schedule was paused. A
 * skipped period is not listed as due, and takes no bill.
 */
export const billScheduleSkips = pgTable(
  'bill_schedule_skips',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    scheduleId: bigint('schedule_id', { mode: 'number' })
      .notNull()
      .references(() => billSchedules.id),
    periodDate: date('period_date', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => appUsers.id),
    /**
     * A skip made by mistake is voided, never deleted (migration 0041): the
     * period is then listed as due again. An administrator's or the owner's.
     */
    ...voiding,
  },
  (table) => [
    check(
      'bill_schedule_skips_reason',
      sql`${table.reason} = btrim(${table.reason}) and char_length(${table.reason}) between 1 and 200`,
    ),
    check(
      'bill_schedule_skips_void',
      sql`(${table.voidedAt} is null) = (${table.voidReason} is null) and (${table.voidReason} is null or (${table.voidReason} = btrim(${table.voidReason}) and char_length(${table.voidReason}) between 1 and 500))`,
    ),
    uniqueIndex('bill_schedule_skips_period_uq')
      .on(table.scheduleId, table.periodDate)
      .where(sql`${table.voidedAt} is null`),
  ],
);

/**
 * What kind of thing a product is, and how it is measured.
 *
 * Every type is the owner's to create; none is seeded. `unit_kind` says
 * whether its products are sold by weight, in grams, by volume, in
 * millilitres (migration 0052), or by count, in units, and is fixed once a product uses the type (SC021): changing it would turn
 * every gram of stock into a unit or the other way round.
 */
export const productTypes = pgTable(
  'product_types',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    unitKind: text('unit_kind').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
    ...actors,
    /**
     * A weight type's units (migration 0005): the one its amounts are shown
     * and typed in, and the one its cost is per. Stock stays in grams. Null
     * for a count type; a weight type given none is grams costed per pound,
     * as every weight type was before. Fixed once a product uses the type
     * (SC021).
     */
    measureUnit: text('measure_unit'),
    costUnit: text('cost_unit'),
    /**
     * The sales tax a product sale of this type charges off an invoice
     * (migration 0050), set by the owner. None by default. Each sale keeps
     * the name and percent it was made under.
     */
    taxRateId: bigint('tax_rate_id', { mode: 'number' }).references((): AnyPgColumn => taxRates.id),
  },
  (table) => [
    uniqueIndex('product_types_key_uq').on(table.normalizedKey),
    check('product_types_unit_kind', sql`${table.unitKind} in ('weight', 'volume', 'count')`),
    check(
      'product_types_weight_units',
      sql`(${table.unitKind} = 'count' and ${table.measureUnit} is null and ${table.costUnit} is null) or (${table.unitKind} = 'weight' and ${table.measureUnit} in ('g', 'kg', 'oz', 'lb') and ${table.costUnit} in ('g', 'kg', 'oz', 'lb')) or (${table.unitKind} = 'volume' and ${table.measureUnit} in ('ml', 'l', 'floz') and ${table.costUnit} in ('ml', 'l', 'floz'))`,
    ),
    check('product_types_text_len', sql`char_length(${table.name}) <= 200`),
  ],
);

/**
 * The sizes a product type is sold in. `amount` is in the
 * type's base unit: grams for a weight type, units for a count type. A count
 * type gets its "Each" size, one unit, when it is created; its sizes are
 * always whole units (SC022).
 *
 * A sale names its size and copies the label and amount onto itself, so a
 * size renamed or retired later leaves past sales as they were.
 */
export const productSizes = pgTable(
  'product_sizes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productTypeId: bigint('product_type_id', { mode: 'number' })
      .notNull()
      .references(() => productTypes.id),
    label: text('label').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    amount: numeric('amount', { precision: 14, scale: 3 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    uniqueIndex('product_sizes_type_key_uq').on(table.productTypeId, table.normalizedKey),
    check('product_sizes_amount_positive', sql`${table.amount} > 0`),
    check('product_sizes_text_len', sql`char_length(${table.label}) <= 50`),
  ],
);

/**
 * A product: a brand's named item of one product type, with what it costs.
 * Shared by every shop, and one row per type, brand and name, so stock of the
 * same thing is never split across two products.
 *
 * Cost is per pound for a weight type, the way wholesale is priced, and per
 * unit for a count type. It is nullable: staff can add a missing product in
 * the middle of a sale without knowing, or being allowed to see, what it cost.
 * Who sees cost is the owner (cost:read).
 *
 * Each sale copies the cost at the moment it is made (unit_cost_cents), so a
 * later delivery at a new price changes future profit, not past profit.
 */
export const products = pgTable(
  'products',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productTypeId: bigint('product_type_id', { mode: 'number' })
      .notNull()
      .references(() => productTypes.id),
    brandId: bigint('brand_id', { mode: 'number' })
      .notNull()
      .references(() => brands.id),
    varietyId: bigint('variety_id', { mode: 'number' })
      .notNull()
      .references(() => varieties.id),
    costCents: bigint('cost_cents', { mode: 'number' }),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    uniqueIndex('products_identity_uq').on(table.productTypeId, table.brandId, table.varietyId),
    index('products_variety_idx').on(table.varietyId),
    index('products_brand_idx').on(table.brandId),
    check('products_cost_non_negative', sql`${table.costCents} is null or ${table.costCents} >= 0`),
    check(
      'products_money_max',
      sql`(${table.costCents} is null or ${table.costCents} <= 100000000000)`,
    ),
  ],
);

/**
 * A product's saved selling price (migration 0027): for one of its type's
 * sizes, or, with no size, per unit of weight for goods sold by their actual
 * weight (in the type's measure unit). One price for every shop. A sale form
 * starts with it, and what is charged stays the sale's own: a price changed
 * later leaves past sales as they were. Cleared by setting it to null, never
 * deleted; set by an administrator or the owner (SC061).
 */
export const productPrices = pgTable(
  'product_prices',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    sizeId: bigint('size_id', { mode: 'number' }).references(() => productSizes.id),
    priceCents: bigint('price_cents', { mode: 'number' }),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    uniqueIndex('product_prices_size_uq')
      .on(table.productId, table.sizeId)
      .where(sql`${table.sizeId} is not null`),
    uniqueIndex('product_prices_weight_uq')
      .on(table.productId)
      .where(sql`${table.sizeId} is null`),
    check(
      'product_prices_non_negative',
      sql`${table.priceCents} is null or ${table.priceCents} >= 0`,
    ),
    check(
      'product_prices_money_max',
      sql`(${table.priceCents} is null or ${table.priceCents} <= 100000000000)`,
    ),
  ],
);

/**
 * What each product cost, by the day the cost took effect (migration 0045).
 *
 * A product has one cost, and a delivery at a new price replaces it. Stock
 * at the start and end of a period was valued at that cost as it is today,
 * so a new cost changed the profit of every earlier period, closed ones
 * included. Each cost is now kept from the day it was set, and stock on a
 * day is valued at the cost in force that day. Written only by the database
 * when products.cost_cents changes; a product's first cost counts from the
 * start, as it does for the sales made before it was known.
 */
export const productCosts = pgTable(
  'product_costs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    effectiveDate: date('effective_date', { mode: 'string' }).notNull(),
    costCents: bigint('cost_cents', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('product_costs_day_uq').on(table.productId, table.effectiveDate),
    check(
      'product_costs_amount',
      sql`${table.costCents} >= 0 and ${table.costCents} <= 100000000000`,
    ),
  ],
);

/**
 * A variant of a product (migration 0009): one size or colour of it, such as
 * "M / Red", with stock of its own. A product with variants is received,
 * counted and sold by variant (SC043); a product without any is as before.
 * The first variant can be added only while the product has nothing on hand,
 * so no stock is left belonging to no variant. A variant is retired, never
 * deleted, and its product never changes.
 */
export const productVariants = pgTable(
  'product_variants',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    label: text('label').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    uniqueIndex('product_variants_product_key_uq').on(table.productId, table.normalizedKey),
    // For the lines' (variant_id, product_id) foreign keys: a variant of the line's product.
    uniqueIndex('product_variants_id_product_uq').on(table.id, table.productId),
    check(
      'product_variants_label',
      sql`length(btrim(${table.label})) between 1 and 60 and ${table.label} = btrim(${table.label})`,
    ),
  ],
);

/**
 * Stock coming in or being recounted, in the product's base unit: grams for
 * a weight type, units for a count type (whole units only, SC022).
 *
 * Stock is kept per shop (migration 0010): a row is its shop's, and a
 * transfer leaves shop_id and arrives in to_shop_id. What is on hand is
 * worked out from these rows and the sales that drew on them (stock_effects),
 * so voiding or correcting a sale puts its amount back; the running total is
 * kept beside them in stock_balances (migration 0015).
 *
 * A receipt adds stock and may carry that delivery's cost (per pound or per
 * unit, as the product's cost is). An
 * adjustment is a recount, up or down, and says why in its notes.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    /** Which variant (migration 0009); a product with variants needs one (SC043). */
    variantId: bigint('variant_id', { mode: 'number' }),
    kind: text('kind').notNull(),
    amount: numeric('amount', { precision: 14, scale: 3 }).notNull(),
    costCents: bigint('cost_cents', { mode: 'number' }),
    /**
     * Where a transfer (migration 0010) moved the stock to: it leaves shop_id
     * and arrives here, so the product's total is unchanged. Null otherwise.
     */
    toShopId: bigint('to_shop_id', { mode: 'number' }).references(() => shops.id),
    /**
     * The return that put this stock back (migration 0029, kind 'return'):
     * written and voided with it, never on its own.
     */
    saleReturnId: bigint('sale_return_id', { mode: 'number' }).references(
      (): AnyPgColumn => saleReturns.id,
    ),
    /**
     * Why an adjustment changed the count (migration 0030): one of
     * ADJUSTMENT_REASONS, so losses can be added up by cause. Required on a
     * new adjustment (SC067); older ones have none.
     */
    reason: text('reason'),
    /** The stocktake whose count this adjustment settled (migration 0030). */
    stocktakeId: bigint('stocktake_id', { mode: 'number' }).references(
      (): AnyPgColumn => stocktakes.id,
    ),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check(
      'stock_movements_kind',
      sql`${table.kind} in ('receipt', 'adjustment', 'transfer', 'return')`,
    ),
    check(
      'stock_movements_amount',
      sql`(${table.kind} in ('receipt', 'transfer', 'return') and ${table.amount} > 0) or (${table.kind} = 'adjustment' and ${table.amount} <> 0)`,
    ),
    check(
      'stock_movements_return',
      sql`(${table.kind} = 'return') = (${table.saleReturnId} is not null)`,
    ),
    check(
      'stock_movements_reason',
      sql`${table.reason} is null or (${table.kind} = 'adjustment' and ${table.reason} in ('count', 'damaged', 'expired', 'stolen', 'own_use', 'found', 'correction', 'other'))`,
    ),
    check(
      'stock_movements_stocktake',
      sql`${table.stocktakeId} is null or ${table.reason} = 'count'`,
    ),
    index('stock_movements_stocktake_idx').on(table.stocktakeId),
    check(
      'stock_movements_transfer_shop',
      sql`(${table.kind} = 'transfer') = (${table.toShopId} is not null) and ${table.toShopId} is distinct from ${table.shopId}`,
    ),
    index('stock_movements_to_shop_idx').on(table.toShopId),
    check(
      'stock_movements_cost_on_receipt',
      sql`${table.costCents} is null or (${table.kind} = 'receipt' and ${table.costCents} >= 0)`,
    ),
    check(
      'stock_movements_adjustment_reason',
      sql`${table.kind} <> 'adjustment' or length(btrim(coalesce(${table.notes}, ''))) > 0`,
    ),
    foreignKey({
      name: 'stock_movements_variant_fk',
      columns: [table.variantId, table.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }),
    index('stock_movements_variant_idx').on(table.variantId),
    index('stock_movements_product_idx').on(table.productId),
    index('stock_movements_date_idx').on(table.businessDate),
    uniqueIndex('stock_movements_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'stock_movements_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'stock_movements_money_max',
      sql`(${table.costCents} is null or ${table.costCents} <= 100000000000)`,
    ),
  ],
);

/**
 * A stocktake (migration 0030): the shelf counted, product by product, in one
 * shop. Each line keeps what the books expected when it was saved and what
 * was counted; a difference is settled by an adjustment with the reason
 * 'count', written with the line. A stocktake is fixed once saved; a wrong
 * count is put right by correcting or voiding its adjustment.
 */
export const stocktakes = pgTable(
  'stocktakes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    notes: text('notes'),
    /**
     * What the count settles a difference with (migration 0049): 'count',
     * an adjustment with the reason "Recounted"; or 'sales', sales from a
     * count, where what is gone was sold, given away or damaged, and those
     * entries are written with it.
     */
    kind: text('kind').notNull().default('count'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
  },
  (table) => [
    check('stocktakes_kind', sql`${table.kind} in ('count', 'sales')`),
    index('stocktakes_shop_date_idx').on(table.shopId, table.businessDate),
    uniqueIndex('stocktakes_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'stocktakes_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000)`,
    ),
  ],
);

/** One product (or variant) counted in a stocktake, in the product's base unit. */
export const stocktakeLines = pgTable(
  'stocktake_lines',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    stocktakeId: bigint('stocktake_id', { mode: 'number' })
      .notNull()
      .references(() => stocktakes.id),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    variantId: bigint('variant_id', { mode: 'number' }),
    /** On hand by the books when the line was saved; set by the database. */
    expectedAmount: numeric('expected_amount', { precision: 14, scale: 3 }).notNull(),
    countedAmount: numeric('counted_amount', { precision: 14, scale: 3 }).notNull(),
    /** The adjustment that settled the difference; null when there was none. */
    movementId: bigint('movement_id', { mode: 'number' }).references(() => stockMovements.id),
    /**
     * Sales from a count (migration 0049): how much of what was gone was
     * sold, given away (sold at no price) and damaged. Zero on a stocktake.
     */
    soldAmount: numeric('sold_amount', { precision: 14, scale: 3 }).notNull().default('0'),
    givenAmount: numeric('given_amount', { precision: 14, scale: 3 }).notNull().default('0'),
    damagedAmount: numeric('damaged_amount', { precision: 14, scale: 3 }).notNull().default('0'),
    ...timestamps,
    ...actors,
  },
  (table) => [
    check('stocktake_lines_counted', sql`${table.countedAmount} >= 0`),
    check(
      'stocktake_lines_gone',
      sql`${table.soldAmount} >= 0 and ${table.givenAmount} >= 0 and ${table.damagedAmount} >= 0`,
    ),
    foreignKey({
      name: 'stocktake_lines_variant_fk',
      columns: [table.variantId, table.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }),
    uniqueIndex('stocktake_lines_product_uq').on(
      table.stocktakeId,
      table.productId,
      sql`coalesce(${table.variantId}, 0)`,
    ),
    index('stocktake_lines_product_idx').on(table.productId),
  ],
);

/**
 * What each shop has of each product, and of each variant: the running total
 * of stock_effects, kept by the database as stock entries and sales are
 * written, corrected and voided (migration 0015), so a page reads one row
 * instead of adding up the shop's history.
 *
 * Derived, never written by the app: its role may only read it, and the
 * stock_balance_drift view lists any row that disagrees with the history
 * (none, ever). variant_id is null for a product sold as one thing.
 */
export const stockBalances = pgTable(
  'stock_balances',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: bigint('variant_id', { mode: 'number' }).references(() => productVariants.id, {
      onDelete: 'cascade',
    }),
    onHand: numeric('on_hand', { precision: 20, scale: 3 }).notNull().default('0'),
  },
  (table) => [
    unique('stock_balances_key_uq')
      .on(table.shopId, table.productId, table.variantId)
      .nullsNotDistinct(),
    index('stock_balances_product_idx').on(table.productId),
    index('stock_balances_variant_idx').on(table.variantId),
  ],
);

/**
 * Product sales: a product sold in one of its type's sizes, at a price per item.
 * A separate, additive revenue stream (product sales before).
 */
export const bulkSales = pgTable(
  'bulk_sales',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    /** The product sold. Its brand and name are copied below by a trigger. */
    productId: bigint('product_id', { mode: 'number' }).references(() => products.id),
    /** Which variant (migration 0009); a product with variants needs one (SC043). */
    variantId: bigint('variant_id', { mode: 'number' }),
    /** The variant's label when sold, copied as the size's is. */
    variantLabel: text('variant_label'),
    brandId: bigint('brand_id', { mode: 'number' }).references(() => brands.id),
    varietyId: bigint('variety_id', { mode: 'number' }).references(() => varieties.id),
    brandSourceText: text('brand_source_text'),
    varietySourceText: text('variety_source_text'),
    /**
     * A charge that is not stock (migration 0017): delivery, a service, a
     * fee. Only on an invoice, with no product, size, variant or cost; its
     * quantity and unit price are the charge, taxed like any line.
     */
    chargeLabel: text('charge_label'),
    /**
     * The size sold, which must be one of the product's type (SC020). Its
     * label and amount are copied onto the sale when it is set, so a size
     * changed later leaves this sale as it was.
     *
     * Null when the goods were sold by their actual weight (SC041: weight
     * types only). The weight is then the amount below, the quantity is one,
     * the label is "By weight", and the price is the weight at the price per
     * unit, rounded half up to the cent by the database.
     */
    sizeId: bigint('size_id', { mode: 'number' }).references(() => productSizes.id),
    sizeLabel: text('size_label'),
    /** One item's amount in the product's base unit: grams, or units. */
    sizeAmount: numeric('size_amount', { precision: 14, scale: 3 }),
    /** What one item cost when sold, copied from the product. Null if unknown. */
    unitCostCents: bigint('unit_cost_cents', { mode: 'number' }),
    quantity: integer('quantity').notNull(),
    unitPriceCents: bigint('unit_price_cents', { mode: 'number' }).notNull(),
    /** Sold by weight only: what the price is per, and the price per one of it. */
    priceUnit: text('price_unit'),
    pricePerUnitCents: bigint('price_per_unit_cents', { mode: 'number' }),
    /**
     * Taken off the line (migration 0027): an amount, or a percent of
     * quantity times unit price that the database turns into cents, rounded
     * half up, and keeps in step when the line is corrected. The line's total
     * and its tax are after the discount. Zero for no discount.
     */
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    /** The cash invoice this is a line of, if any (migration 0008). */
    invoiceId: bigint('invoice_id', { mode: 'number' }).references(() => invoices.id),
    /** The sales from a count this was written by, if any (migration 0049). */
    stocktakeId: bigint('stocktake_id', { mode: 'number' }).references(
      (): AnyPgColumn => stocktakes.id,
    ),
    /**
     * Generated, so an extended total can never drift from its inputs. It is
     * always before tax: where the price had the tax in it (migration 0050),
     * that tax is taken out.
     */
    lineTotalCents: bigint('line_total_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`quantity * unit_price_cents - discount_cents - CASE WHEN tax_included THEN round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / (100 + tax_percent))::bigint ELSE 0 END`,
    ),
    /**
     * Sales tax on the line (migration 0016): the invoice's percent if the
     * line is taxable, else 0. Off an invoice (migration 0050), the percent
     * of its product type's tax, named in tax_name, stamped when the sale is
     * written. The tax is generated, rounded half up to the cent per line,
     * and is not revenue: added on top, or the part of a price that had it in
     * it (tax_included), price x percent / (100 + percent).
     */
    taxPercent: numeric('tax_percent', { precision: 6, scale: 3 }).notNull().default('0'),
    taxName: text('tax_name'),
    taxIncluded: boolean('tax_included').notNull().default(false),
    /**
     * The tax a charge off an invoice was rung up with (migration 0051): a
     * service or an item kept out of stock, sold on the day's page. Chosen
     * on the form, as a charge has no product type; its name and percent are
     * stamped from it when the charge is written, and kept.
     */
    taxRateId: bigint('tax_rate_id', { mode: 'number' }).references(() => taxRates.id),
    taxCents: bigint('tax_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`CASE WHEN tax_included THEN round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / (100 + tax_percent))::bigint ELSE round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / 100)::bigint END`,
    ),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('bulk_sales_quantity_positive', sql`${table.quantity} > 0`),
    check('bulk_sales_price_non_negative', sql`${table.unitPriceCents} >= 0`),
    check(
      'bulk_sales_discount',
      sql`${table.discountCents} >= 0 and ${table.discountCents} <= ${table.quantity} * ${table.unitPriceCents} and (${table.discountPercent} is null or (${table.discountPercent} > 0 and ${table.discountPercent} <= 100))`,
    ),
    check(
      'bulk_sales_cost_non_negative',
      sql`${table.unitCostCents} is null or ${table.unitCostCents} >= 0`,
    ),
    check('bulk_sales_size_amount_positive', sql`${table.sizeAmount} > 0`),
    check(
      'bulk_sales_tax_percent',
      sql`${table.taxPercent} >= 0 and ${table.taxPercent} <= 100 and (${table.invoiceId} is not null or (${table.taxName} is null) = (${table.taxPercent} = 0)) and (${table.invoiceId} is null or (${table.taxName} is null and not ${table.taxIncluded}))`,
    ),
    index('bulk_sales_invoice_idx').on(table.invoiceId),
    index('bulk_sales_stocktake_idx').on(table.stocktakeId),
    check(
      'bulk_sales_stocktake_off_invoice',
      sql`${table.stocktakeId} is null or ${table.invoiceId} is null`,
    ),
    check(
      'bulk_sales_by_weight',
      sql`${table.chargeLabel} is not null or ((${table.sizeId} is not null and ${table.priceUnit} is null and ${table.pricePerUnitCents} is null) or (${table.sizeId} is null and ${table.quantity} = 1 and ${table.priceUnit} is not null and ${table.priceUnit} in ('g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz') and ${table.pricePerUnitCents} is not null and ${table.pricePerUnitCents} >= 0))`,
    ),
    check(
      // A charge was only ever on an invoice until migration 0051 let one be
      // sold on the day's page.
      'bulk_sales_charge',
      sql`(${table.chargeLabel} is null and ${table.productId} is not null and ${table.brandId} is not null and ${table.varietyId} is not null and ${table.sizeLabel} is not null and ${table.sizeAmount} is not null) or (${table.chargeLabel} is not null and ${table.chargeLabel} = btrim(${table.chargeLabel}) and length(${table.chargeLabel}) between 1 and 80 and ${table.productId} is null and ${table.brandId} is null and ${table.varietyId} is null and ${table.variantId} is null and ${table.sizeId} is null and ${table.sizeLabel} is null and ${table.sizeAmount} is null and ${table.priceUnit} is null and ${table.pricePerUnitCents} is null and ${table.unitCostCents} is null)`,
    ),
    check(
      'bulk_sales_tax_rate',
      sql`${table.taxRateId} is null or (${table.chargeLabel} is not null and ${table.invoiceId} is null)`,
    ),
    foreignKey({
      name: 'bulk_sales_variant_fk',
      columns: [table.variantId, table.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }),
    index('bulk_sales_variant_idx').on(table.variantId),
    index('bulk_sales_product_idx').on(table.productId),
    index('bulk_sales_date_idx').on(table.businessDate),
    index('bulk_sales_variety_idx').on(table.varietyId),
    index('bulk_sales_brand_idx').on(table.brandId),
    uniqueIndex('bulk_sales_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'bulk_sales_text_len',
      sql`(${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'bulk_sales_money_max',
      sql`(${table.unitPriceCents} is null or ${table.unitPriceCents} <= 100000000000) and (${table.pricePerUnitCents} is null or ${table.pricePerUnitCents} <= 100000000000) and ${table.quantity}::numeric * ${table.unitPriceCents} <= 100000000000`,
    ),
  ],
);

/**
 * Packs received from a supplier, and whether they all arrived.
 *
 * The gap between expected and actual quantity is the reason this sheet exists,
 * so both are stored and neither is reconciled away. This is inventory rather
 * than revenue: it is audited like the other business tables, but accounting
 * period closure does not apply, because nothing here changes a revenue figure.
 *
 * A pack is one of a product's sizes, so any product type can
 * be received in packs. Brand, name, and the size's label and amount are
 * copied from the product and size, as on a sale. A receipt does not change
 * stock: stock comes in on the Stock page.
 */
export const packReceipts = pgTable(
  'pack_receipts',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    brandId: bigint('brand_id', { mode: 'number' })
      .notNull()
      .references(() => brands.id),
    varietyId: bigint('variety_id', { mode: 'number' })
      .notNull()
      .references(() => varieties.id),
    varietySourceText: text('variety_source_text'),
    /** The product received. Its brand and name are copied above by a trigger. */
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    /** The pack size, one of the product's type's (SC020), copied as on a sale. */
    sizeId: bigint('size_id', { mode: 'number' })
      .notNull()
      .references(() => productSizes.id),
    sizeLabel: text('size_label').notNull(),
    /** One pack's amount in the product's base unit: grams, or units. */
    sizeAmount: numeric('size_amount', { precision: 14, scale: 3 }).notNull(),
    expectedQuantity: integer('expected_quantity').notNull(),
    actualQuantity: integer('actual_quantity').notNull(),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('pack_receipts_expected_positive', sql`${table.expectedQuantity} > 0`),
    check('pack_receipts_actual_non_negative', sql`${table.actualQuantity} >= 0`),
    check('pack_receipts_size_amount_positive', sql`${table.sizeAmount} > 0`),
    index('pack_receipts_product_idx').on(table.productId),
    index('pack_receipts_date_idx').on(table.businessDate),
    index('pack_receipts_brand_idx').on(table.brandId),
    index('pack_receipts_variety_idx').on(table.varietyId),
    uniqueIndex('pack_receipts_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'pack_receipts_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
  ],
);

/**
 * Someone who takes goods on credit.
 *
 * Accrues as sales are made, the same way brands and product names do, so "who owes
 * us money" can be answered across sales instead of per row. A free-text name
 * on each sale would make the same person typed three ways into three debtors.
 */
export const buyers = pgTable(
  'buyers',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /**
     * Whose customer this is. A buyer owes one shop, so each shop keeps its
     * own list, and the same name at two shops is two buyers with two
     * balances (migration 0026).
     */
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    name: text('name').notNull(),
    normalizedKey: text('normalized_key').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    mergedInto: bigint('merged_into', { mode: 'number' }).references((): AnyPgColumn => buyers.id),
    /**
     * What an invoice to this buyer prints under "Bill to" (migration 0013):
     * for a company, the person to address, its billing address, how to
     * reach it and its tax or registration number. All optional: a walk-in
     * buyer has none of them.
     */
    contactName: text('contact_name'),
    billingAddress: text('billing_address'),
    email: text('email'),
    phone: text('phone'),
    taxNumber: text('tax_number'),
    /** Days this buyer is given to pay, which a new credit invoice to them starts with. */
    paymentTermsDays: integer('payment_terms_days'),
    /**
     * The buyer's sales tax exemption certificate or number (migration 0016).
     * A buyer with one is exempt: an invoice to them charges no tax (SC047)
     * and prints the number under "Bill to".
     */
    taxExemptNumber: text('tax_exempt_number'),
    ...version,
    ...timestamps,
  },
  (table) => [
    check(
      'buyers_contact_name',
      sql`${table.contactName} is null or (${table.contactName} = btrim(${table.contactName}) and char_length(${table.contactName}) between 1 and 80)`,
    ),
    check(
      'buyers_billing_address',
      sql`${table.billingAddress} is null or (${table.billingAddress} = btrim(${table.billingAddress}) and char_length(${table.billingAddress}) between 1 and 400)`,
    ),
    check(
      'buyers_email',
      sql`${table.email} is null or (char_length(${table.email}) <= 120 and ${table.email} ~ '^[^@\\s]+@[^@\\s]+$')`,
    ),
    check(
      'buyers_phone',
      sql`${table.phone} is null or (${table.phone} = btrim(${table.phone}) and char_length(${table.phone}) between 1 and 40)`,
    ),
    check(
      'buyers_tax_number',
      sql`${table.taxNumber} is null or (${table.taxNumber} = btrim(${table.taxNumber}) and char_length(${table.taxNumber}) between 1 and 40)`,
    ),
    check(
      'buyers_payment_terms_days',
      sql`${table.paymentTermsDays} is null or ${table.paymentTermsDays} between 0 and 365`,
    ),
    check(
      'buyers_tax_exempt_number',
      sql`${table.taxExemptNumber} is null or (${table.taxExemptNumber} = btrim(${table.taxExemptNumber}) and char_length(${table.taxExemptNumber}) between 1 and 60)`,
    ),
    uniqueIndex('buyers_shop_key_uq').on(table.shopId, table.normalizedKey),
    // What the credit sale's composite foreign key points at, so the database
    // itself refuses a sale against another shop's buyer.
    uniqueIndex('buyers_shop_id_uq').on(table.shopId, table.id),
    check('buyers_not_merged_into_self', sql`${table.mergedInto} <> ${table.id}`),
    check('buyers_text_len', sql`char_length(${table.name}) <= 200`),
  ],
);

/**
 * Sales tax rates (migration 0016), set by the owner in Settings: a name such
 * as "State sales tax" and a percent. An invoice charges one of them, or none.
 * A rate is never deleted or repriced once an invoice has used it, since the
 * invoice keeps the name and percent it was issued with; a rate no longer
 * charged is switched off.
 */
export const taxRates = pgTable(
  'tax_rates',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    percent: numeric('percent', { precision: 6, scale: 3 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    ...version,
    ...timestamps,
    ...actors,
  },
  (table) => [
    uniqueIndex('tax_rates_name_uq').on(sql`lower(${table.name})`),
    check(
      'tax_rates_name',
      sql`${table.name} = btrim(${table.name}) and char_length(${table.name}) between 1 and 40`,
    ),
    check('tax_rates_percent', sql`${table.percent} > 0 and ${table.percent} <= 100`),
  ],
);

/**
 * An invoice: a header over several lines of one sale (migration 0008).
 *
 * A cash invoice's lines are product sales, paid there and then; its buyer is
 * optional. A credit invoice's lines are credit sales to its buyer, which it
 * must name, and it may have a due date. The lines are ordinary sales: they
 * take stock, are costed and are corrected as any other. The invoice holds
 * what they share (shop, date, buyer) and its number, which the database
 * gives it from the one series of the business and never changes. Its total
 * is its lines' total; a credit invoice is paid by paying its lines, oldest
 * first. Voided with its lines, never deleted.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    kind: text('kind').notNull(),
    /**
     * A draft (migration 0013) can be changed freely: it has no number, takes
     * no stock and has no lines yet, only draft_lines, what its form held.
     * Issuing it gives it its number and writes its lines as sales; it is
     * never a draft again.
     */
    status: text('status').notNull().default('issued'),
    draftLines: jsonb('draft_lines'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    /**
     * Its place in the business's series, and the number as printed. Set by
     * the database when it is issued; a draft has neither.
     */
    sequence: integer('sequence'),
    number: text('number'),
    buyerId: bigint('buyer_id', { mode: 'number' }).references(() => buyers.id),
    buyerSourceText: text('buyer_source_text'),
    /** When payment is expected, for a credit invoice. Null means no date was agreed. */
    dueDate: date('due_date'),
    /**
     * Days given to pay (migration 0013): 0 is due on receipt, 30 is net 30.
     * When set, the due date is the invoice date plus these days.
     */
    paymentTermsDays: integer('payment_terms_days'),
    /** The buyer's own reference for the order, such as their purchase order number. */
    customerReference: text('customer_reference'),
    /** The day it went to the buyer, as the shop records it. */
    sentOn: date('sent_on'),
    /**
     * The seller's and the buyer's details as printed, copied by the database
     * when the invoice is issued and never changed after, so a reprint
     * matches what was sent.
     */
    seller: jsonb('seller'),
    billTo: jsonb('bill_to'),
    /**
     * The sales tax charged (migration 0016): the rate chosen, and its name
     * and percent as they were when the invoice was issued, copied by the
     * database and never changed after. Null when no tax is charged. Each
     * line is taxed at this percent, or at none if it is not taxable.
     */
    taxRateId: bigint('tax_rate_id', { mode: 'number' }).references(() => taxRates.id),
    taxName: text('tax_name'),
    taxPercent: numeric('tax_percent', { precision: 6, scale: 3 }),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('invoices_kind', sql`${table.kind} in ('cash', 'credit')`),
    check('invoices_status', sql`${table.status} in ('draft', 'issued')`),
    check(
      'invoices_numbered_when_issued',
      sql`(${table.status} = 'issued') = (${table.sequence} is not null) and (${table.sequence} is null) = (${table.number} is null) and (${table.status} = 'issued' or ${table.issuedAt} is null)`,
    ),
    check(
      'invoices_draft_lines',
      sql`${table.draftLines} is null or (${table.status} = 'draft' and jsonb_typeof(${table.draftLines}) = 'array')`,
    ),
    check(
      'invoices_tax_when_issued',
      sql`${table.status} = 'draft' or ((${table.taxRateId} is null) = (${table.taxPercent} is null) and (${table.taxName} is null) = (${table.taxPercent} is null))`,
    ),
    check(
      'invoices_tax_draft',
      sql`${table.status} = 'issued' or (${table.taxName} is null and ${table.taxPercent} is null)`,
    ),
    check('invoices_sent_when_issued', sql`${table.sentOn} is null or ${table.status} = 'issued'`),
    check('invoices_credit_buyer', sql`${table.kind} = 'cash' or ${table.buyerId} is not null`),
    check('invoices_due_on_credit', sql`${table.kind} = 'credit' or ${table.dueDate} is null`),
    check(
      'invoices_due_not_before_sale',
      sql`${table.dueDate} is null or ${table.dueDate} >= ${table.businessDate}`,
    ),
    check(
      'invoices_terms',
      sql`${table.paymentTermsDays} is null or (${table.kind} = 'credit' and ${table.paymentTermsDays} between 0 and 365 and ${table.dueDate} = ${table.businessDate} + ${table.paymentTermsDays})`,
    ),
    check(
      'invoices_customer_reference',
      sql`${table.customerReference} is null or (${table.customerReference} = btrim(${table.customerReference}) and char_length(${table.customerReference}) between 1 and 60)`,
    ),
    check(
      'invoices_sent_not_before_sale',
      sql`${table.sentOn} is null or ${table.sentOn} >= ${table.businessDate}`,
    ),
    uniqueIndex('invoices_sequence_uq').on(table.sequence),
    uniqueIndex('invoices_number_uq').on(table.number),
    index('invoices_date_idx').on(table.businessDate),
    index('invoices_buyer_idx').on(table.buyerId),
    foreignKey({
      name: 'invoices_buyer_same_shop_fk',
      columns: [table.shopId, table.buyerId],
      foreignColumns: [buyers.shopId, buyers.id],
    }),
    uniqueIndex('invoices_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'invoices_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
  ],
);

/**
 * Goods handed over to be paid for later.
 *
 * Deliberately not a product sale. A product sale is revenue on the day it is
 * recorded, and these are not: the shop's books are kept on money actually
 * received, so this records only that goods left and a debt exists. Revenue
 * appears when a payment does, in deferred_payments.
 *
 * business_date is the day the goods left, which is what the debt is dated
 * from. It is not a revenue date.
 */
export const deferredSales = pgTable(
  'deferred_sales',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    buyerId: bigint('buyer_id', { mode: 'number' })
      .notNull()
      .references(() => buyers.id),
    buyerSourceText: text('buyer_source_text'),
    brandId: bigint('brand_id', { mode: 'number' }).references(() => brands.id),
    brandSourceText: text('brand_source_text'),
    varietyId: bigint('variety_id', { mode: 'number' }).references(() => varieties.id),
    varietySourceText: text('variety_source_text'),
    /** The product handed over; its brand and name are copied above. */
    productId: bigint('product_id', { mode: 'number' }).references(() => products.id),
    /** Which variant (migration 0009); a product with variants needs one (SC043). */
    variantId: bigint('variant_id', { mode: 'number' }),
    /** The variant's label when sold, copied as the size's is. */
    variantLabel: text('variant_label'),
    /** What one item cost when it left, copied from the product. */
    unitCostCents: bigint('unit_cost_cents', { mode: 'number' }),
    /**
     * A charge that is not stock (migration 0017): delivery, a service, a
     * fee. Only on an invoice, with no product, size, variant or cost; its
     * quantity and unit price are the charge, taxed like any line.
     */
    chargeLabel: text('charge_label'),
    /** The size handed over, as on a product sale (SC020); null when sold by weight. */
    sizeId: bigint('size_id', { mode: 'number' }).references(() => productSizes.id),
    sizeLabel: text('size_label'),
    sizeAmount: numeric('size_amount', { precision: 14, scale: 3 }),
    quantity: integer('quantity').notNull(),
    unitPriceCents: bigint('unit_price_cents', { mode: 'number' }).notNull(),
    /** Sold by weight only, as on a product sale. */
    priceUnit: text('price_unit'),
    pricePerUnitCents: bigint('price_per_unit_cents', { mode: 'number' }),
    /**
     * Taken off the line (migration 0027): an amount, or a percent of
     * quantity times unit price that the database turns into cents, rounded
     * half up, and keeps in step when the line is corrected. The line's total
     * and its tax are after the discount. Zero for no discount.
     */
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    /** The credit invoice this is a line of, if any (migration 0008). */
    invoiceId: bigint('invoice_id', { mode: 'number' }).references(() => invoices.id),
    /** Generated, so the debt can never drift from the goods it is for. */
    totalCents: bigint('total_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`quantity * unit_price_cents - discount_cents`,
    ),
    /**
     * Sales tax on the line, as on a product sale (migration 0016). What the
     * buyer owes is total_cents plus tax_cents; the tax part of each payment
     * is worked out by deferred_payment_revenue and is not revenue.
     */
    taxPercent: numeric('tax_percent', { precision: 6, scale: 3 }).notNull().default('0'),
    taxCents: bigint('tax_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`round((quantity::numeric * unit_price_cents - discount_cents) * tax_percent / 100)::bigint`,
    ),
    /** When payment is expected. Null means no date was agreed. */
    dueDate: date('due_date'),
    /**
     * Written off as uncollectable.
     *
     * Distinct from voiding. Voiding says the sale never happened, so any
     * payment against it was fictional too. A write-off says the sale was real
     * and the buyer stopped paying: the goods did leave, whatever was collected
     * is genuine revenue and stays counted, and only the remaining balance is
     * cleared. Collapsing the two would either erase real history or leave a
     * debt on the books for ever.
     */
    writtenOffAt: timestamp('written_off_at', { withTimezone: true }),
    writeOffReason: text('write_off_reason'),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    foreignKey({
      name: 'deferred_sales_variant_fk',
      columns: [table.variantId, table.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }),
    index('deferred_sales_variant_idx').on(table.variantId),
    check('deferred_sales_quantity_positive', sql`${table.quantity} > 0`),
    check(
      'deferred_sales_cost_non_negative',
      sql`${table.unitCostCents} is null or ${table.unitCostCents} >= 0`,
    ),
    index('deferred_sales_product_idx').on(table.productId),
    // Above zero, not merely non-negative: a debt of nothing is not a debt, and
    // recording one would put a row on a buyer's ledger that can never close.
    check('deferred_sales_price_positive', sql`${table.unitPriceCents} > 0`),
    // Below the whole line, as the price is above zero: a debt of nothing never closes.
    check(
      'deferred_sales_discount',
      sql`${table.discountCents} >= 0 and ${table.discountCents} < ${table.quantity} * ${table.unitPriceCents} and (${table.discountPercent} is null or (${table.discountPercent} > 0 and ${table.discountPercent} < 100))`,
    ),
    check('deferred_sales_size_amount_positive', sql`${table.sizeAmount} > 0`),
    check(
      'deferred_sales_tax_percent',
      sql`${table.taxPercent} >= 0 and ${table.taxPercent} <= 100 and (${table.invoiceId} is not null or ${table.taxPercent} = 0)`,
    ),
    index('deferred_sales_invoice_idx').on(table.invoiceId),
    check(
      'deferred_sales_by_weight',
      sql`${table.chargeLabel} is not null or ((${table.sizeId} is not null and ${table.priceUnit} is null and ${table.pricePerUnitCents} is null) or (${table.sizeId} is null and ${table.quantity} = 1 and ${table.priceUnit} is not null and ${table.priceUnit} in ('g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz') and ${table.pricePerUnitCents} is not null and ${table.pricePerUnitCents} > 0))`,
    ),
    check(
      'deferred_sales_charge',
      sql`(${table.chargeLabel} is null and ${table.productId} is not null and ${table.brandId} is not null and ${table.varietyId} is not null and ${table.sizeLabel} is not null and ${table.sizeAmount} is not null) or (${table.chargeLabel} is not null and ${table.chargeLabel} = btrim(${table.chargeLabel}) and length(${table.chargeLabel}) between 1 and 80 and ${table.invoiceId} is not null and ${table.productId} is null and ${table.brandId} is null and ${table.varietyId} is null and ${table.variantId} is null and ${table.sizeId} is null and ${table.sizeLabel} is null and ${table.sizeAmount} is null and ${table.priceUnit} is null and ${table.pricePerUnitCents} is null and ${table.unitCostCents} is null)`,
    ),
    check(
      'deferred_sales_due_not_before_sale',
      sql`${table.dueDate} is null or ${table.dueDate} >= ${table.businessDate}`,
    ),
    index('deferred_sales_date_idx').on(table.businessDate),
    index('deferred_sales_buyer_idx').on(table.buyerId),
    foreignKey({
      name: 'deferred_sales_buyer_same_shop_fk',
      columns: [table.shopId, table.buyerId],
      foreignColumns: [buyers.shopId, buyers.id],
    }),
    index('deferred_sales_due_idx').on(table.dueDate),
    uniqueIndex('deferred_sales_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'deferred_sales_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500) and (${table.writeOffReason} is null or char_length(${table.writeOffReason}) <= 500)`,
    ),
    check(
      'deferred_sales_money_max',
      sql`(${table.unitPriceCents} is null or ${table.unitPriceCents} <= 100000000000) and (${table.pricePerUnitCents} is null or ${table.pricePerUnitCents} <= 100000000000) and ${table.quantity}::numeric * ${table.unitPriceCents} <= 100000000000`,
    ),
  ],
);

/**
 * Goods brought back (migration 0029): some or all of one sale line, on the
 * day they came back. The refund is the line's share, after its discount,
 * worked out by the database (rounded half up) with its share of the tax, and
 * fixed from then on; a return is voided, never changed.
 *
 * Paid back in cash, a refund is taken off that day's revenue (and its tax
 * off the tax collected). On a credit sale it may instead be taken off what
 * the buyer owes ('account'), never below what they have paid. Goods put
 * back on the shelf come back into the shop's stock as a 'return' movement
 * written with the return.
 */
export const saleReturns = pgTable(
  'sale_returns',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    bulkSaleId: bigint('bulk_sale_id', { mode: 'number' }).references(() => bulkSales.id),
    deferredSaleId: bigint('deferred_sale_id', { mode: 'number' }).references(
      () => deferredSales.id,
    ),
    /** How many of the line's items; a line sold by weight comes back whole (1). */
    quantity: integer('quantity').notNull(),
    /** Set by the database from the line. */
    refundCents: bigint('refund_cents', { mode: 'number' }).notNull(),
    refundTaxCents: bigint('refund_tax_cents', { mode: 'number' }).notNull(),
    refundMethod: text('refund_method').notNull(),
    /**
     * Of a return off a buyer's account, the part paid back in cash because
     * it had already been paid (migration 0041), and its tax. Set by the
     * database; always nothing on a cash return, which is all cash.
     */
    cashBackCents: bigint('cash_back_cents', { mode: 'number' }).notNull().default(0),
    cashBackTaxCents: bigint('cash_back_tax_cents', { mode: 'number' }).notNull().default(0),
    restock: boolean('restock').notNull(),
    reason: text('reason').notNull(),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check(
      'sale_returns_one_line',
      sql`num_nonnulls(${table.bulkSaleId}, ${table.deferredSaleId}) = 1`,
    ),
    check('sale_returns_quantity', sql`${table.quantity} > 0`),
    check('sale_returns_refund', sql`${table.refundCents} >= 0 and ${table.refundTaxCents} >= 0`),
    check(
      'sale_returns_cash_back',
      sql`${table.cashBackCents} between 0 and ${table.refundCents} and ${table.cashBackTaxCents} between 0 and ${table.refundTaxCents} and (${table.refundMethod} = 'account' or (${table.cashBackCents} = 0 and ${table.cashBackTaxCents} = 0))`,
    ),
    check(
      'sale_returns_method',
      sql`${table.refundMethod} = 'cash' or (${table.refundMethod} = 'account' and ${table.deferredSaleId} is not null)`,
    ),
    check(
      'sale_returns_reason',
      sql`${table.reason} = btrim(${table.reason}) and char_length(${table.reason}) between 1 and 200`,
    ),
    index('sale_returns_bulk_idx').on(table.bulkSaleId),
    index('sale_returns_deferred_idx').on(table.deferredSaleId),
    index('sale_returns_date_idx').on(table.businessDate),
    uniqueIndex('sale_returns_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'sale_returns_text_len',
      sql`(${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'sale_returns_money_max',
      sql`(${table.refundCents} is null or ${table.refundCents} <= 100000000000)`,
    ),
  ],
);

/**
 * Money received against a deferred sale.
 *
 * This is where the revenue is. business_date is the day the money arrived, so
 * a sale handed over in September and paid in October is October's revenue.
 *
 * Several payments may settle one sale. A database trigger refuses a payment
 * that would take the total past what is owed, and refuses any payment against
 * a voided sale.
 */
export const deferredPayments = pgTable(
  'deferred_payments',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    deferredSaleId: bigint('deferred_sale_id', { mode: 'number' })
      .notNull()
      .references(() => deferredSales.id),
    businessDate: date('business_date').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('deferred_payments_amount_positive', sql`${table.amountCents} > 0`),
    index('deferred_payments_date_idx').on(table.businessDate),
    index('deferred_payments_sale_idx').on(table.deferredSaleId),
    uniqueIndex('deferred_payments_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'deferred_payments_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'deferred_payments_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000)`,
    ),
  ],
);

/**
 * Cash the shop lends, to be paid back by a future date (migration 0031).
 *
 * Not a credit sale. No goods leave, so nothing here is revenue or expense:
 * the shop's money goes out and comes back. Lending $500 is not a cost and
 * being repaid it is not income. Only two things reach the books. Interest,
 * when there is any, is revenue as it is received, and only once the
 * principal is back (see loan_interest_received). And a loan written off
 * leaves the principal never recovered as a bad-debt expense.
 *
 * The cash does not come from the till, so the day's counted takings are not
 * touched by lending or by repayments.
 *
 * business_date is the day the money went out.
 */
export const cashLoans = pgTable(
  'cash_loans',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    businessDate: date('business_date').notNull(),
    /** The borrower, from the same list as credit buyers. */
    buyerId: bigint('buyer_id', { mode: 'number' })
      .notNull()
      .references(() => buyers.id),
    buyerSourceText: text('buyer_source_text'),
    principalCents: bigint('principal_cents', { mode: 'number' }).notNull(),
    /** Interest agreed on top of the principal, if any. */
    interestCents: bigint('interest_cents', { mode: 'number' }).notNull().default(0),
    /** What is to be paid back. Generated, so it cannot drift from its parts. */
    totalCents: bigint('total_cents', { mode: 'number' }).generatedAlwaysAs(
      sql`principal_cents + interest_cents`,
    ),
    dueDate: date('due_date'),
    /** Given up on. What was never recovered of the principal became a bad debt. */
    writtenOffAt: timestamp('written_off_at', { withTimezone: true }),
    writeOffReason: text('write_off_reason'),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('cash_loans_principal_positive', sql`${table.principalCents} > 0`),
    check('cash_loans_interest_non_negative', sql`${table.interestCents} >= 0`),
    check(
      'cash_loans_due_not_before_loan',
      sql`${table.dueDate} is null or ${table.dueDate} >= ${table.businessDate}`,
    ),
    index('cash_loans_date_idx').on(table.businessDate),
    index('cash_loans_buyer_idx').on(table.buyerId),
    foreignKey({
      name: 'cash_loans_buyer_same_shop_fk',
      columns: [table.shopId, table.buyerId],
      foreignColumns: [buyers.shopId, buyers.id],
    }),
    uniqueIndex('cash_loans_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'cash_loans_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500) and (${table.writeOffReason} is null or char_length(${table.writeOffReason}) <= 500)`,
    ),
    check(
      'cash_loans_money_max',
      sql`(${table.principalCents} is null or ${table.principalCents} <= 100000000000) and (${table.interestCents} is null or ${table.interestCents} <= 100000000000)`,
    ),
  ],
);

/**
 * Money paid back against a cash loan.
 *
 * Not revenue in itself. A repayment first returns the principal; only what
 * is paid beyond it is interest, and that part is revenue on the day it
 * arrives. A database trigger refuses a repayment past what is owed, and any
 * repayment on a loan that was voided or written off.
 */
export const loanRepayments = pgTable(
  'loan_repayments',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    cashLoanId: bigint('cash_loan_id', { mode: 'number' })
      .notNull()
      .references(() => cashLoans.id),
    businessDate: date('business_date').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    notes: text('notes'),
    ...version,
    ...idempotency,
    ...timestamps,
    ...actors,
    ...voiding,
  },
  (table) => [
    check('loan_repayments_amount_positive', sql`${table.amountCents} > 0`),
    index('loan_repayments_date_idx').on(table.businessDate),
    index('loan_repayments_loan_idx').on(table.cashLoanId),
    uniqueIndex('loan_repayments_idempotency_uq')
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    check(
      'loan_repayments_text_len',
      sql`(${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.voidReason} is null or char_length(${table.voidReason}) <= 500)`,
    ),
    check(
      'loan_repayments_money_max',
      sql`(${table.amountCents} is null or ${table.amountCents} <= 100000000000)`,
    ),
  ],
);

// --- Governance --------------------------------------------------------------

/** Accounting periods protected from ordinary member edits. */
export const closedPeriods = pgTable(
  'closed_periods',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    closedBy: uuid('closed_by').references(() => appUsers.id),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenedBy: uuid('reopened_by').references(() => appUsers.id),
    note: text('note'),
  },
  (table) => [
    check('closed_periods_range_valid', sql`${table.periodEnd} >= ${table.periodStart}`),
    index('closed_periods_lookup_idx').on(table.shopId, table.periodStart, table.periodEnd),
    check(
      'closed_periods_text_len',
      sql`(${table.note} is null or char_length(${table.note}) <= 2000)`,
    ),
  ],
);

/**
 * Immutable change history for the three business tables.
 *
 * Written by database triggers rather than by the application, so a change made
 * directly in psql is captured too. Such a change records a null actor, which
 * is the signal that it did not come through the dashboard.
 */
export const revenueAudit = pgTable(
  'revenue_audit',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tableName: text('table_name').notNull(),
    /**
     * Text, not bigint: app_users is keyed by UUID, and an audit trail that
     * cannot cover the user table is not an audit trail.
     */
    rowId: text('row_id').notNull(),
    operation: auditOperation('operation').notNull(),
    actorId: uuid('actor_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    rowBefore: jsonb('row_before'),
    rowAfter: jsonb('row_after'),
    /**
     * Why the change was made, for a correction or a void. Read by the audit
     * trigger from the transaction's app.reason setting (lib/db/tx.ts), so it
     * sits on the same row as the before and after it explains. Null for
     * ordinary entry.
     */
    reason: text('reason'),
  },
  (table) => [
    check('revenue_audit_reason_length', sql`char_length(${table.reason}) <= 1000`),
    index('revenue_audit_row_idx').on(table.tableName, table.rowId),
    index('revenue_audit_time_idx').on(table.occurredAt),
  ],
);

/**
 * Actions that leave no row behind.
 *
 * Triggers capture every change to a table, but some privileged actions change
 * nothing and still need to be on the record: exporting the books, running an
 * import, discarding one. Without this, "who took a copy of the figures" has no
 * answer.
 */
export const activityLog = pgTable(
  'activity_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    actorId: uuid('actor_id').references(() => appUsers.id),
    action: text('action').notNull(),
    detail: jsonb('detail'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (table) => [
    index('activity_log_actor_idx').on(table.actorId),
    index('activity_log_time_idx').on(table.occurredAt),
    index('activity_log_action_idx').on(table.action),
    // An AI access key's calls, newest first, so the AI access page finds
    // when each key was last used without reading every call (migration 0038).
    index('activity_log_claude_key_idx')
      .on(sql`(${table.detail} ->> 'key_id')`, table.occurredAt.desc())
      .where(sql`${table.action} = 'claude_call'`),
  ],
);

/**
 * The outcome of every backup run.
 *
 * Written by the backup scripts, read by the dashboard. Its purpose is to make
 * silence visible: an alert can only fire when something runs and fails, so a
 * backup that never ran at all would otherwise go unnoticed. The dashboard is
 * used daily, which makes it the right place to surface a stale backup.
 */
export const backupRuns = pgTable(
  'backup_runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /**
     * Which copy: 1 is the removable backup drive, 2 is Backblaze. The
     * application's numbering, not pgBackRest's, whose only repository is
     * Backblaze.
     */
    repo: integer('repo').notNull(),
    kind: text('kind').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** 'running', 'succeeded' or 'failed'. */
    status: text('status').notNull(),
    detail: text('detail'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
  },
  (table) => [
    index('backup_runs_started_idx').on(table.startedAt),
    index('backup_runs_status_idx').on(table.status),
    check('backup_runs_repo_valid', sql`${table.repo} between 1 and 4`),
  ],
);

/**
 * Each daily check for a newer Statcat release.
 *
 * Written by ops/update-check on the install machine (as the owner role, like
 * backup_runs), read by Settings to tell the owner a release is waiting. It
 * never updates anything: the installer runs ops/update, or the owner asks for
 * it (updateRequests).
 */
export const releaseChecks = pgTable(
  'release_checks',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
    /** The release the install ran when it checked, e.g. v1.2.3. */
    currentVersion: text('current_version').notNull(),
    /** The newest release published, or null when the check failed. */
    latestVersion: text('latest_version'),
    /** 'ok' or 'failed'. */
    status: text('status').notNull(),
    detail: text('detail'),
    /**
     * Whether the install machine was running statcat-updater.service when it
     * checked, so Settings offers its Update button only where something will
     * answer it (migration 0055).
     */
    canUpdate: boolean('can_update').notNull().default(false),
  },
  (table) => [
    index('release_checks_checked_idx').on(table.checkedAt),
    check('release_checks_status_valid', sql`${table.status} in ('ok', 'failed')`),
    check(
      'release_checks_versions_valid',
      sql`${table.currentVersion} ~ '^v[0-9]+\\.[0-9]+\\.[0-9]+$' and (${table.latestVersion} is null or ${table.latestVersion} ~ '^v[0-9]+\\.[0-9]+\\.[0-9]+$')`,
    ),
    check(
      'release_checks_latest_when_ok',
      sql`(${table.status} = 'ok') = (${table.latestVersion} is not null)`,
    ),
  ],
);

/**
 * Updates the owner asked for in Settings (migration 0055).
 *
 * The app adds a row and can change nothing after that. ops/updater, on the
 * install machine, picks it up as the owner role, runs the update and writes
 * how it went. The database takes a request only from the owner, only while
 * the machine can carry it out, and only for the release the machine itself
 * last found (SC095, SC096), so the app can never choose what is installed.
 */
export const updateRequests = pgTable(
  'update_requests',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => appUsers.id),
    /** The release the app ran when it asked. */
    fromVersion: text('from_version').notNull(),
    targetVersion: text('target_version').notNull(),
    /** 'requested', 'running', 'done', 'failed', or 'expired' (never started). */
    status: text('status').notNull().default('requested'),
    /** While it runs, and where it stopped: 'downloading', 'backing_up', 'installing'. */
    stage: text('stage'),
    /** Why it failed; the words are in lib/release/update-view.ts. */
    outcome: text('outcome'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    // One update at a time.
    uniqueIndex('update_requests_open_uq')
      .on(sql`(true)`)
      .where(sql`${table.status} in ('requested', 'running')`),
    check(
      'update_requests_status_valid',
      sql`${table.status} in ('requested', 'running', 'done', 'failed', 'expired')`,
    ),
    check(
      'update_requests_versions_valid',
      sql`${table.fromVersion} ~ '^v[0-9]+\\.[0-9]+\\.[0-9]+$' and ${table.targetVersion} ~ '^v[0-9]+\\.[0-9]+\\.[0-9]+$'`,
    ),
    check(
      'update_requests_stage_valid',
      sql`(${table.stage} is null or ${table.stage} in ('downloading', 'backing_up', 'installing')) and (${table.stage} is null) = (${table.startedAt} is null) and (${table.status} not in ('running', 'done', 'failed') or ${table.startedAt} is not null)`,
    ),
    check(
      'update_requests_outcome_valid',
      sql`(${table.status} = 'failed') = (${table.outcome} is not null) and (${table.outcome} is null or ${table.outcome} in ('download', 'manual_step', 'backup', 'unchanged', 'rolled_back', 'needs_attention', 'interrupted'))`,
    ),
    check(
      'update_requests_finished_when_over',
      sql`(${table.status} in ('done', 'failed', 'expired')) = (${table.finishedAt} is not null)`,
    ),
  ],
);

/**
 * How much space the install uses, measured on the install machine (migration
 * 0040).
 *
 * Written by the ops scripts as the owner role, like backup_runs, and read by
 * the Backups page: ops/backup/storage.sh daily (the database and the system
 * disk), backup.sh after each Backblaze backup (what the repository holds),
 * and snapshot.sh after each drive snapshot (the backup drive). The app can
 * only read it, so it can never report room that is not there.
 *
 * A disk (the system disk, the backup drive) carries its size and free space;
 * the database and Backblaze have no fixed size, so they carry neither.
 */
export const storageSamples = pgTable(
  'storage_samples',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    takenAt: timestamp('taken_at', { withTimezone: true }).notNull().defaultNow(),
    /** 'database', 'system_disk', 'backblaze' or 'backup_drive'. */
    place: text('place').notNull(),
    /** Bytes in use: by the database, on the disk, or by Statcat's backups. */
    usedBytes: bigint('used_bytes', { mode: 'number' }).notNull(),
    totalBytes: bigint('total_bytes', { mode: 'number' }),
    freeBytes: bigint('free_bytes', { mode: 'number' }),
  },
  (table) => [
    index('storage_samples_place_taken_idx').on(table.place, table.takenAt),
    check(
      'storage_samples_place_valid',
      sql`${table.place} in ('database', 'system_disk', 'backblaze', 'backup_drive')`,
    ),
    check(
      'storage_samples_bytes_valid',
      sql`${table.usedBytes} >= 0 and (${table.totalBytes} is null or ${table.totalBytes} > 0) and (${table.freeBytes} is null or (${table.freeBytes} >= 0 and ${table.freeBytes} <= ${table.totalBytes}))`,
    ),
    check(
      'storage_samples_disk_has_capacity',
      sql`(${table.place} in ('system_disk', 'backup_drive')) = (${table.totalBytes} is not null and ${table.freeBytes} is not null)`,
    ),
  ],
);

// --- Bank balances (migration 0035) -------------------------------------------

/**
 * The business's connection to SimpleFIN Bridge, which reads its bank
 * accounts' balances. Optional: nothing in the books reads from it.
 *
 * One connection is open at a time; it can hold several banks. Disconnecting
 * ends it, and connecting again starts a new one. `access_sealed` is the
 * access URL SimpleFIN issues, encrypted with BANK_LINK_KEY (lib/bank/seal.ts).
 * The application role cannot select it; `bank_link_access` hands it to the
 * owner alone, and the audit trail never holds it.
 */
export const bankLinks = pgTable(
  'bank_links',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    accessSealed: text('access_sealed').notNull(),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
    connectedBy: uuid('connected_by').references(() => appUsers.id),
    /** When the balances were last asked for, and what went wrong if anything did. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    checkError: text('check_error'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: uuid('ended_by').references(() => appUsers.id),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('bank_links_open_uq')
      .on(sql`(true)`)
      .where(sql`${table.endedAt} is null`),
    check('bank_links_sealed_len', sql`length(${table.accessSealed}) between 40 and 4000`),
    check(
      'bank_links_check_error_len',
      sql`${table.checkError} is null or char_length(${table.checkError}) between 1 and 500`,
    ),
  ],
);

/**
 * One account at a bank, as SimpleFIN last reported it, under the connection
 * that found it. The owner may hide one: it stays, out of the total.
 */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    linkId: bigint('link_id', { mode: 'number' })
      .notNull()
      .references(() => bankLinks.id),
    /** SimpleFIN's own id for the account. */
    remoteId: text('remote_id').notNull(),
    /** The bank, as SimpleFIN names the connection. */
    institution: text('institution'),
    name: text('name').notNull(),
    /** An ISO 4217 code. */
    currency: text('currency').notNull(),
    /** Integer cents; null when the bank's figure could not be read exactly. */
    balanceCents: bigint('balance_cents', { mode: 'number' }),
    availableCents: bigint('available_cents', { mode: 'number' }),
    /** When the bank says the balance was true. */
    balanceAt: timestamp('balance_at', { withTimezone: true }),
    /** Why the last figure could not be read, if it could not. */
    readError: text('read_error'),
    hidden: boolean('hidden').notNull().default(false),
    /**
     * The shop whose money the account holds, or null for the whole business
     * (every shop). The owner's choice; a retired shop takes no new account.
     */
    shopId: bigint('shop_id', { mode: 'number' }).references(() => shops.id),
    ...version,
    ...timestamps,
    updatedBy: uuid('updated_by').references(() => appUsers.id),
  },
  (table) => [
    uniqueIndex('bank_accounts_remote_uq').on(table.linkId, table.remoteId),
    index('bank_accounts_shop_idx').on(table.shopId),
    check('bank_accounts_currency', sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      'bank_accounts_name_len',
      sql`char_length(${table.name}) between 1 and 200 and (${table.institution} is null or char_length(${table.institution}) between 1 and 200)`,
    ),
    check(
      'bank_accounts_read_error_len',
      sql`${table.readError} is null or char_length(${table.readError}) between 1 and 300`,
    ),
  ],
);

/**
 * Each balance an account reported, kept as it came: a new row only when the
 * figure or its date changed. Never changed and never deleted.
 */
export const bankBalances = pgTable(
  'bank_balances',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    accountId: bigint('account_id', { mode: 'number' })
      .notNull()
      .references(() => bankAccounts.id),
    balanceCents: bigint('balance_cents', { mode: 'number' }).notNull(),
    availableCents: bigint('available_cents', { mode: 'number' }),
    balanceAt: timestamp('balance_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('bank_balances_account_idx').on(table.accountId, table.balanceAt)],
);

/**
 * A key the owner gives Claude (Claude Code or Claude Desktop on a computer in
 * the business's tailnet) to read the books through Statcat's MCP service.
 * Shown once and kept only as a hash, which the application role cannot
 * select; claude_key_check() answers for a presented key. A key reads only
 * the kinds of records its scopes name, in its shops (or every shop its maker
 * works in), until it expires or is revoked. It is never deleted.
 */
export const claudeKeys = pgTable(
  'claude_keys',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /** What the owner calls it, such as the computer it is on. */
    label: text('label').notNull(),
    /** sha256 of the key, base64url. */
    tokenHash: text('token_hash').notNull(),
    /** The key's last four characters, so the owner can tell keys apart. */
    tokenHint: text('token_hint').notNull(),
    madeBy: uuid('made_by')
      .notNull()
      .references(() => appUsers.id),
    /** Every shop its maker works in, including shops added later. */
    allShops: boolean('all_shops').notNull().default(false),
    /** books, stock, owed, pay, bank, drafts. */
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => appUsers.id),
    revokeReason: text('revoke_reason'),
    ...version,
    ...timestamps,
  },
  (table) => [
    uniqueIndex('claude_keys_token_hash_uq').on(table.tokenHash),
    index('claude_keys_made_by_idx').on(table.madeBy),
    check('claude_keys_label_len', sql`char_length(${table.label}) between 1 and 80`),
    check('claude_keys_token_hash_form', sql`${table.tokenHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check('claude_keys_token_hint_form', sql`${table.tokenHint} ~ '^[A-Za-z0-9_-]{4}$'`),
    check(
      'claude_keys_scopes_known',
      sql`cardinality(${table.scopes}) >= 1 and ${table.scopes} <@ array['books','stock','owed','pay','bank','drafts']::text[]`,
    ),
    check(
      'claude_keys_expiry_window',
      sql`${table.expiresAt} > ${table.createdAt} and ${table.expiresAt} <= ${table.createdAt} + interval '366 days'`,
    ),
    check(
      'claude_keys_revoked_whole',
      sql`(${table.revokedAt} is null and ${table.revokedBy} is null and ${table.revokeReason} is null) or (${table.revokedAt} is not null and char_length(${table.revokeReason}) between 1 and 300)`,
    ),
  ],
);

/** The shops a key that is not for every shop reads. Fixed when the key is made. */
export const claudeKeyShops = pgTable(
  'claude_key_shops',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    keyId: bigint('key_id', { mode: 'number' })
      .notNull()
      .references(() => claudeKeys.id),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('claude_key_shops_uq').on(table.keyId, table.shopId),
    index('claude_key_shops_shop_idx').on(table.shopId),
  ],
);

/**
 * A change an assistant proposed with a key that may draft (migration 0037):
 * a new expense, a correction or a void. It changes nothing until a person
 * signed in to Statcat opens it, checks it and confirms it, which saves it
 * through the usual form as that person. Open for 48 hours; then confirmed,
 * discarded or simply expired. Never deleted, and fixed once closed.
 */
export const claudeDrafts = pgTable(
  'claude_drafts',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    keyId: bigint('key_id', { mode: 'number' })
      .notNull()
      .references(() => claudeKeys.id),
    /** The key's maker, as whom the assistant reads. */
    madeBy: uuid('made_by')
      .notNull()
      .references(() => appUsers.id),
    shopId: bigint('shop_id', { mode: 'number' })
      .notNull()
      .references(() => shops.id),
    /** expense (a new one), correct or void. */
    kind: text('kind').notNull(),
    /** For a correction or void: the entry, as lib/corrections/kinds.ts names it. */
    entryKind: text('entry_kind'),
    entryId: bigint('entry_id', { mode: 'number' }),
    /** The entry's version when proposed: a change since refuses the draft. */
    entryVersion: integer('entry_version'),
    /** What to save: an expense's fields, or a correction's form values. */
    proposal: jsonb('proposal').notNull(),
    /** Why, in the assistant's words; a correction or void needs one. */
    reason: text('reason'),
    /** Saving a drafted expense twice saves it once. */
    idempotencyKey: uuid('idempotency_key').notNull().defaultRandom(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => appUsers.id),
    /** confirmed or discarded. */
    outcome: text('outcome'),
    closeNote: text('close_note'),
    ...version,
    ...timestamps,
  },
  (table) => [
    index('claude_drafts_key_idx').on(table.keyId),
    index('claude_drafts_shop_idx').on(table.shopId),
    uniqueIndex('claude_drafts_idempotency_uq').on(table.idempotencyKey),
    check('claude_drafts_kind_known', sql`${table.kind} in ('expense','correct','void')`),
    check(
      'claude_drafts_entry_whole',
      sql`(${table.kind} = 'expense' and ${table.entryKind} is null and ${table.entryId} is null and ${table.entryVersion} is null) or (${table.kind} <> 'expense' and ${table.entryKind} is not null and ${table.entryId} is not null and ${table.entryVersion} is not null)`,
    ),
    check('claude_drafts_proposal_object', sql`jsonb_typeof(${table.proposal}) = 'object'`),
    check(
      'claude_drafts_reason_len',
      sql`(${table.reason} is null and ${table.kind} = 'expense') or char_length(${table.reason}) between 3 and 500`,
    ),
    check(
      'claude_drafts_closed_whole',
      sql`(${table.closedAt} is null and ${table.closedBy} is null and ${table.outcome} is null and ${table.closeNote} is null) or (${table.closedAt} is not null and ${table.closedBy} is not null and ${table.outcome} in ('confirmed','discarded') and (${table.closeNote} is null or char_length(${table.closeNote}) between 1 and 300))`,
    ),
  ],
);
