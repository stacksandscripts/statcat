import { expect, test, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * A long table does not run on for a dozen screens on a phone.
 *
 * On a phone each row is a slip several times the height of a table row, so
 * the stock page ran to 8,800px. A table of more than eight rows now shows its
 * first six and offers the rest; at a desk every row still shows. Measured on
 * the Lists page, where the spec tops the buyers up to nine itself.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
}

test('a long list shows its first six rows on a phone and offers the rest', async ({ page }) => {
  await signIn(page);
  await page.goto('/reference');
  const rows = page.locator('.table-wrap table tbody tr');
  // Invented names, added only while the list is short of nine.
  for (let have = await rows.count(), n = 0; have < 9; have += 1, n += 1) {
    await page.getByRole('button', { name: 'Add buyer', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(`Long List Buyer ${Date.now()}-${n}`);
    await dialog.getByRole('button', { name: /^Add buyer/ }).click();
    await expect(dialog.getByRole('status')).toBeVisible();
    await page.goto('/reference');
  }
  const total = await rows.count();
  expect(total).toBeGreaterThanOrEqual(9);

  // At a desk every row shows and nothing offers more.
  await page.setViewportSize({ width: 1280, height: 900 });
  const more = page.getByText(`Show all ${total} names`, { exact: true });
  await expect(more).toBeHidden();
  await expect(rows.nth(total - 1)).toBeVisible();

  // On a phone: six, then the rest on request, then six again.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rows.nth(5)).toBeVisible();
  await expect(rows.nth(6)).toBeHidden();
  await more.click();
  await expect(rows.nth(total - 1)).toBeVisible();
  await page.getByText('Show the first 6 only', { exact: true }).click();
  await expect(rows.nth(6)).toBeHidden();
});
