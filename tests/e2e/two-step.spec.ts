import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { hashPassword } from '../../lib/auth/password';
import { stepAt, totpCode } from '../../lib/auth/totp';
import { signInShop } from './shop-choice';

/**
 * Two-step sign-in through the browser: setting it up from the account's own
 * security page, then signing in with a code and with a recovery code.
 *
 * An account of its own, so no other spec's sign-in meets a code page.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
const PASSWORD = 'a-two-step-test-password';
let pool: Pool;
const created: string[] = [];

test.beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 2 });
});

test.afterAll(async () => {
  if (created.length > 0) {
    const ids = [created];
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', ids);
    for (const table of ['sign_in_challenges', 'recovery_codes', 'two_step_secrets']) {
      await pool.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
      try {
        await pool.query(`DELETE FROM ${table} WHERE user_id = ANY($1::uuid[])`, ids);
      } finally {
        await pool.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
      }
    }
    await pool.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
    try {
      await pool.query('DELETE FROM auth_events WHERE user_id = ANY($1::uuid[])', ids);
    } finally {
      await pool.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
    }
    await pool.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', ids);
    created.length = 0;
  }
  await pool.end();
});

async function makeUser(): Promise<string> {
  const email = `two-step-${randomUUID()}@authtest.local`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at)
     VALUES ($1, 'member', 'active', $2, now()) RETURNING id`,
    [email, await hashPassword(PASSWORD)],
  );
  created.push(rows[0]!.id);
  return email;
}

async function enterPassword(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).first().click({ force: true });
  await expect(page).toHaveURL(/\/login/);
}

test('an account sets up two-step sign-in, then signs in with a code and a recovery code', async ({
  page,
}) => {
  const email = await makeUser();
  await enterPassword(page, email);
  await signInShop(page);
  await expect(page).toHaveURL('/');

  await page.goto('/account/security');
  await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  const secret = (await page.locator('.two-step-key').innerText()).replace(/\s/g, '');

  await page.getByLabel('Code from the app').fill(totpCode(secret, stepAt(new Date())));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  const codes = page.getByRole('list', { name: 'Recovery codes' }).locator('code');
  await expect(codes).toHaveCount(10);
  const recovery = await codes.first().innerText();
  await page.getByRole('link', { name: 'I have saved them' }).click();
  await expect(page).toHaveURL('/');

  // The password alone now leads to the code page, not the dashboard.
  await signOut(page);
  await enterPassword(page, email);
  await expect(page).toHaveURL(/\/login\/two-step/);
  // The same sign as the password step: Statcat's logo, the date and the name.
  await expect(page.getByRole('img', { name: 'Statcat', exact: true })).toBeVisible();
  await expect(page.locator('.signin-date')).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();

  await page.getByLabel('Code').fill('000000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('form .error')).toContainText('That code is not right. 4 tries left');

  // The next step's code: the one used to set up has been spent.
  await page.getByLabel('Code').fill(totpCode(secret, stepAt(new Date()) + 1));
  await page.getByRole('button', { name: 'Continue' }).click();
  // The shop is asked after both steps.
  await signInShop(page);
  await expect(page).toHaveURL('/');

  await signOut(page);
  await enterPassword(page, email);
  await page.getByLabel('Code').fill(recovery);
  await page.getByRole('button', { name: 'Continue' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');

  await page.goto('/account/security');
  await expect(page.getByText('You have 9 unused recovery codes.')).toBeVisible();
});

test('the code page sends anyone without a sign-in in progress back to sign in', async ({
  page,
}) => {
  await page.goto('/login/two-step');
  await expect(page).toHaveURL('/login?again=1');
  await expect(page.getByRole('status')).toContainText('That sign-in has ended');
});
