import { expect, test } from '@playwright/test';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';

/**
 * Statcat is for any kind of shop, so its own words name no one trade. Pack
 * receipts became "Delivery checks" and bulk sales "Product sales", the same
 * on every install (not a setting). The old Packs address still works.
 */

const TRADE_WORDS = /Bulk sales?|\bbulk sales?\b|\bPacks\b|[Pp]ack receipts?/;

test('pages use trade-neutral names, and the old Packs address redirects', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');

  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Deliveries', exact: true })).toHaveAttribute(
    'href',
    '/deliveries',
  );

  const response = await page.goto('/packs?from=2026-01-01&to=2026-01-31');
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL('/deliveries?from=2026-01-01&to=2026-01-31');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delivery checks');

  for (const path of ['/', '/deliveries', '/stock', '/reports', '/deferred', '/settings']) {
    await page.goto(path);
    await expect(page.locator('#main-content')).not.toContainText(TRADE_WORDS);
    await expect(nav).not.toContainText(TRADE_WORDS);
  }
});
