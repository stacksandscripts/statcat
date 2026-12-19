import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import {
  checkSetupCode,
  completeFirstRun,
  reservedCategoryNames,
  setupNeeded,
} from '@/lib/setup/first-run';
import { hashSetupCode, issueSetupCode, normalizeSetupCode } from '@/lib/setup/setup-code';
import type { WelcomeInput } from '@/lib/setup/welcome-input';
import { verifyPassword } from '@/lib/auth/password';
import { hashSessionToken } from '@/lib/auth/session';
import { endPool } from '@/lib/db/end-pool';
import { emptyInstall, migrateScratchInstall, withDatabase } from '../fixtures/empty-install';

/**
 * First-run setup, against an empty install of its own.
 *
 * Builds a scratch database from the migrations, as a customer's install
 * starts, and works through it as the app does: the setup functions are
 * called on the application role's connection, the code is issued on the
 * schema owner's, as `npm run setup -- code` does.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_first_run_test';

let admin: Pool;
let owner: Pool;
let app: Pool;

const META = { ipAddress: '100.64.0.9', userAgent: 'first-run test' };

/** Invented values only. */
function input(code: string, overrides: Partial<WelcomeInput> = {}): WelcomeInput {
  return {
    code,
    business: { name: 'Hollow Pine Provisions', currency: 'CAD', timezone: 'America/Toronto' },
    owner: {
      name: 'Ari Example',
      email: 'ari@example.test',
      password: 'invented-correct-horse-42',
    },
    shops: [{ name: 'Harbour Street', lines: ['Front till', 'Back till'] }],
    features: { packs: true, stock: true, credit: true, loans: true },
    categories: ['Rent', 'Supplies'],
    payCategory: null,
    stockCategories: [],
    ...overrides,
  };
}

const count = async (sql: string, values: unknown[] = []): Promise<number> => {
  const { rows } = await owner.query<{ n: string }>(sql, values);
  return Number(rows[0]!.n);
};

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await migrateScratchInstall(OWNER_URL, SCRATCH);
  owner = new Pool({ connectionString: withDatabase(OWNER_URL, SCRATCH), max: 2 });
  app = new Pool({ connectionString: withDatabase(APP_URL, SCRATCH), max: 3 });
}, 120_000);

afterAll(async () => {
  if (app) await endPool(app);
  if (owner) await endPool(owner);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin?.end();
});

beforeEach(() => emptyInstall(owner));

describe('first-run setup', () => {
  it('is open on an empty install, and sets the whole business up at once', async () => {
    expect(await setupNeeded(app)).toBe(true);
    const code = await issueSetupCode(owner);

    const result = await completeFirstRun(input(code), META, app);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { rows: users } = await owner.query(
      'SELECT id, email, role, status, display_name, password_hash, must_change_password FROM app_users',
    );
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: result.userId,
      email: 'ari@example.test',
      role: 'owner',
      status: 'active',
      display_name: 'Ari Example',
      must_change_password: false,
    });
    expect(await verifyPassword('invented-correct-horse-42', users[0].password_hash)).toBe(true);

    const { rows: settings } = await owner.query(
      'SELECT name, currency, timezone, created_by FROM business_settings',
    );
    expect(settings).toEqual([
      {
        name: 'Hollow Pine Provisions',
        currency: 'CAD',
        timezone: 'America/Toronto',
        created_by: result.userId,
      },
    ]);

    const { rows: lines } = await owner.query(
      `SELECT s.name AS shop, l.name AS line FROM revenue_lines l JOIN shops s ON s.id = l.shop_id
        ORDER BY l.sort_order`,
    );
    expect(lines).toEqual([
      { shop: 'Harbour Street', line: 'Front till' },
      { shop: 'Harbour Street', line: 'Back till' },
    ]);
    const { rows: categories } = await owner.query(
      'SELECT name FROM expense_categories WHERE system_key IS NULL ORDER BY sort_order',
    );
    expect(categories.map((row) => row.name)).toEqual(['Rent', 'Supplies']);

    // Signed straight in, in the one shop.
    const { rows: sessions } = await owner.query(
      'SELECT user_id, shop_id FROM sessions WHERE token_hash = $1',
      [hashSessionToken(result.token)],
    );
    expect(sessions).toEqual([{ user_id: result.userId, shop_id: result.shopIds[0] }]);

    // The owner's own work in the audit trail, and the code's hash nowhere in it.
    expect(
      await count(
        `SELECT count(*) AS n FROM revenue_audit
          WHERE table_name IN ('business_settings', 'shops', 'revenue_lines') AND actor_id = $1`,
        [result.userId],
      ),
    ).toBe(4);
    expect(
      await count(`SELECT count(*) AS n FROM revenue_audit WHERE row_after ? 'code_hash'`),
    ).toBe(0);
    expect(
      await count(`SELECT count(*) AS n FROM auth_events WHERE event = 'setup_completed'`),
    ).toBe(1);

    expect(await setupNeeded(app)).toBe(false);
  });

  it('puts the owner in no shop when setup made several, so they are asked', async () => {
    const code = await issueSetupCode(owner);
    const result = await completeFirstRun(
      input(code, {
        shops: [
          { name: 'Harbour Street', lines: [] },
          { name: 'Mill Lane', lines: [] },
        ],
      }),
      META,
      app,
    );
    expect(result.ok && result.shopIds).toHaveLength(2);
    if (!result.ok) return;
    const { rows } = await owner.query('SELECT shop_id FROM sessions WHERE token_hash = $1', [
      hashSessionToken(result.token),
    ]);
    expect(rows).toEqual([{ shop_id: null }]);
    const { rows: tones } = await owner.query('SELECT tone FROM shops ORDER BY id');
    expect(tones).toEqual([{ tone: 1 }, { tone: 2 }]);
  });

  it('keeps the features the owner chose', async () => {
    const code = await issueSetupCode(owner);
    const features = { packs: false, stock: true, credit: false, loans: false };
    const result = await completeFirstRun(input(code, { features }), META, app);
    expect(result.ok).toBe(true);
    const { rows } = await owner.query(
      `SELECT feature_packs AS packs, feature_stock AS stock, feature_credit AS credit,
              feature_loans AS loans FROM business_settings`,
    );
    expect(rows).toEqual([features]);
  });

  it('refuses Credit without Products & stock (SC034), leaving nothing behind', async () => {
    const code = await issueSetupCode(owner);
    const features = { packs: true, stock: false, credit: true, loans: true };
    await expect(completeFirstRun(input(code, { features }), META, app)).rejects.toMatchObject({
      code: 'SC034',
    });
    expect(await count('SELECT count(*) AS n FROM app_users')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM business_settings')).toBe(0);
  });

  it('refuses Packs without Products & stock (SC034): pack receipts name products', async () => {
    const code = await issueSetupCode(owner);
    const features = { packs: true, stock: false, credit: false, loans: true };
    await expect(completeFirstRun(input(code, { features }), META, app)).rejects.toMatchObject({
      code: 'SC034',
    });
    expect(await count('SELECT count(*) AS n FROM business_settings')).toBe(0);
  });

  it('refuses once any account exists, even with the right code', async () => {
    const code = await issueSetupCode(owner);
    await owner.query(
      `INSERT INTO app_users (email, role, status) VALUES ('member@example.test', 'member', 'active')`,
    );
    expect(await setupNeeded(app)).toBe(false);
    expect(await checkSetupCode(code, META, app)).toBe('done');
    expect(await completeFirstRun(input(code), META, app)).toEqual({ ok: false, status: 'done' });
    expect(await count('SELECT count(*) AS n FROM shops')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM business_settings')).toBe(0);
  });

  it('refuses a second setup with the code the first one used', async () => {
    const code = await issueSetupCode(owner);
    expect((await completeFirstRun(input(code), META, app)).ok).toBe(true);
    const again = await completeFirstRun(
      input(code, {
        owner: { name: 'Other', email: 'other@example.test', password: 'another-invented-pass-9' },
      }),
      META,
      app,
    );
    expect(again).toEqual({ ok: false, status: 'done' });
    expect(await count('SELECT count(*) AS n FROM app_users')).toBe(1);
  });

  it('refuses the database function directly once an account exists (SC031)', async () => {
    const code = await issueSetupCode(owner);
    await owner.query(
      `INSERT INTO app_users (email, role, status) VALUES ('member@example.test', 'member', 'active')`,
    );
    await expect(
      app.query(`SELECT setup_create_owner($1, 'x@example.test', 'X', 'hash', NULL, NULL)`, [
        hashSetupCode(normalizeSetupCode(code)!),
      ]),
    ).rejects.toMatchObject({ code: 'SC031' });
  });

  it('refuses the database function with a wrong code (SC032)', async () => {
    await issueSetupCode(owner);
    await expect(
      app.query(`SELECT setup_create_owner($1, 'x@example.test', 'X', 'hash', NULL, NULL)`, [
        hashSetupCode('AAAAAAAAAAAA'),
      ]),
    ).rejects.toMatchObject({ code: 'SC032' });
    expect(await count('SELECT count(*) AS n FROM app_users')).toBe(0);
  });

  it('counts wrong codes, locks after five, and a new code clears the lock', async () => {
    const code = await issueSetupCode(owner);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(await checkSetupCode('AAAA-AAAA-AAAA', META, app)).toBe('wrong');
    }
    expect(await checkSetupCode('AAAA-AAAA-AAAA', META, app)).toBe('locked');
    // Locked: even the right code is refused, and setup cannot be completed.
    expect(await checkSetupCode(code, META, app)).toBe('locked');
    expect(await completeFirstRun(input(code), META, app)).toEqual({
      ok: false,
      status: 'locked',
    });
    expect(
      await count(`SELECT count(*) AS n FROM auth_events WHERE event = 'setup_code_failure'`),
    ).toBe(4);
    expect(await count(`SELECT count(*) AS n FROM auth_events WHERE event = 'setup_locked'`)).toBe(
      1,
    );

    const fresh = await issueSetupCode(owner);
    expect(await checkSetupCode(code, META, app)).toBe('wrong');
    expect(await checkSetupCode(fresh, META, app)).toBe('ok');
  });

  it('lifts the lock after fifteen minutes', async () => {
    const code = await issueSetupCode(owner);
    for (let attempt = 1; attempt <= 5; attempt += 1)
      await checkSetupCode('AAAA-AAAA-AAAA', META, app);
    expect(await checkSetupCode(code, META, app)).toBe('locked');
    await owner.query(`UPDATE setup_code SET locked_until = now() - interval '1 second'`);
    expect(await checkSetupCode(code, META, app)).toBe('ok');
  });

  it('refuses a code that has run out', async () => {
    const code = await issueSetupCode(owner, new Date(Date.now() - 25 * 60 * 60 * 1000));
    expect(await checkSetupCode(code, META, app)).toBe('expired');
    expect(await completeFirstRun(input(code), META, app)).toEqual({
      ok: false,
      status: 'expired',
    });
  });

  it('says when no code has been issued', async () => {
    expect(await checkSetupCode('ABCD-EFGH-JK23', META, app)).toBe('none');
  });

  it('keeps the code away from the application role', async () => {
    await issueSetupCode(owner);
    await expect(app.query('SELECT * FROM setup_code')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query(`UPDATE setup_code SET failed_count = 0`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      app.query(`INSERT INTO setup_code (code_hash, expires_at) VALUES ('x', now())`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('leaves nothing behind when part of the setup is refused', async () => {
    const code = await issueSetupCode(owner);
    // A timezone the database does not know (SC026) fails the settings, after
    // the owner was created in the same transaction.
    await expect(
      completeFirstRun(
        input(code, { business: { name: 'Invented', currency: 'USD', timezone: 'Mars/Olympus' } }),
        META,
        app,
      ),
    ).rejects.toMatchObject({ code: 'SC026' });
    expect(await count('SELECT count(*) AS n FROM app_users')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM shops')).toBe(0);
    expect(await setupNeeded(app)).toBe(true);
    // The code is still good: nothing was used up.
    expect(await checkSetupCode(code, META, app)).toBe('ok');
  });

  it('will not issue a code once an account exists', async () => {
    await owner.query(
      `INSERT INTO app_users (email, role, status) VALUES ('owner@example.test', 'owner', 'active')`,
    );
    await expect(issueSetupCode(owner)).rejects.toThrow(/already done/);
  });

  it('marks the category staff pay is filed under, and only that one', async () => {
    const code = await issueSetupCode(owner);
    const result = await completeFirstRun(
      input(code, { categories: ['Rent', 'Wages', 'Supplies'], payCategory: 'wages' }),
      META,
      app,
    );
    expect(result.ok).toBe(true);
    const { rows } = await owner.query(
      'SELECT name, pays_staff FROM expense_categories WHERE system_key IS NULL ORDER BY sort_order',
    );
    expect(rows).toEqual([
      { name: 'Rent', pays_staff: false },
      { name: 'Wages', pays_staff: true },
      { name: 'Supplies', pays_staff: false },
    ]);
  });

  it('marks the categories stock bought is filed under, so profit counts them as cost of goods', async () => {
    const code = await issueSetupCode(owner);
    const result = await completeFirstRun(
      input(code, {
        categories: ['Rent', 'Wages', 'Ingredients', 'Drinks'],
        payCategory: 'Wages',
        stockCategories: ['ingredients', 'Drinks'],
      }),
      META,
      app,
    );
    expect(result.ok).toBe(true);
    const { rows } = await owner.query(
      'SELECT name, buys_stock FROM expense_categories WHERE system_key IS NULL ORDER BY sort_order',
    );
    expect(rows).toEqual([
      { name: 'Rent', buys_stock: false },
      { name: 'Wages', buys_stock: false },
      { name: 'Ingredients', buys_stock: true },
      { name: 'Drinks', buys_stock: true },
    ]);
  });

  it('lists the categories the install keeps for itself', async () => {
    expect(await reservedCategoryNames(app)).toEqual(['Bad debt']);
  });
});
