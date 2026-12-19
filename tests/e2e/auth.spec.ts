import { expect, test } from '@playwright/test';
import { signInShop } from './shop-choice';

/**
 * The sign-in journey as a member actually experiences it.
 *
 * Credentials come from the environment so the suite runs against a database
 * seeded by tests/e2e/seed-users.ts rather than hard-coding accounts.
 */

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@authtest.local';
const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

test('an anonymous visitor is sent to the sign-in page', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Statcat');
});

test("the sign-in page is the business's sign, dated with the trading day it opens on", async ({
  page,
}) => {
  await page.goto('/login');

  // The sign and the form are each a named region, so a screen reader can move
  // between them; the business's name stays the page's only h1.
  const sign = page.getByRole('region', { name: 'Statcat' });
  await expect(sign.getByRole('heading', { level: 1 })).toHaveText('Statcat');

  // Today on the business's clock, not the server's: the suite runs with the
  // default settings, so that is the install's APP_TIMEZONE.
  const timeZone = process.env.APP_TIMEZONE ?? 'America/New_York';
  const now = new Date();
  const iso = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const long = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
  const day = sign.locator('time');
  await expect(day).toHaveAttribute('datetime', iso);
  await expect(day).toHaveText(long);

  const form = page.getByRole('region', { name: 'Sign in' });
  await expect(form.getByLabel('Email')).toBeVisible();
  // Exactly: the arrow on the button is decoration, not part of its name.
  await expect(form.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

  // The software is credited quietly under the form; the business leads.
  await expect(page.getByText('Powered by Statcat')).toBeVisible();
  // With no logo of the business's own, the tab shows Statcat's cat.
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute('href', /^\/brand\/statcat-mark-32\.png/);
  expect((await page.request.get((await icon.getAttribute('href'))!)).status()).toBe(200);
});

test('a wrong password is refused without revealing which field was wrong', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill('definitely-not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // Scoped to the form: Next renders its own role="alert" route announcer.
  await expect(page.locator('form .error')).toHaveText('Email address or password is incorrect.');
  await expect(page).toHaveURL(/\/login/);
});

test('an unknown address gets the same message as a wrong password', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('nobody@authtest.local');
  await page.getByLabel('Password').fill('definitely-not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.locator('form .error')).toHaveText('Email address or password is incorrect.');
});

test('a member can sign in, is recognised, and can sign out', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);

  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Last fourteen days');
  // The signed-in name lives in the top bar now, not in the page body.
  await expect(page.getByText('E2E Member')).toBeVisible();
  await expect(page.getByText('Administrator')).toHaveCount(0);
  await expect(page.locator('.rail-foot').getByText('Powered by Statcat')).toBeAttached();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);

  // The session is gone, not merely navigated away from.
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test('an administrator is identified as one', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);

  await expect(page.getByText('Administrator')).toBeVisible();
});

test('the session cookie is HttpOnly, Secure and SameSite', async ({ page, context }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');

  const cookie = (await context.cookies()).find((c) => c.name === '__Host-statcat_session');
  expect(cookie, 'session cookie should be set').toBeDefined();
  // Page scripts must never be able to read it.
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.secure).toBe(true);
  expect(cookie!.sameSite).toBe('Lax');
  expect(cookie!.path).toBe('/');
});

test('a signed-in visitor is redirected away from the sign-in page', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');

  await page.goto('/login');
  await expect(page).toHaveURL('/');
});

test('after signing in, the visitor lands where they were headed', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL('/login?next=%2F');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
});
