import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { OWNER_EMAIL } from './seed-users';
import { signIn as signInAs } from './sign-in';
import { splitWords } from './whole-words';

/**
 * Sales tax on product sales (migration 0050): the owner says which tax a
 * product type charges, and a sale of it off an invoice carries that tax on
 * top of the price, shown beside the line and kept out of the revenue.
 * Whether prices include the tax is left as it is, so the other specs' sales
 * are as before. Every name and figure is invented.
 */

const signIn = (page: Page): Promise<void> => signInAs(page, OWNER_EMAIL);

test('a product type charges a sales tax, and its sales carry it on top', async ({ page }) => {
  const run = randomUUID().slice(0, 6);
  const tax = `Invented tax ${run}`;
  const typeName = `Candles ${run}`;
  const name = `Beeswax pillar ${run}`;
  const label = `Invented Chandler · ${name} (${typeName})`;
  const date = farFutureDate('daily-workflow');
  await signIn(page);

  await page.goto('/settings');
  const addTax = page.getByRole('form', { name: 'Add a sales tax' });
  await addTax.getByLabel('Tax name').fill(tax);
  await addTax.getByLabel('Percent').fill('8');
  await addTax.getByRole('button', { name: 'Add tax' }).click();
  await expect(addTax.getByRole('status')).toContainText(`${tax} added`);

  // A type sold by count, charging the new tax.
  await page.goto('/stock');
  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('count');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  const typeRow = types.getByRole('row', { name: new RegExp(typeName) });
  await typeRow.getByRole('button', { name: 'Manage type', exact: true }).click();
  const manage = page.getByRole('dialog', { name: typeName, exact: true });
  const taxForm = manage.getByRole('form', { name: `Sales tax on ${typeName}` });
  await taxForm.getByLabel('Sales tax').selectOption({ label: `${tax} (8%)` });
  await expect(taxForm).toContainText('It is added on top of each price.');
  await taxForm.getByRole('button', { name: 'Save tax', exact: true }).click();
  await expect(taxForm.getByRole('status')).toContainText(
    'Sales of this type recorded from now on charge this tax.',
  );
  await manage.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(typeRow).toContainText(`By count · ${tax} 8%`);

  // A product of it, with stock.
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by count)` });
  await dialog.getByLabel('Brand').fill('Invented Chandler');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    receive.getByLabel('Product', { exact: true }).locator('option:checked'),
  ).toContainText(label);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('5');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 5 units');

  // Sold off an invoice: 2 × $12.50 is $25.00, and 8% of it is $2.00.
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add a product sale');
  await expect(page.getByRole('dialog', { name: 'Add a product sale' })).toContainText(
    'it is added on top of the price',
  );
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  const product = sale.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await sale.getByLabel('Quantity').fill('2');
  await sale.getByLabel('Unit price').fill('12.50');
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await page
    .getByRole('dialog', { name: 'Add a product sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  const sold = page.getByRole('row', { name: new RegExp(name) });
  await expect(sold).toContainText('$25.00');
  await expect(sold).toContainText(`+ $2.00 ${tax}`);

  // The tax once widened its column until the others split words ("Candle / s"),
  // the owner's cost and profit columns showing beside it.
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await splitWords(page)).toEqual([]);
  const table = page.getByRole('table', { name: /^Product sales recorded/ });
  expect(
    await table.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth),
  ).toBeLessThanOrEqual(1);
});
