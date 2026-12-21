import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { endPool } from '@/lib/db/end-pool';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createHash } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { resetServerEnvCache } from '@/lib/env';
import {
  readBusinessSettings,
  readCurrentLogo,
  readSettingsLocks,
  removeLogo,
  replaceLogo,
  saveBusinessSettings,
  saveDefaultTaxRate,
  saveInvoiceDetails,
  saveInvoiceNumbering,
  SettingsRefusedError,
  type SettingsInput,
} from '@/lib/settings/business';

/**
 * The business settings: one row, the owner's alone, with
 * the currency fixed once money is recorded and the ounce once weights are.
 *
 * Whether money or weights exist is a fact about the whole database, and the
 * shared test database is full of other suites' rows, so this builds its own
 * scratch database, as fresh-install.test.ts does. The application code under
 * test connects to it as the application role, exactly as it would to an
 * install's database.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_settings_test';

let admin: Pool;
let db: Pool;
let owner: Principal;
let administrator: Principal;
let shopId: number;

function scratch(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${SCRATCH}`;
  return parsed.toString();
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `settings-${role}@authtest.local`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

/** As an account would act: the same settings the app sets in withActor. */
async function as<T>(principal: Principal, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.actor_id', $1, true)`, [principal.id]);
    await client.query(`SELECT set_config('app.actor_role', $1, true)`, [principal.role]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const INPUT: SettingsInput = {
  name: 'Invented Goods Co',
  shortName: 'Invented',
  currency: 'EUR',
  locale: 'en-IE',
  timezone: 'Europe/Dublin',
  // A day that ends after midnight (migration 0048), saved and read back.
  dayEndsHour: 6,
  gramsPerOunce: 28.35,
  accent: 'teal',
};

/** The smallest PNG there is: its signature and nothing much after. */
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d49444154789c63d0aa48fb0f0003e00208c695c9dc0000000049454e44ae426082',
  'hex',
);

async function settingsVersion(): Promise<number> {
  return (await readBusinessSettings()).version;
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SettingsRefusedError);
  return (error as SettingsRefusedError).reason;
}

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  db = new Pool({ connectionString: scratch(OWNER_URL), max: 2 });
  await migrate(drizzle(db), { migrationsFolder: 'drizzle' });

  // The code under test reads DATABASE_URL; point it at the scratch database.
  process.env.DATABASE_URL = scratch(APP_URL);
  process.env.APP_TIMEZONE = 'America/Chicago';
  resetServerEnvCache();

  owner = await makeUser('owner');
  administrator = await makeUser('admin');
  const shop = await db.query<{ id: number }>(
    `INSERT INTO shops (name) VALUES ('Settings Fixture') RETURNING id::int AS id`,
  );
  shopId = shop.rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  process.env.DATABASE_URL = APP_URL;
  resetServerEnvCache();
  if (db) await endPool(db);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await admin?.end();
});

describe('before the owner saves', () => {
  it('reads the install defaults, with the install’s timezone', async () => {
    expect(await readBusinessSettings()).toEqual({
      name: 'Statcat',
      shortName: null,
      currency: 'USD',
      locale: 'en-US',
      gramsPerOunce: 28,
      timezone: 'America/Chicago',
      dayEndsHour: 0,
      accent: 'sage',
      logoId: null,
      features: { packs: true, stock: true, credit: true, loans: true },
      invoicePrefix: 'INV-',
      invoiceStart: 1001,
      invoiceDetails: {
        legalName: null,
        address: null,
        phone: null,
        email: null,
        taxNumber: null,
        paymentInstructions: null,
        invoiceFooter: null,
      },
      defaultTaxRateId: null,
      pricesIncludeTax: false,
      version: 0,
    });
  });

  it('fixes nothing yet', async () => {
    expect(await readSettingsLocks()).toEqual({
      currency: false,
      gramsPerOunce: false,
      creditOpen: false,
      loansOpen: false,
    });
  });
});

describe('saving', () => {
  it('refuses anyone but the owner, in the database (SC023)', async () => {
    expect(await refusal(saveBusinessSettings(administrator, INPUT, 0))).toBe('owner_only');
    await expect(
      as(administrator, (client) =>
        client.query(`INSERT INTO business_settings (name, timezone) VALUES ('Not yours', 'UTC')`),
      ),
    ).rejects.toMatchObject({ code: 'SC023' });
  });

  it('lets the owner save every setting while nothing is recorded', async () => {
    const saved = await saveBusinessSettings(owner, INPUT, 0);
    expect(saved).toMatchObject({ ...INPUT, version: 1, logoId: null });
    expect(await readBusinessSettings()).toEqual(saved);
  });

  it('audits the change, with who made it', async () => {
    const { rows } = await db.query<{ operation: string; actor_id: string; name: string }>(
      `SELECT operation::text, actor_id::text, row_after->>'name' AS name
         FROM revenue_audit WHERE table_name = 'business_settings' ORDER BY id`,
    );
    expect(rows).toEqual([{ operation: 'INSERT', actor_id: owner.id, name: INPUT.name }]);
  });

  it('refuses a form opened before someone else saved', async () => {
    const version = await settingsVersion();
    await saveBusinessSettings(owner, { ...INPUT, name: 'Renamed Goods Co' }, version);
    expect(await refusal(saveBusinessSettings(owner, INPUT, version))).toBe('stale');
    // A second first save, from a form opened before there was a row.
    expect(await refusal(saveBusinessSettings(owner, INPUT, 0))).toBe('stale');
  });

  it('saves whether product prices include tax, with the invoice default (migration 0050)', async () => {
    expect((await readBusinessSettings()).pricesIncludeTax).toBe(false);
    const version = await settingsVersion();
    expect(await refusal(saveDefaultTaxRate(administrator, null, true, version))).toBe(
      'owner_only',
    );
    const saved = await saveDefaultTaxRate(owner, null, true, version);
    expect(saved).toMatchObject({ pricesIncludeTax: true, defaultTaxRateId: null });
    await saveDefaultTaxRate(owner, null, false, saved.version);
    expect((await readBusinessSettings()).pricesIncludeTax).toBe(false);
  });

  it('refuses a timezone the database does not know (SC026)', async () => {
    const version = await settingsVersion();
    expect(
      await refusal(saveBusinessSettings(owner, { ...INPUT, timezone: 'Mars/Olympus' }, version)),
    ).toBe('unknown_timezone');
  });

  it('keeps to one row', async () => {
    await expect(
      as(owner, (client) =>
        client.query(`INSERT INTO business_settings (id, name, timezone) VALUES (2, 'Two', 'UTC')`),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('cannot be deleted', async () => {
    await expect(db.query('DELETE FROM business_settings')).rejects.toMatchObject({
      code: '23001',
    });
  });
});

describe('what is fixed once used', () => {
  it('fixes grams per ounce once a weight size exists (SC024)', async () => {
    await as(owner, async (client) => {
      const type = await client.query<{ id: number }>(
        `INSERT INTO product_types (name, normalized_key, unit_kind)
         VALUES ('Settings Weight', 'settings weight', 'weight') RETURNING id::int AS id`,
      );
      await client.query(
        `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
         VALUES ($1, 'LB', 'lb', 453.6)`,
        [type.rows[0]!.id],
      );
    });
    expect((await readSettingsLocks()).gramsPerOunce).toBe(true);

    const version = await settingsVersion();
    expect(
      await refusal(saveBusinessSettings(owner, { ...INPUT, gramsPerOunce: 28 }, version)),
    ).toBe('grams_fixed');
    // Everything else can still change.
    await saveBusinessSettings(owner, { ...INPUT, accent: 'plum' }, version);
  });

  it('fixes the currency once money is recorded (SC025)', async () => {
    expect((await readSettingsLocks()).currency).toBe(false);
    await as(owner, (client) =>
      client.query(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents) VALUES ($1, '2160-01-01', 1000)`,
        [shopId],
      ),
    );
    expect((await readSettingsLocks()).currency).toBe(true);

    const version = await settingsVersion();
    expect(await refusal(saveBusinessSettings(owner, { ...INPUT, currency: 'GBP' }, version))).toBe(
      'currency_fixed',
    );
  });
});

describe('the logo', () => {
  it('is the owner’s to set, and served back as stored', async () => {
    expect(
      await refusal(
        replaceLogo(
          administrator,
          { contentType: 'image/png', bytes: PNG },
          await settingsVersion(),
        ),
      ),
    ).toBe('owner_only');

    const saved = await replaceLogo(
      owner,
      { contentType: 'image/png', bytes: PNG },
      await settingsVersion(),
    );
    expect(saved.logoId).not.toBeNull();
    const logo = await readCurrentLogo();
    expect(logo).toEqual({
      contentType: 'image/png',
      bytes: PNG,
      sha256: createHash('sha256').update(PNG).digest('hex'),
    });
  });

  it('refuses a file whose first bytes are not the type it claims', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    expect(
      await refusal(
        replaceLogo(owner, { contentType: 'image/png', bytes: svg }, await settingsVersion()),
      ),
    ).toBe('logo_invalid');
    await expect(
      as(owner, (client) =>
        client.query(
          `INSERT INTO business_logos (content_type, image) VALUES ('image/svg+xml', $1)`,
          [svg],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a file over 512 KB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(512 * 1024)]);
    expect(
      await refusal(
        replaceLogo(owner, { contentType: 'image/png', bytes: big }, await settingsVersion()),
      ),
    ).toBe('logo_invalid');
  });

  it('keeps the image out of the audit trail, and its hash in', async () => {
    const { rows } = await db.query<{ has_image: boolean; sha256: string }>(
      `SELECT row_after ? 'image' AS has_image, row_after->>'sha256' AS sha256
         FROM revenue_audit WHERE table_name = 'business_logos'`,
    );
    expect(rows).toEqual([
      { has_image: false, sha256: createHash('sha256').update(PNG).digest('hex') },
    ]);
  });

  it('is never changed or removed once stored, even by the owner role', async () => {
    await expect(
      db.query(`UPDATE business_logos SET content_type = 'image/jpeg'`),
    ).rejects.toMatchObject({ code: '23001' });
    await expect(db.query('DELETE FROM business_logos')).rejects.toMatchObject({ code: '23001' });
  });

  it('can be taken down, leaving the image stored', async () => {
    const saved = await removeLogo(owner, await settingsVersion());
    expect(saved.logoId).toBeNull();
    expect(await readCurrentLogo()).toBeNull();
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM business_logos');
    expect(rows[0]!.n).toBe(1);
  });
});

describe('invoice details', () => {
  const DETAILS = {
    legalName: 'Invented Goods Company Ltd',
    address: '1 Sample Road\nExample Town',
    phone: '555-0100',
    email: 'accounts@invented.example',
    taxNumber: 'TX-INVENTED',
    paymentInstructions: 'Bank transfer to 00-000 (invented)',
    invoiceFooter: 'Thank you',
  };

  it('are the owner’s to save, once the settings are, at the version opened', async () => {
    expect(await refusal(saveInvoiceDetails(owner, DETAILS, 0))).toBe('not_saved');
    const version = await settingsVersion();
    expect(await refusal(saveInvoiceDetails(administrator, DETAILS, version))).toBe('owner_only');
    const saved = await saveInvoiceDetails(owner, DETAILS, version);
    expect(saved.invoiceDetails).toEqual(DETAILS);
    expect(await refusal(saveInvoiceDetails(owner, DETAILS, version))).toBe('stale');
    const cleared = await saveInvoiceDetails(
      owner,
      { ...DETAILS, legalName: null, invoiceFooter: null },
      saved.version,
    );
    expect(cleared.invoiceDetails).toMatchObject({ legalName: null, invoiceFooter: null });
  });
});

describe('invoice numbering', () => {
  /**
   * An invoice as the app issues one, with one charge on it (an issued
   * invoice keeps a line, SC062); the database gives it its number.
   */
  async function issue(): Promise<string> {
    const { rows } = await as(owner, async (client) => {
      const made = await client.query<{ id: number; number: string }>(
        `INSERT INTO invoices (shop_id, business_date, kind, sequence, number)
         VALUES ($1, current_date, 'cash', 0, '') RETURNING id, number`,
        [shopId],
      );
      await client.query(
        `INSERT INTO bulk_sales
           (shop_id, business_date, charge_label, quantity, unit_price_cents, invoice_id)
         VALUES ($1, current_date, 'Delivery', 1, 500, $2)`,
        [shopId, made.rows[0]!.id],
      );
      return made;
    });
    return rows[0]!.number;
  }

  it('is the owner’s alone to set (SC023)', async () => {
    const version = await settingsVersion();
    expect(
      await refusal(saveInvoiceNumbering(owner, { invoicePrefix: 'X-', invoiceStart: 5 }, 0)),
    ).toBe('not_saved');
    expect(
      await refusal(
        saveInvoiceNumbering(administrator, { invoicePrefix: 'X-', invoiceStart: 5 }, version),
      ),
    ).toBe('owner_only');
  });

  it('starts from the default series, then takes the owner’s prefix and first number', async () => {
    expect(await issue()).toBe('INV-1001');
    expect(await issue()).toBe('INV-1002');
    const saved = await saveInvoiceNumbering(
      owner,
      { invoicePrefix: 'T-', invoiceStart: 5000 },
      await settingsVersion(),
    );
    expect(saved).toMatchObject({ invoicePrefix: 'T-', invoiceStart: 5000 });
    expect(await issue()).toBe('T-5000');
  });

  it('never gives a number twice, even when the first number is set lower', async () => {
    await saveInvoiceNumbering(
      owner,
      { invoicePrefix: 'T-', invoiceStart: 1 },
      await settingsVersion(),
    );
    expect(await issue()).toBe('T-5001');
  });

  it('refuses a prefix that is too long or padded, and a first number out of range', async () => {
    for (const change of [
      "invoice_prefix = 'ABCDEFGHIJKLM'",
      "invoice_prefix = ' T-'",
      'invoice_start = 0',
      'invoice_start = 1000000000',
    ]) {
      await expect(
        as(owner, (client) => client.query(`UPDATE business_settings SET ${change}`)),
      ).rejects.toMatchObject({ code: '23514' });
    }
  });
});

describe('the application role', () => {
  it('may read and write the settings and add logos, and delete nothing', async () => {
    const { rows } = await db.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'statcat_app' AND table_name IN ('business_settings', 'business_logos')
        ORDER BY table_name, privilege_type`,
    );
    expect(rows.map((row) => `${row.table_name}:${row.privilege_type}`)).toEqual([
      'business_logos:INSERT',
      'business_logos:SELECT',
      'business_settings:INSERT',
      'business_settings:SELECT',
      'business_settings:UPDATE',
    ]);
  });
});

describe('shops', () => {
  it('no longer carry a currency or timezone of their own', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'shops' AND column_name IN ('currency', 'timezone')`,
    );
    expect(rows).toEqual([]);
  });
});
