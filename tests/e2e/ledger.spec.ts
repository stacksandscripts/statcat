import { expect, test, type Page } from '@playwright/test';
import { MEMBER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * Long ranges on a phone.
 *
 * Each period used to become a card of six labelled figures, so ninety days
 * made a page about thirty screens long and buried everything below the
 * table. On a phone a period is now one line with its revenue, which opens to
 * the rest, and a long list shows its first lines and offers the others.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

// Ninety days of the first shop, all empty: every day still gets a row, which
// is all the layout needs, and no other spec writes this far out.
const NINETY_DAYS = '/reports?from=2190-04-01&to=2190-06-29&group=day';

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

const ledger = (page: Page) =>
  page.getByRole('group', { name: /^Revenue for each period between/ });

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('ninety days start with the ten newest days and offer the rest', async ({ page }) => {
    await signIn(page);
    await page.goto(NINETY_DAYS);

    const lines = ledger(page).getByRole('listitem');
    await expect(lines.filter({ visible: true })).toHaveCount(10);
    await expect(lines.first()).toContainText('29 Jun 2190');
    await expect(lines.nth(1)).toContainText('28 Jun 2190');
    await expect(ledger(page).getByText('Thu 1 Apr 2190')).toBeHidden();
    await expect(ledger(page)).toContainText('Total');

    // The table itself is not drawn on a phone.
    await expect(page.getByRole('table', { name: /^Revenue for each period/ })).toBeHidden();

    // A page with ninety days is no longer ninety cards long.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height).toBeLessThan(844 * 4);

    // A line opens to the rest of its figures.
    const first = lines.first();
    await expect(first.getByText('Product sales')).toBeHidden();
    await first.locator('summary').click();
    await expect(first.getByText('Product sales')).toBeVisible();

    await ledger(page).getByText('Show all 90 days').click();
    await expect(lines.filter({ visible: true })).toHaveCount(90);
    await expect(lines.last()).toContainText('Thu 1 Apr 2190');
    await ledger(page).getByText('Show the first 10 only').click();
    await expect(lines.filter({ visible: true })).toHaveCount(10);
  });
});

test('on a wide screen the full table is shown, not the ledger', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto(NINETY_DAYS);
  const table = page.getByRole('table', { name: /^Revenue for each period/ });
  await expect(table).toBeVisible();
  await expect(table.getByRole('link').first()).toHaveText('Thu 1 Apr 2190');
  await expect(table.getByRole('link').last()).toContainText('29 Jun 2190');
  await expect(ledger(page)).toBeHidden();
});
