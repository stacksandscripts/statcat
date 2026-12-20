import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';

/**
 * Sales from a count (migration 0049): a shop that writes nothing down while
 * it trades counts what is left at the end and records the rest as sold.
 * Every name and figure is invented; days are borrowed from the
 * daily-workflow block (dates.ts).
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

test('fifty bottles in, none left at close: fifty sold at the price, on that day', async ({
  page,
}) => {
  const date = farFutureDate('daily-workflow');
  const run = randomUUID().slice(0, 8);
  const typeName = `Bottle ${run}`;
  const name = `Amber ${run}`;
  await signIn(page);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('count');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by count)` });
  await dialog.getByLabel('Brand').fill('Hollow Oak');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Cost per unit').fill('60.00');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('50');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 50 units');

  // From the day's page, so the count goes on that day.
  await page.goto(`/days/${date}`);
  await page.getByRole('link', { name: 'From a count' }).click();
  await expect(page).toHaveURL(new RegExp(`/stock/count/sales\\?on=${date}`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sales from a count');

  const form = page.getByRole('form', { name: 'Sales from a count' });
  await expect(form.getByLabel('Sales on')).toHaveValue(date);
  await form.getByLabel('Find a product').fill(name);
  const row = form.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('50 units');
  await row.getByLabel(new RegExp(`^Left of .*${name}`)).fill('0');
  // No saved price, so the sale waits for one.
  await expect(row).toContainText('Enter the price');
  await expect(form.getByRole('button', { name: /^Record sales/ })).toBeDisabled();
  await row.getByLabel(new RegExp(`^Price of .*${name}.*, each$`)).fill('400');
  await expect(row).toContainText('50 units');
  await expect(row).toContainText('$20,000.00');
  await expect(form).toContainText('1 counted, 1 sold, $20,000.00 in sales.');
  // Two of them were given away: counted, but sold at nothing.
  await row.getByLabel(new RegExp(`^Given away of .*${name}`)).fill('2');
  await expect(row).toContainText('$19,200.00');

  // Kept in this browser until it is saved.
  await page.reload();
  await form.getByLabel('Find a product').fill(name);
  await expect(row.getByLabel(new RegExp(`^Left of .*${name}`))).toHaveValue('0');
  await form.getByRole('button', { name: /^Record sales/ }).click();

  await expect(page.getByRole('status')).toContainText('Sales recorded');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Sales of');
  const counted = page.getByRole('row', { name: new RegExp(name) });
  await expect(counted).toContainText('50 units');
  await expect(counted).toContainText('0 units');

  await page.getByRole('link', { name: 'Open the day' }).click();
  await expect(page).toHaveURL(new RegExp(`/days/${date}`));
  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold.filter({ hasText: '$19,200.00' })).not.toContainText('given away');
  // What was given away says so, rather than reading as a sale at $0.00.
  await expect(sold.filter({ hasNotText: '$19,200.00' })).toContainText('given away');

  await page.goto('/stock');
  await expect(
    page.getByRole('table', { name: /stock on hand/ }).getByRole('row', { name: new RegExp(name) }),
  ).toContainText('0 units');
});
