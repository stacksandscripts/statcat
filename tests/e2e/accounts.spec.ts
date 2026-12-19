import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { signInShop } from './shop-choice';

/**
 * The accounts screen, through the browser.
 *
 * What is worth proving here is the split: an owner can hand out access, an
 * administrator can take it away, and an administrator cannot hand it out. The
 * database enforces all of that on its own — these confirm the interface agrees
 * with it, rather than offering work that would be refused.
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

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? 'e2e-owner@authtest.local';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@authtest.local';
const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const created: string[] = [];

/** Opens management from the matching account row. */
async function openPanelFor(page: Page, email: string) {
  const directory = page.getByRole('table', { name: /Every account/ });
  await directory.getByRole('link', { name: new RegExp(email) }).click();
  return page.getByRole('region', { name: 'Account details' });
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

/** A throwaway account to act on, so the shared fixtures are never disturbed. */
async function makeMember(): Promise<{ id: string; email: string }> {
  const email = `subject-${randomUUID()}@authtest.local`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, display_name)
     VALUES ($1, 'member', 'active', 'Test Subject') RETURNING id`,
    [email],
  );
  const id = rows[0]!.id;
  created.push(id);
  return { id, email };
}

test.afterAll(async () => {
  // Anything the owner created through the interface during these tests too.
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM app_users WHERE email LIKE 'invited-via-ui-%@authtest.local'`,
  );
  const ids = [...created, ...rows.map((row) => row.id)];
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
  // Cleared, so a later beforeAll in the same worker starts from nothing.
  created.length = 0;
  await pool.end();
});

test('an owner can add an account and is given a one-time link', async ({ page }) => {
  const email = `invited-via-ui-${randomUUID()}@authtest.local`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/users');

  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add an account' });
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Name').fill('Invited Person');
  await form.getByLabel('Role').selectOption('member');
  // Which shops they work at (migration 0018): there is no default with two.
  await form.getByLabel('Every shop').check();
  await page.getByRole('button', { name: 'Create and get a link' }).click();

  // The link is shown once because only its hash is stored.
  const link = page.getByRole('status').filter({ hasText: '/setup/' });
  await expect(link).toBeVisible();
  await expect(link).toContainText(email);

  // And the account is now visibly waiting on that link.
  await page
    .getByRole('dialog', { name: 'Add an account' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await expect(page.getByRole('cell', { name: new RegExp(email) })).toBeVisible();
});

test('an administrator is not offered account creation at all', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/users');

  // The list is an administrator's to see...
  await expect(page.getByRole('heading', { name: 'Who has access' })).toBeVisible();
  // ...but granting access is not offered, because it would be refused.
  await expect(page.getByRole('button', { name: 'Add account', exact: true })).toBeHidden();
  await expect(page.getByRole('form', { name: 'Add an account' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Change role' })).toHaveCount(0);
});

test('a member cannot reach the accounts screen', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/users');
  await expect(page.getByRole('heading', { name: 'Who has access' })).toHaveCount(0);
});

test('an administrator can suspend a member, which ends their access', async ({ page }) => {
  const subject = await makeMember();
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/users');

  const panel = await openPanelFor(page, subject.email);
  await panel.getByRole('button', { name: 'Suspend access' }).click();

  // The button on the page only asks. The question names the person, opens
  // with the way out focused, and nothing has changed until it is answered.
  const ask = page.getByRole('dialog', { name: 'Suspend Test Subject?' });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Keep access' })).toBeFocused();
  const before = await pool.query<{ status: string }>(
    'SELECT status FROM app_users WHERE id = $1',
    [subject.id],
  );
  expect(before.rows[0]!.status).toBe('active');

  // Backing away leaves the account as it was.
  await ask.getByRole('button', { name: 'Keep access' }).click();
  await expect(ask).toBeHidden();
  await expect(panel.getByText('Suspended', { exact: true })).toHaveCount(0);

  await panel.getByRole('button', { name: 'Suspend access' }).click();
  await ask.getByRole('button', { name: 'Suspend Test Subject', exact: true }).click();
  await expect(panel.getByText('Access suspended. They were not signed in.')).toBeVisible();

  // Wait for the status to change before checking the stored account.
  await expect(panel.getByText('Suspended', { exact: true })).toBeVisible();

  // Then confirm in the database, which is the claim worth making: the screen
  // agreeing with itself would prove nothing.
  const { rows } = await pool.query<{ status: string }>(
    'SELECT status FROM app_users WHERE id = $1',
    [subject.id],
  );
  expect(rows[0]!.status).toBe('inactive');
});

test('nobody can suspend their own account', async ({ page }) => {
  // The database guards only the last owner; this is the guard against the
  // simpler mistake of locking yourself out.
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/users');

  const own = await openPanelFor(page, ADMIN_EMAIL);
  await expect(own.getByRole('button', { name: 'Suspend access' })).toBeDisabled();
  await expect(own.getByText('You cannot suspend your own account.')).toBeVisible();
});

test('ending a session asks first', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/users');
  const own = await openPanelFor(page, ADMIN_EMAIL);
  await own.getByRole('button', { name: 'End session' }).first().click();
  const ask = page.getByRole('dialog', { name: /^End this session for / });
  await expect(ask.getByRole('button', { name: 'Leave it signed in' })).toBeFocused();
  await ask.getByRole('button', { name: 'Leave it signed in' }).click();
  await expect(ask).toBeHidden();
  // Still signed in: nothing was ended.
  await page.reload();
  await expect(page.getByRole('region', { name: 'Account details' })).toBeVisible();
});
