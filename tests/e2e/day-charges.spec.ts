import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { OWNER_EMAIL } from './seed-users';
import { signIn as signInAs } from './sign-in';

/**
 * A sale without stock on the day's page (migration 0051): a service, or an
 * item the shop does not keep in stock, sold with no invoice and no product.
 * It shows with the day's sales, counts in the day's revenue and is
 * corrected from its own page. Every name and figure is invented.
 */

const signIn = (page: Page): Promise<void> => signInAs(page, OWNER_EMAIL);

test('a service is sold on the day with no stock, and corrected on its own', async ({ page }) => {
  const service = `Invented tune-up ${randomUUID().slice(0, 6)}`;
  const date = farFutureDate('daily-workflow');
  await signIn(page);

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a sale without stock');
  const form = page.getByRole('form', { name: 'Add a sale without stock' });
  await form.getByLabel('What was sold').fill(service);
  await form.getByLabel('Quantity').fill('2');
  await form.getByLabel('Unit price').fill('35.00');
  await form.getByLabel('Discount (amount or %)').fill('5.00');
  await form.getByRole('button', { name: /^Record sale/ }).click();
  await expect(form.getByRole('status')).toContainText(`Sale of 2 × ${service} at $35.00 each`);
  await page
    .getByRole('dialog', { name: 'Add a sale without stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const sold = page.getByRole('row', { name: new RegExp(service) });
  await expect(sold).toContainText('$65.00');
  await sold.getByRole('link', { name: 'Correct or void' }).click();
  await expect(page.getByText(`Charge · ${service} · $65.00`)).toBeVisible();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  await expect(page.getByLabel('Quantity')).toHaveValue('2');
  await expect(page.getByLabel('Unit price')).toHaveValue('35.00');
});
