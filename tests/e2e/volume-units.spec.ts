import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';

/**
 * Products measured by volume (migration 0052): a type kept in millilitres
 * and shown in fluid ounces, its stock received in fluid ounces, and a sale
 * of the amount poured priced per fluid ounce. Every name and figure is
 * invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

test('a type sold by volume is received and poured in fluid ounces', async ({ page }) => {
  const run = randomUUID().slice(0, 6);
  const typeName = `Syrups ${run}`;
  const name = `Vanilla syrup ${run}`;
  const label = `Invented Pantry · ${name} (${typeName})`;
  const date = farFutureDate('daily-workflow');
  await signIn(page);

  await page.goto('/stock');
  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('volume');
  // A volume type starts at millilitres costed per litre.
  await expect(addType.getByLabel('Amounts in')).toHaveValue('ml');
  await expect(addType.getByLabel('Cost per')).toHaveValue('l');
  await addType.getByLabel('Amounts in').selectOption('floz');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  const typeRow = types.getByRole('row', { name: new RegExp(typeName) });
  await expect(typeRow).toContainText('By volume · fl oz, cost per L');

  // A product of it, with 50.8 fl oz received.
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by volume, fl oz)` });
  await dialog.getByLabel('Brand').fill('Invented Pantry');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    receive.getByLabel('Product', { exact: true }).locator('option:checked'),
  ).toContainText(label);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Fluid ounces received').fill('50.8');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 50.8 fl oz');

  // 1.5 fl oz poured at $4.00 a fluid ounce comes to $6.00.
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await expect(sale).toContainText('By volume');
  await sale.getByLabel('Amount (fl oz)').fill('1.5');
  await sale.getByLabel('Price per fl oz').fill('4.00');
  await expect(sale).toContainText('Comes to $6.00');
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await page
    .getByRole('dialog', { name: 'Add a product sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('By volume');
  await expect(sold).toContainText('1.5 fl oz');
  await expect(sold).toContainText('$4.00 per fl oz');
  await expect(sold).toContainText('$6.00');
});
