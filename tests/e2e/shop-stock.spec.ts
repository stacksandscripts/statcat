import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { changeShop, signInShop } from './shop-choice';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { OWNER_EMAIL } from './seed-users';

/**
 * Stock kept per shop (migration 0010): a candle received at one shop is that
 * shop's alone, and part of it is moved to the other shop from the Stock
 * page. Each shop then shows its own count, with the install's total beside
 * it. Every name and figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const nextDate = () => farFutureDate('daily-workflow');

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, FIRST_SHOP);
  await page.waitForURL('/');
}

test('stock received at one shop is moved to another, and each counts its own', async ({
  page,
}) => {
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Candle ${run}`;
  const name = `Pillar candle ${run}`;
  const label = `Invented Wax · ${name} (${typeName})`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  // A type sold by count, and a product of it with 5 received here.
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
  await dialog.getByLabel('Brand').fill('Invented Wax');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('5');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText(`Receipt of 5 units of ${label}`);
  await page.reload();

  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('5 units');

  // Two moved to the other shop; more than this shop has is flagged first.
  await page.getByRole('button', { name: 'Move stock', exact: true }).click();
  const move = page.getByRole('form', { name: 'Move stock' });
  const product = move.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await move.getByLabel('To shop').selectOption({ label: SECOND_SHOP });
  await move.getByLabel('Date moved').fill(date);
  await move.getByLabel('Units moved').fill('6');
  await expect(move.getByText('Only 5 units in stock here')).toBeVisible();
  await move.getByLabel('Units moved').fill('2');
  await move.getByRole('button', { name: /^Move stock/ }).click();
  await expect(move.getByRole('status')).toContainText(`to ${SECOND_SHOP}`);
  // The form is cleared for the next move, the amount with the rest.
  await expect(move.locator('#transfer-amount')).toHaveValue('');
  await page.reload();

  await expect(row).toContainText('3 units');
  await expect(row).toContainText('5 units in all shops');
  await expect(
    page
      .getByRole('table', { name: /Stock received, moved and adjusted/ })
      .getByRole('row', { name: new RegExp(name) })
      .first(),
  ).toContainText(`Moved to ${SECOND_SHOP}`);

  // The other shop has the two, and only the two.
  await changeShop(page, SECOND_SHOP, PASSWORD);
  await page.goto('/stock');
  await expect(row).toContainText('2 units');
  await expect(row).toContainText('5 units in all shops');
});
