import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { closeDatabase } from '@/lib/db/client';
import { endPool } from '@/lib/db/end-pool';
import { resetServerEnvCache } from '@/lib/env';
import { hashSessionToken, SESSION_COOKIE } from '@/lib/auth/session';
import { issueSetupCode } from '@/lib/setup/setup-code';
import { form, redirectOf, request, reset } from '../../unit/actions/harness';
import { emptyInstall, migrateScratchInstall, withDatabase } from '../../fixtures/empty-install';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('next/headers', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));

const actions = await import('@/app/welcome/actions');

/**
 * The /welcome page's actions (app/welcome/actions.ts) on an empty install of
 * their own: the code is checked before the page opens and again when the
 * setup is saved; saving sets up the business and signs the owner straight
 * in; and once any account exists, both send to sign in instead.
 *
 * Every name here is invented, and the owner's password is made for the run.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const SCRATCH = 'statcat_welcome_actions_test';
const PREV = { seq: 4 };
// Strong enough, and unlike anything the business is called.
const PASSWORD = `${randomBytes(12).toString('base64url')}-Qz7`;

let admin: Pool;
let owner: Pool;

function welcome(code: string, fields: Record<string, string> = {}) {
  return form({
    code,
    businessName: 'Lantern Row Provisions',
    businessCurrency: 'CAD',
    businessTimezone: 'America/Toronto',
    ownerName: 'Rae Example',
    ownerEmail: 'rae@example.test',
    ownerPassword: PASSWORD,
    ownerPasswordConfirm: PASSWORD,
    'shop-0-name': 'Canal Street',
    'shop-0-lines': 'Front till\nBack till',
    categories: 'Rent\nSupplies',
    ...fields,
  });
}

const count = async (table: string): Promise<number> =>
  Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await migrateScratchInstall(OWNER_URL, SCRATCH);
  owner = new Pool({ connectionString: withDatabase(OWNER_URL, SCRATCH), max: 2 });
  process.env.DATABASE_URL = withDatabase(APP_URL, SCRATCH);
  resetServerEnvCache();
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  process.env.DATABASE_URL = APP_URL;
  resetServerEnvCache();
  if (owner) await endPool(owner);
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin?.end();
});

beforeEach(async () => {
  reset();
  await emptyInstall(owner);
});

describe('checkCodeAction', () => {
  it('opens the rest of the page for the code just issued', async () => {
    const code = await issueSetupCode(owner);
    expect(await actions.checkCodeAction(PREV, form({ code }))).toEqual({
      seq: 5,
      step: 'business',
    });
  });

  it('refuses a wrong code beside the code', async () => {
    await issueSetupCode(owner);
    const result = await actions.checkCodeAction(PREV, form({ code: 'AAAA-BBBB-CCCC' }));
    expect(result).toMatchObject({ seq: 5, step: 'code' });
    expect(result.fieldErrors?.code).toMatch(/^That is not the setup code/);
  });

  it('turns away something not shaped like a code without counting it', async () => {
    await issueSetupCode(owner);
    for (const code of ['', 'x'.repeat(41), 'not a code']) {
      expect((await actions.checkCodeAction(PREV, form({ code }))).fieldErrors?.code).toBe(
        'Type the 12-character code shown when the install finished.',
      );
    }
    const { rows } = await owner.query<{ failed: number }>(
      'SELECT coalesce(max(failed_count), 0)::int AS failed FROM setup_code',
    );
    expect(rows[0]!.failed).toBe(0);
  });

  it('says when no code has been issued', async () => {
    const result = await actions.checkCodeAction(PREV, form({ code: 'AAAA-BBBB-CCCC' }));
    expect(result.fieldErrors?.code).toMatch(/^No setup code has been issued/);
  });
});

describe('completeWelcomeAction', () => {
  it('sets the business up, signs the owner in, and opens the dashboard', async () => {
    const code = await issueSetupCode(owner);
    expect(await redirectOf(actions.completeWelcomeAction(PREV, welcome(code)))).toBe('/');

    const { rows: users } = await owner.query<{ id: string; role: string; email: string }>(
      'SELECT id::text, role, email FROM app_users',
    );
    expect(users).toEqual([expect.objectContaining({ role: 'owner', email: 'rae@example.test' })]);
    const { rows: shops } = await owner.query<{ name: string }>('SELECT name FROM shops');
    expect(shops).toEqual([{ name: 'Canal Street' }]);

    const token = request.cookies.get(SESSION_COOKIE)!;
    const { rows: sessions } = await owner.query<{ user_id: string }>(
      'SELECT user_id::text FROM sessions WHERE token_hash = $1',
      [hashSessionToken(token)],
    );
    expect(sessions).toEqual([{ user_id: users[0]!.id }]);
    expect(request.revalidated).toEqual(['/']);
  });

  it('sends to sign in once setup is done, from either action', async () => {
    const code = await issueSetupCode(owner);
    await redirectOf(actions.completeWelcomeAction(PREV, welcome(code)));
    reset();
    expect(await redirectOf(actions.completeWelcomeAction(PREV, welcome(code)))).toBe('/login');
    expect(await redirectOf(actions.checkCodeAction(PREV, form({ code })))).toBe('/login');
    expect(await count('app_users')).toBe(1);
    expect(request.cookies.size).toBe(0);
  });

  it('shows the first step with a problem, and sets nothing up', async () => {
    const code = await issueSetupCode(owner);
    const result = await actions.completeWelcomeAction(
      PREV,
      welcome(code, { businessName: ' ', ownerPasswordConfirm: 'something else' }),
    );
    expect(result).toMatchObject({
      seq: 5,
      step: 'business',
      error: 'Check the highlighted fields.',
    });
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual([
      'businessName',
      'ownerPasswordConfirm',
    ]);
    expect(await count('app_users')).toBe(0);
    expect(await count('shops')).toBe(0);
  });

  it('checks the code again when saving, and sends back to it', async () => {
    await issueSetupCode(owner);
    const result = await actions.completeWelcomeAction(PREV, welcome('AAAA-BBBB-CCCC'));
    expect(result).toMatchObject({ seq: 5, step: 'code' });
    expect(result.fieldErrors?.code).toMatch(/^That is not the setup code/);
    expect(await count('app_users')).toBe(0);
    expect(request.cookies.size).toBe(0);
  });

  it('refuses a post from another site before anything else', async () => {
    const code = await issueSetupCode(owner);
    request.crossOrigin = true;
    await expect(actions.completeWelcomeAction(PREV, welcome(code))).rejects.toThrow(
      'Cross-origin',
    );
    expect(await count('app_users')).toBe(0);
  });
});
