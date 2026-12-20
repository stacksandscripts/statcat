import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pdfText } from '../unit/pdf-text';
import { farFutureDate } from './dates';
import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { E2E_PRODUCT_LABEL } from './product';

/**
 * Customer statements: a buyer's credit invoices and payments for a period,
 * downloaded as a PDF from the Invoices page. Days are borrowed from the
 * credit block (dates.ts); every name and figure is invented.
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

async function fillLine(line: Locator, quantity: string, price: string): Promise<void> {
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

test('a buyer’s statement lists their invoice and payment, and what they still owe', async ({
  page,
}) => {
  const date = farFutureDate('credit');
  const buyer = `Invented Canteen ${randomUUID().slice(0, 8)}`;
  await signIn(page);

  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByRole('form', { name: 'Add a buyer' }).getByLabel('Name').fill(buyer);
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');

  // A credit invoice of 2 × $12.50, $10.00 of it paid.
  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Sale', { exact: true }).selectOption('credit');
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Buyer', { exact: true }).selectOption({ label: buyer });
  await fillLine(form.getByRole('group', { name: 'Line 1' }), '2', '12.50');
  await form.getByRole('button', { name: /^Issue invoice/ }).click();
  await confirmFinancialEntry(page);
  const open = form.getByRole('link', { name: /^Open invoice / });
  const number = (await open.textContent())!.replace('Open invoice ', '');
  await open.click();
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const pay = page.getByRole('form', { name: 'Record a payment' });
  await pay.getByLabel('Payment date').fill(date);
  await pay.getByLabel('Payment amount').fill('10.00');
  await pay.getByRole('button', { name: /^Record payment/ }).click();
  await confirmFinancialEntry(page);
  await expect(pay.getByRole('status')).toContainText('Payment of $10.00');

  await page.goto('/invoices');
  const statement = page.getByRole('form', { name: 'Customer statement' });
  await statement.getByLabel('Buyer').selectOption({ label: buyer });
  await statement.getByLabel('From').fill(date);
  await statement.getByLabel('To').fill(date);
  const download = page.waitForEvent('download');
  await statement.getByRole('button', { name: 'Download statement' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(new RegExp(`-statement-\\d+-${date}\\.pdf$`));
  const text = pdfText(await readFile((await file.path())!)).join(' | ');
  for (const expected of [
    'STATEMENT',
    buyer,
    'Opening balance',
    `Invoice ${number}`,
    '$25.00',
    `Payment, ${number}`,
    '$10.00',
    'Balance due',
    '$15.00',
  ]) {
    expect(text).toContain(expected);
  }
});

test('a statement for no buyer, or a period that ends before it starts, is refused', async ({
  page,
}) => {
  await signIn(page);
  // Opened in the signed-in page, as the form opens it.
  const bad = await page.goto('/api/statements?buyer=&from=2026-01-02&to=2026-01-01');
  expect(bad!.status()).toBe(400);
  const missing = await page.goto('/api/statements?buyer=999999999&from=2026-01-01&to=2026-01-02');
  expect(missing!.status()).toBe(404);
});

test('a statement for a day that does not exist is refused, not an error page', async ({
  page,
}) => {
  await signIn(page);
  // 31 February passed the pattern check and reached the database, which
  // refused it: the person saw an error page instead of a plain refusal.
  const impossible = await page.goto(
    '/api/statements?buyer=999999999&from=2026-02-31&to=2026-03-02',
  );
  expect(impossible!.status()).toBe(400);
});

test('a day page for a day that does not exist is not found, not an error page', async ({
  page,
}) => {
  await signIn(page);
  const response = await page.goto('/days/2026-02-31');
  expect(response!.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
