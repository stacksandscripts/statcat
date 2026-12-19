import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, OWNER_EMAIL } from './seed-users';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';

/**
 * Bank balances (migration 0035): the owner starts from Settings, sees each
 * account and a total, and hides one from the page. Nobody else has the
 * page or the link. SimpleFIN is never reached: the connection is written
 * straight into the test database, already checked, so the page has no
 * reason to ask. Every bank, account and figure is invented.
 *
 * Runs in the serial "settings" project, because an open connection adds the
 * Bank link to every page the owner opens.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

function pool(): Pool {
  return new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
}

async function sweep(db: Pool): Promise<void> {
  for (const table of ['bank_balances', 'bank_accounts', 'bank_links']) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await db.query(`DELETE FROM ${table}`);
    await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
}

/** An open, freshly checked connection with three invented accounts. */
async function seedConnection(db: Pool): Promise<void> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO bank_links (access_sealed, checked_at) VALUES ($1, now()) RETURNING id`,
    [`v1.${randomBytes(48).toString('base64url')}`],
  );
  const link = rows[0]!.id;
  const accounts: [string, string, string, number | null, number | null][] = [
    ['E2E-CHK', 'Operating account', 'USD', 482_150, 470_000],
    ['E2E-CARD', 'Card ending 0000', 'USD', -61_240, null],
    ['E2E-RES', 'Reserve savings', 'USD', 1_250_000, 1_250_000],
  ];
  for (const [remote, name, currency, balance, available] of accounts) {
    await db.query(
      `INSERT INTO bank_accounts (link_id, remote_id, institution, name, currency,
                                  balance_cents, available_cents, balance_at)
       VALUES ($1, $2, 'Example Community Bank', $3, $4, $5, $6, now() - interval '3 hours')`,
      [link, remote, name, currency, balance, available],
    );
  }
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test.beforeEach(async () => {
  const db = pool();
  try {
    await sweep(db);
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pool();
  try {
    await sweep(db);
  } finally {
    await db.end();
  }
});

test('the owner starts from Settings, and a token that is not one is refused', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await expect(nav(page).getByRole('link', { name: 'Bank', exact: true })).toHaveCount(0);

  await page.goto('/settings');
  const panel = page.getByRole('region', { name: 'Bank balances' });
  await panel.getByRole('link', { name: 'Connect a bank' }).click();
  await page.waitForURL('/bank');
  await expect(page.getByRole('heading', { level: 1, name: 'Bank' })).toBeVisible();

  const form = page.getByRole('form', { name: 'Connect a bank' });
  // The steps and the token sit side by side at desk width, not in a third
  // of the page.
  const steps = (await page.locator('.bank-steps').boundingBox())!;
  const token = (await form.getByLabel('Setup token').boundingBox())!;
  expect(token.x).toBeGreaterThanOrEqual(steps.x + steps.width);
  expect(token.y).toBeLessThan(steps.y + steps.height);
  await form.getByLabel('Setup token').fill('this is not a token');
  await form.getByRole('button', { name: 'Connect' }).click();
  await expect(form.getByText('That is not a SimpleFIN setup token.')).toBeVisible();
  // Kept, so it can be corrected rather than pasted again.
  await expect(form.getByLabel('Setup token')).toHaveValue('this is not a token');
});

test('the owner sees every account and a total, and hides one from the page', async ({ page }) => {
  const db = pool();
  try {
    await seedConnection(db);
  } finally {
    await db.end();
  }
  await signIn(page, OWNER_EMAIL);
  await nav(page).getByRole('link', { name: 'Bank', exact: true }).click();
  await page.waitForURL('/bank');

  const totals = page.getByRole('region', { name: 'Bank totals' });
  await expect(totals).toContainText('$16,709.10');
  await expect(totals).toContainText('3 of 3');
  const accounts = page.getByRole('table', { name: /Each account SimpleFIN reports/ });
  await expect(accounts.getByRole('row')).toHaveCount(4);
  await expect(accounts).toContainText('Example Community Bank');
  await expect(page.getByRole('button', { name: 'Check now' })).toBeDisabled();

  // Hiding takes the account off the page altogether, not only out of the
  // total; it waits, folded away, under Connection to be shown again.
  await page.getByRole('button', { name: 'Hide Card ending 0000' }).click();
  await expect(totals).toContainText('$17,321.50');
  await expect(totals).toContainText('2 of 3');
  await expect(accounts.getByRole('row')).toHaveCount(3);
  await expect(accounts).not.toContainText('Card ending 0000');
  await expect(page.getByRole('table', { name: /Accounts you hid/ })).toHaveCount(0);
  const showButton = page.getByRole('button', { name: 'Show Card ending 0000' });
  await expect(showButton).toBeHidden();
  await page.getByText('1 account not shown').click();
  await showButton.click();
  await expect(totals).toContainText('$16,709.10');
  await expect(accounts).toContainText('Card ending 0000');
  await expect(page.getByText('1 account not shown')).toHaveCount(0);

  // Each account says whose money it is: one shop, or every shop.
  const operating = page.getByRole('combobox', { name: 'Shop for Operating account' });
  await expect(operating).toHaveValue('all');
  await operating.selectOption({ label: FIRST_SHOP });
  const byShop = page.getByRole('table', { name: /The shown accounts in each shop/ });
  await expect(byShop.getByRole('row', { name: new RegExp(FIRST_SHOP) })).toContainText(
    '$4,821.50',
  );
  await expect(byShop.getByRole('row', { name: /Shared by all shops/ })).toContainText(
    '$11,887.60',
  );
  await page.getByRole('combobox', { name: 'Shop for Reserve savings' }).selectOption({
    label: SECOND_SHOP,
  });
  await expect(byShop.getByRole('row', { name: new RegExp(SECOND_SHOP) })).toContainText(
    '$12,500.00',
  );
  // Saved: a fresh page still shows the choices.
  await page.reload();
  await expect(operating).toHaveValue(/^\d+$/);
  await expect(byShop.getByRole('row', { name: /Shared by all shops/ })).toContainText('-$612.40');

  // Disconnecting asks first, and the way out changes nothing.
  await page.getByRole('button', { name: 'Disconnect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Disconnect the bank?' });
  await dialog.getByRole('button', { name: 'Stay connected' }).click();
  await expect(totals).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await dialog.getByRole('button', { name: 'Disconnect bank' }).click();
  await expect(page.getByRole('form', { name: 'Connect a bank' })).toBeVisible();
});

test('an administrator has no bank balances', async ({ page }) => {
  const db = pool();
  try {
    await seedConnection(db);
  } finally {
    await db.end();
  }
  await signIn(page, ADMIN_EMAIL);
  await expect(nav(page).getByRole('link', { name: 'Bank', exact: true })).toHaveCount(0);
  const response = await page.goto('/bank');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { level: 1, name: 'Bank' })).toHaveCount(0);
});
