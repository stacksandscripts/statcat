import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import { signInShop } from './shop-choice';

/**
 * Setting and changing a password, through the browser.
 *
 * Every account here starts with no password at all and is reached through a
 * setup link, which is also how a real account starts. That avoids computing an
 * scrypt hash inside a Playwright spec, and it means the link flow is exercised
 * rather than described.
 *
 * The token scheme is restated rather than imported from lib/auth/setup-token:
 * a Playwright spec and the application do not share a module loader, and a test
 * that computes the hash independently is the one that notices if the stored
 * scheme ever quietly changes.
 */

// The environment, test database included, comes from playwright.config.ts,
// which refuses to start against anything but a "_test" database.
const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
// Opened in beforeAll, not when the module loads. With fullyParallel a worker
// can run some of this file's tests, move to another file (which runs
// afterAll and ends the pool), then come back for the rest: the module is not
// loaded again, so a module-level pool would already be ended.
let pool: Pool;

test.beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 4 });
});

const FIRST_PASSWORD = 'a-first-chosen-password';
const SECOND_PASSWORD = 'a-second-chosen-password';

const created: string[] = [];

function makeToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: createHash('sha256').update(token).digest('base64url') };
}

/** An account with no password and a live setup link, as a new hire starts. */
async function inviteUser(): Promise<{ email: string; token: string; id: string }> {
  const email = `invited-${randomUUID()}@authtest.local`;
  const { token, hash } = makeToken();
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, setup_token_hash, setup_token_expires_at)
     VALUES ($1, 'member', 'active', $2, now() + interval '1 hour')
     RETURNING id`,
    [email, hash],
  );
  const id = rows[0]!.id;
  created.push(id);
  return { email, token, id };
}

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
}

test.afterAll(async () => {
  if (created.length > 0) {
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [created]);
    // auth_events refuses DELETE even for the owner, so the guard is lifted
    // explicitly — the same way the integration cleanup does it.
    await pool.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
    try {
      await pool.query('DELETE FROM auth_events WHERE user_id = ANY($1::uuid[])', [created]);
    } finally {
      await pool.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
    }
    await pool.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [created]);
  }
  // Cleared, so a later beforeAll in the same worker starts from nothing.
  created.length = 0;
  await pool.end();
});

test('an invited member sets their own password and signs in', async ({ page }) => {
  const { email, token } = await inviteUser();

  await page.goto(`/setup/${token}`);
  // The page names the account, so the person can see the link is theirs.
  await expect(page.getByText(email)).toBeVisible();

  const form = page.getByRole('form', { name: 'Choose your password' });
  await form.getByLabel('New password').fill(FIRST_PASSWORD);
  await form.getByLabel('Confirm password').fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();

  await expect(page).toHaveURL(/\/login\?ready=1/);
  await expect(page.getByRole('status')).toContainText('Password set');

  await signIn(page, email, FIRST_PASSWORD);
  await expect(page).toHaveURL('/');
});

test('a setup link cannot be used twice', async ({ page }) => {
  const { token } = await inviteUser();

  await page.goto(`/setup/${token}`);
  const form = page.getByRole('form', { name: 'Choose your password' });
  await form.getByLabel('New password').fill(FIRST_PASSWORD);
  await form.getByLabel('Confirm password').fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page).toHaveURL(/\/login\?ready=1/);

  // Setting the password consumed the token, so the same link is now inert.
  await page.goto(`/setup/${token}`);
  await expect(page.getByText('This link is not valid.')).toBeVisible();
});

test('an unknown setup link says only that it is not valid', async ({ page }) => {
  const { token } = makeToken();
  await page.goto(`/setup/${token}`);
  await expect(page.getByText('This link is not valid.')).toBeVisible();
  // It must not reveal whether the token, or any account, exists.
  await expect(page.getByRole('form', { name: 'Choose your password' })).toBeHidden();
});

test('a password the owner set must be changed before anything else opens', async ({ page }) => {
  const { email, token, id } = await inviteUser();

  await page.goto(`/setup/${token}`);
  const setup = page.getByRole('form', { name: 'Choose your password' });
  await setup.getByLabel('New password').fill(FIRST_PASSWORD);
  await setup.getByLabel('Confirm password').fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page).toHaveURL(/\/login\?ready=1/);

  // As though the password had been set for them rather than by them.
  await pool.query(`UPDATE app_users SET must_change_password = true WHERE id = $1`, [id]);

  await signIn(page, email, FIRST_PASSWORD);
  await expect(page).toHaveURL('/account/password');

  // The gate holds for every other page, not just the one landed on.
  await page.goto('/reports');
  await expect(page).toHaveURL('/account/password');

  const change = page.getByRole('form', { name: 'Change your password' });
  await change.getByLabel('Current password').fill(FIRST_PASSWORD);
  await change.getByLabel('New password', { exact: true }).fill(SECOND_PASSWORD);
  await change.getByLabel('Confirm new password').fill(SECOND_PASSWORD);
  await page.getByRole('button', { name: 'Change password' }).click();

  // Changing a password ends every session, so signing in again is expected.
  await expect(page).toHaveURL(/\/login\?changed=1/);
  await expect(page.getByRole('status')).toContainText('Password changed');

  await signIn(page, email, SECOND_PASSWORD);
  await expect(page).toHaveURL('/');
});

test('changing a password refuses a wrong current password', async ({ page }) => {
  const { email, token } = await inviteUser();

  await page.goto(`/setup/${token}`);
  const setup = page.getByRole('form', { name: 'Choose your password' });
  await setup.getByLabel('New password').fill(FIRST_PASSWORD);
  await setup.getByLabel('Confirm password').fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page).toHaveURL(/\/login\?ready=1/);

  await signIn(page, email, FIRST_PASSWORD);
  await expect(page).toHaveURL('/');

  await page.goto('/account/password');
  const change = page.getByRole('form', { name: 'Change your password' });
  await change.getByLabel('Current password').fill('not-the-current-password');
  await change.getByLabel('New password', { exact: true }).fill(SECOND_PASSWORD);
  await change.getByLabel('Confirm new password').fill(SECOND_PASSWORD);
  await page.getByRole('button', { name: 'Change password' }).click();

  await expect(change.getByRole('alert')).toContainText('current password is incorrect');
  // Still signed in, and the old password still works.
  await expect(page).toHaveURL('/account/password');
});
