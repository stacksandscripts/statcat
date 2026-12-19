import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { hashPassword } from '../../lib/auth/password.ts';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { signInShop } from './shop-choice';

/**
 * Staff kept to their own shops (migration 0018), through the browser.
 *
 * The owner says which shops someone works at when adding them, and can
 * change it later. Someone kept to one shop cannot sign in to another, is
 * never asked which shop they are at, and sees only their shop's stock
 * entries. Each test uses an account of its own, so the shared fixtures keep
 * working in every shop.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? 'e2e-owner@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

let pool: Pool;
/** This worker's accounts. Workers run side by side, so each removes only its own. */
const createdEmails: string[] = [];

test.beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 3 });
});

test.afterAll(async () => {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM app_users WHERE lower(email) = ANY($1::text[])',
    [createdEmails.map((email) => email.toLowerCase())],
  );
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) {
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [ids]);
    await pool.query('ALTER TABLE user_shops DISABLE TRIGGER user_shops_no_delete');
    try {
      await pool.query('DELETE FROM user_shops WHERE user_id = ANY($1::uuid[])', [ids]);
    } finally {
      await pool.query('ALTER TABLE user_shops ENABLE TRIGGER user_shops_no_delete');
    }
    await pool.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
    try {
      await pool.query('DELETE FROM auth_events WHERE user_id = ANY($1::uuid[])', [ids]);
    } finally {
      await pool.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
    }
    await pool.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [ids]);
  }
  await pool.end();
});

async function shopId(name: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>('SELECT id::int FROM shops WHERE name = $1', [
    name,
  ]);
  return rows[0]!.id;
}

/** A member who signs in with this run's password, kept to these shops. */
async function staffAt(...shops: string[]): Promise<{ id: string; email: string }> {
  const email = `shop-staff-${randomUUID()}@authtest.local`;
  createdEmails.push(email);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at,
                            display_name, all_shops)
     VALUES ($1, 'member', 'active', $2, now(), 'Shop Staff', false) RETURNING id`,
    [email, await hashPassword(PASSWORD)],
  );
  const id = rows[0]!.id;
  for (const shop of shops) {
    await pool.query('INSERT INTO user_shops (user_id, shop_id) VALUES ($1, $2)', [
      id,
      await shopId(shop),
    ]);
  }
  return { id, email };
}

async function signIn(page: Page, email: string, shop: string = FIRST_SHOP): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, shop);
}

test('someone kept to one shop goes straight into it, and is never asked which', async ({
  page,
}) => {
  const { email } = await staffAt(FIRST_SHOP);

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('region', { name: 'Current shop' })).toContainText(FIRST_SHOP);
  await page.goto('/login/shop');
  await expect(page).toHaveURL('/');
  // The shell names the shop but offers no change: there is nowhere to go.
  await expect(page.getByRole('link', { name: /Change/ })).toHaveCount(0);
  await page.goto('/shop');
  await expect(page).toHaveURL('/');
});

test('their stock entries are their shop’s, with no totals across shops', async ({ page }) => {
  const { email } = await staffAt(FIRST_SHOP);
  await signIn(page, email, FIRST_SHOP);
  await expect(page).toHaveURL('/');
  await page.goto('/stock');
  await expect(
    page.getByRole('table', { name: /moved and adjusted, in the shops you work at/ }),
  ).toBeVisible();
  await expect(page.getByText(/in all shops/)).toHaveCount(0);
});

test('the owner chooses the shops when adding someone, and changes them later', async ({
  page,
}) => {
  const email = `shop-staff-${randomUUID()}@authtest.local`;
  createdEmails.push(email);
  await signIn(page, OWNER_EMAIL);
  await expect(page).toHaveURL('/');
  await page.goto('/users');

  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add an account' });
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Role').selectOption('admin');
  // With two shops there is no default: nothing chosen is refused.
  await page.getByRole('button', { name: 'Create and get a link' }).click();
  await expect(form.getByText('Choose the shops they work at, or every shop.')).toBeVisible();
  // The refusal keeps what was typed.
  await expect(form.getByLabel('Email')).toHaveValue(email);
  await expect(form.getByLabel('Role')).toHaveValue('admin');
  await form.getByLabel(SECOND_SHOP, { exact: true }).check();
  await page.getByRole('button', { name: 'Create and get a link' }).click();
  await expect(page.getByRole('status').filter({ hasText: '/setup/' })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add an account' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row.getByRole('cell', { name: SECOND_SHOP, exact: true })).toBeVisible();

  await page
    .getByRole('table', { name: /Every account/ })
    .getByRole('link', { name: new RegExp(email) })
    .click();
  const shops = page.getByRole('region', { name: 'Account shops' });
  await expect(shops.getByLabel(SECOND_SHOP, { exact: true })).toBeChecked();
  await expect(shops.getByLabel(FIRST_SHOP, { exact: true })).not.toBeChecked();
  await shops.getByLabel(FIRST_SHOP, { exact: true }).check();
  await shops.getByLabel(SECOND_SHOP, { exact: true }).uncheck();
  await shops.getByRole('button', { name: 'Save shops' }).click();
  await expect(shops.getByRole('status')).toHaveText(/^Shops saved/);

  const { rows } = await pool.query<{ name: string }>(
    `SELECT s.name FROM app_users u
       JOIN user_shops us ON us.user_id = u.id AND us.ended_at IS NULL
       JOIN shops s ON s.id = us.shop_id
      WHERE lower(u.email) = lower($1)`,
    [email],
  );
  expect(rows.map((row) => row.name)).toEqual([FIRST_SHOP]);

  // An owner's shops are not chosen.
  await page.goto('/users');
  await page
    .getByRole('table', { name: /Every account/ })
    .getByRole('link', { name: new RegExp(OWNER_EMAIL) })
    .click();
  await expect(page.getByRole('region', { name: 'Account shops' })).toContainText(
    'An owner works in every shop.',
  );
});
