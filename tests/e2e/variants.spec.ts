import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';

/**
 * A clothing shop's sizes and colours (migration 0009): a plain tee in
 * M / Red and L / Blue, each received and sold on its own and each
 * with its own stock. Every name and figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const nextDate = () => farFutureDate('daily-workflow');

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

test('a tee comes in two variants, received and sold by variant', async ({ page }) => {
  const date = nextDate();
  const run = randomUUID().slice(0, 8);
  const typeName = `Tee shirt ${run}`;
  const name = `Plain tee ${run}`;
  const label = `Invented Label · ${name} (${typeName})`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');

  // A type sold by count, then a product of it.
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
  await dialog.getByLabel('Brand').fill('Invented Label');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    receive.getByLabel('Product', { exact: true }).locator('option:checked'),
  ).toContainText(label);
  // No variants yet: nothing to choose.
  await expect(receive.getByLabel('Variant', { exact: true })).toHaveCount(0);
  await page
    .getByRole('dialog', { name: 'Receive stock', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  // Its variants, added from the product's own dialog.
  await page.reload();
  const row = page
    .getByRole('table', { name: /stock on hand/ })
    .getByRole('row', { name: new RegExp(name) });
  await row.getByRole('button', { name: 'Manage product', exact: true }).click();
  const manage = page.getByRole('dialog', { name: label, exact: true });
  const add = manage.getByRole('form', { name: `Add a variant to ${label}` });
  for (const variant of ['M / Red', 'L / Blue']) {
    await add.getByLabel('New variant').fill(variant);
    await add.getByRole('button', { name: 'Add variant', exact: true }).click();
    await expect(manage.getByRole('status')).toContainText('Variant added.');
    await expect(manage.getByLabel(`Label of ${variant}`)).toBeVisible();
  }
  await manage.getByRole('button', { name: 'Close', exact: true }).click();

  // Received into each variant.
  for (const [variant, units] of [
    ['M / Red', '3'],
    ['L / Blue', '2'],
  ] as const) {
    await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
    const form = page.getByRole('form', { name: 'Receive stock' });
    const product = form.getByLabel('Product', { exact: true });
    const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
    await product.selectOption(value!);
    await form
      .getByLabel('Variant', { exact: true })
      .selectOption({ label: `${variant} · 0 units` });
    await form.getByLabel('Date received').fill(date);
    await form.getByLabel('Units received').fill(units);
    await form.getByRole('button', { name: /^Receive stock/ }).click();
    await expect(form.getByRole('status')).toContainText(
      `Receipt of ${units} units of ${label} · ${variant}`,
    );
    await page
      .getByRole('dialog', { name: 'Receive stock', exact: true })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await page.reload();
  }
  await expect(row).toContainText('5 units');
  await expect(row).toContainText('M / Red 3 units · L / Blue 2 units');

  // Sold by variant: the form counts the variant's stock, not the product's.
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await sale.getByLabel('Variant', { exact: true }).selectOption({ label: 'L / Blue · 2 units' });
  await sale.getByLabel('Quantity').fill('3');
  await expect(sale.getByText('Only 2 units in stock')).toBeVisible();
  await sale.getByLabel('Quantity').fill('2');
  await expect(sale.getByText('Uses 2 units · 0 units left after this sale')).toBeVisible();
  await sale.getByLabel('Unit price').fill('18.00');
  await sale.getByRole('button', { name: /^Record sale/ }).click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('L / Blue');
  await expect(sold).toContainText('$36.00');

  // Its Return names the variant, so the right one comes back.
  await page
    .getByRole('dialog', { name: 'Add a product sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await sold.getByRole('button', { name: 'Return', exact: true }).click();
  await expect(page.getByRole('form', { name: `Return ${name} · L / Blue (Each)` })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/stock');
  await expect(row).toContainText('3 units');
  await expect(row).toContainText('M / Red 3 units · L / Blue 0 units');
});
