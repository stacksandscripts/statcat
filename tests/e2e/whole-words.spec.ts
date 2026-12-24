import { expect, test } from '@playwright/test';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { chooseProduct } from './product';
import { OWNER_EMAIL } from './seed-users';
import { signIn } from './sign-in';
import { splitWords } from './whole-words';

/**
 * A table never breaks a word to fit its columns.
 *
 * Cells were allowed to break anywhere, so a table short of room squeezed its
 * columns to a few letters instead of scrolling inside its card. It showed on
 * the day's product sales first, and in nine more tables once looked for.
 */

const WIDTHS = [1280, 1024, 961, 800, 390];

test('stock entries keep their words whole at every width', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');
  await openFinancialForm(page, 'Receive stock');
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByLabel('Date').fill(farFutureDate('daily-workflow'));
  await chooseProduct(receive);
  await receive.locator('#receive-amount').fill('10');
  await receive.getByLabel('Notes').fill('Rescheduled wholesale consignment, countersigned');
  await receive.locator('button[type="submit"]').click();
  await expect(receive.getByRole('status')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Rescheduled wholesale').first()).toBeAttached();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await splitWords(page), `at ${width}px`).toEqual([]);
  }
});

test('no page is widened, and no word split, by its tables', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  for (const path of [
    '/',
    '/deliveries',
    '/invoices',
    '/bills',
    '/bills?show=repeating',
    '/deferred',
    '/loans',
    '/reports',
    '/expenses',
    '/money-in',
    '/pay',
    '/backups',
    '/users',
  ]) {
    await page.goto(path);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await splitWords(page), `${path} at ${width}px`).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        `${path} at ${width}px`,
      ).toBeLessThanOrEqual(1);
    }
  }
});
