import { expect, test, type Browser, type Page } from '@playwright/test';
import { signInShop } from './shop-choice';
import { MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';

/**
 * Feature switches (Phase 4). A feature the owner switches off loses its menu
 * link, and its pages answer 404 rather than only hiding the link; switched
 * back on, it is all there again.
 *
 * Switching a feature changes every page the other specs look at, so this
 * spec runs in the serial "settings" project after all of them
 * (playwright.config.ts), puts every feature back on when it is done, and the
 * global setup clears the settings before each run in case it did not.
 *
 * Packs is the one switched here: the other specs leave credit sales and
 * loans open in this database, and the database keeps Credit and Loans on
 * while money is owed on them (SC035, tests/integration/features.test.ts).
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

async function setPacks(page: Page, on: boolean): Promise<void> {
  await page.goto('/settings');
  // Features are chosen once the business's own settings are saved.
  const settings = page.getByRole('form', { name: 'Business settings' });
  if (await page.getByText('Save the business settings once, then choose features').count()) {
    await settings.getByRole('button', { name: 'Save settings' }).click();
    await expect(settings.getByRole('status')).toHaveText('Settings saved.');
  }
  const form = page.getByRole('form', { name: 'Features' });
  await form.getByRole('checkbox', { name: 'Delivery checks' }).setChecked(on);
  await form.getByRole('button', { name: 'Save features' }).click();
  await expect(form.getByRole('status')).toHaveText('Features saved.');
}

async function asMember(browser: Browser, work: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, MEMBER_EMAIL);
    await work(page);
  } finally {
    await context.close();
  }
}

test.describe.configure({ mode: 'serial' });

test('a switched-off feature leaves the menu and its page answers 404', async ({
  page,
  browser,
}) => {
  await signIn(page, OWNER_EMAIL);
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link', { name: 'Deliveries' })).toBeVisible();

  try {
    await setPacks(page, false);

    await expect(menu.getByRole('link', { name: 'Deliveries' })).toHaveCount(0);
    // The rest of the menu is untouched.
    await expect(menu.getByRole('link', { name: 'Stock' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Credit' })).toBeVisible();

    const response = await page.goto('/deliveries');
    expect(response?.status()).toBe(404);

    // For everyone, not only the owner who switched it off.
    await asMember(browser, async (member) => {
      await expect(
        member.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Deliveries' }),
      ).toHaveCount(0);
      expect((await member.goto('/deliveries'))?.status()).toBe(404);
    });
  } finally {
    await setPacks(page, true);
  }

  await expect(menu.getByRole('link', { name: 'Deliveries' })).toBeVisible();
  expect((await page.goto('/deliveries'))?.status()).toBe(200);
});
