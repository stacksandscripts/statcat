import { expect, test, type Locator, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { E2E_PRODUCT_LABEL } from './product';

/**
 * Charges on invoices (migration 0017): delivery, a service or a fee, billed
 * beside the goods, taking no stock. Every name and figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

async function fillGoods(line: Locator, quantity: string, price: string): Promise<void> {
  const product = line.getByLabel('Product', { exact: true });
  const value = await product
    .locator('option', { hasText: E2E_PRODUCT_LABEL })
    .first()
    .getAttribute('value');
  await product.selectOption(value!);
  const size = line.getByLabel('Sold as', { exact: true });
  const option = await size
    .locator('option', { hasText: /^QP \(/ })
    .first()
    .getAttribute('value');
  await size.selectOption(option!);
  await line.getByLabel('Quantity').fill(quantity);
  await line.getByLabel('Unit price').fill(price);
}

test('an invoice bills a delivery charge beside its goods', async ({ page }) => {
  const date = farFutureDate('credit');
  await signIn(page);

  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Date').fill(date);
  await fillGoods(form.getByRole('group', { name: 'Line 1' }), '2', '15.00');
  await form.getByRole('button', { name: 'Add a charge' }).click();
  const charge = form.getByRole('group', { name: 'Line 2' });
  await charge.getByLabel('Charge').fill('Invented delivery');
  await charge.getByLabel('Quantity').fill('1');
  await charge.getByLabel('Unit price').fill('8.00');
  await form.getByRole('button', { name: /^Issue invoice/ }).click();
  await confirmFinancialEntry(page);
  const open = form.getByRole('link', { name: /^Open invoice / });
  const number = (await open.textContent())!.replace('Open invoice ', '');
  await open.click();

  const lines = page.getByRole('table', { name: `The lines of invoice ${number}` });
  await expect(lines).toContainText('Invented delivery');
  await expect(lines).toContainText('$8.00');
  await expect(lines).toContainText('$38.00');
  // A charge is not goods: nothing comes back, so it is refunded, not returned.
  const chargeRow = lines.locator('tr', { hasText: 'Invented delivery' });
  await expect(chargeRow.getByRole('button', { name: 'Refund', exact: true })).toBeVisible();
  await expect(chargeRow.getByRole('button', { name: 'Return', exact: true })).toHaveCount(0);
});
