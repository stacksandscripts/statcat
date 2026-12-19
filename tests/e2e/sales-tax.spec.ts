import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';
import { E2E_PRODUCT_LABEL } from './product';

/**
 * Sales tax on invoices (migration 0016): the owner adds a rate in Settings,
 * an invoice charges it on the lines ticked as taxed, and the invoice shows
 * the tax apart from the goods. The rate is not made the default, so the
 * other specs' invoices are as before. Every name and figure is invented.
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

async function fillLine(line: Locator, size: string, quantity: string, price: string) {
  const product = line.getByLabel('Product', { exact: true });
  const value = await product
    .locator('option', { hasText: E2E_PRODUCT_LABEL })
    .first()
    .getAttribute('value');
  await product.selectOption(value!);
  const sold = line.getByLabel('Sold as', { exact: true });
  const option = await sold
    .locator('option', { hasText: new RegExp(`^${size} \\(`) })
    .first()
    .getAttribute('value');
  await sold.selectOption(option!);
  await line.getByLabel('Quantity').fill(quantity);
  await line.getByLabel('Unit price').fill(price);
}

test('the owner adds a sales tax, and an invoice charges it on its taxed lines only', async ({
  page,
}) => {
  const tax = `Invented tax ${randomUUID().slice(0, 6)}`;
  const date = farFutureDate('credit');
  await signIn(page);

  await page.goto('/settings');
  const add = page.getByRole('form', { name: 'Add a sales tax' });
  await add.getByLabel('Tax name').fill(tax);
  await add.getByLabel('Percent').fill('10');
  await add.getByRole('button', { name: 'Add tax' }).click();
  await expect(add.getByRole('status')).toContainText(`${tax} added`);
  await expect(page.getByRole('form', { name: `Sales tax ${tax}` })).toBeVisible();

  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Sales tax').selectOption({ label: `${tax} (10%)` });
  // 2 × $15.00 taxed at 10%; 1 × $20.00 not taxed.
  await fillLine(form.getByRole('group', { name: 'Line 1' }), 'QP', '2', '15.00');
  await form.getByRole('button', { name: 'Add a line' }).click();
  const second = form.getByRole('group', { name: 'Line 2' });
  await fillLine(second, 'QP', '1', '20.00');
  await second.getByLabel('Taxed').uncheck();
  await form.getByRole('button', { name: /^Issue invoice/ }).click();
  await confirmFinancialEntry(page);
  const open = form.getByRole('link', { name: /^Open invoice / });
  const number = (await open.textContent())!.replace('Open invoice ', '');
  await open.click();

  await expect(page.getByRole('heading', { name: `Invoice ${number}` })).toBeVisible();
  const totals = page.getByRole('region', { name: 'Invoice totals' });
  await expect(totals).toContainText('$53.00');
  await expect(totals).toContainText(`${tax} (10%)`);
  await expect(totals).toContainText('$3.00');
  const lines = page.getByRole('table', { name: `The lines of invoice ${number}` });
  await expect(lines).toContainText('(no tax)');
  await expect(lines).toContainText('$50.00');
});
