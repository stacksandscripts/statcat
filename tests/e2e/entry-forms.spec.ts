import { openFinancialForm, confirmFinancialEntry } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { choosePayee } from './payee';
import { chooseProduct, chooseSize } from './product';

/**
 * What an entry form does with what was typed.
 *
 * React clears a form after its action finishes, so a refused entry used to
 * come back empty: one bad figure in an eight-field credit sale meant typing
 * all eight again, buyer and date included. Now a form keeps everything until
 * the entry is saved, and is cleared only then.
 *
 * And no expense category is chosen in advance: the first in the list used to
 * be, so an expense saved in a hurry was filed under it.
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

test('a refused credit sale keeps every field, and a saved one clears them', async ({ page }) => {
  // Borrowed from the credit block: dates.ts hands each worker its own days.
  const outDate = farFutureDate('credit');
  const buyer = `Kept ${outDate}`;
  await signIn(page);
  await page.goto('/deferred');

  await openFinancialForm(page, 'Record a credit sale');

  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByLabel('Name').fill(buyer);
  await dialog.getByRole('button', { name: /^Add buyer/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await expect(form.getByLabel('Buyer')).toContainText(buyer);
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await form.getByLabel('Date out').fill(outDate);
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('3');
  await form.getByLabel('Unit price').fill('abc');
  await page.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);

  await expect(form.getByText('Enter a valid amount.')).toBeVisible();
  const buyerId = await form.getByLabel('Buyer').inputValue();
  expect(buyerId).not.toBe('');
  await expect(form.getByLabel('Date out')).toHaveValue(outDate);
  await expect(form.getByLabel('Product', { exact: true })).not.toHaveValue('');
  await expect(form.getByLabel('Sold as', { exact: true }).locator('option:checked')).toHaveText(
    /^LB/,
  );
  await expect(form.getByLabel('Quantity')).toHaveValue('3');
  await expect(form.getByLabel('Unit price')).toHaveValue('abc');

  // Corrected and saved, the form is ready for the next sale.
  await form.getByLabel('Unit price').fill('10.00');
  await page.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toBeVisible();
  await expect(form.getByLabel('Buyer')).toHaveValue('');
  await expect(form.getByLabel('Product', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('Unit price')).toHaveValue('');
});

test('a refused day entry keeps what was typed', async ({ page }) => {
  const day = farFutureDate('expenses-and-packs');
  await signIn(page);
  await page.goto(`/days/${day}`);

  // Counter revenue with too many decimal places.
  const counter = page.getByRole('form', { name: 'Record counter revenue' });
  const counted = counter.getByRole('textbox').first();
  await counted.fill('12.345');
  await counter.getByLabel('Notes').fill('Busy afternoon');
  await counter.getByRole('button', { name: /^Record revenue/ }).click();
  await expect(counter.getByText(/at most two decimal places/)).toBeVisible();
  await expect(counted).toHaveValue('12.345');
  await expect(counter.getByLabel('Notes')).toHaveValue('Busy afternoon');

  // An expense below zero.
  await openFinancialForm(page, 'Add an expense');
  const expense = page.getByRole('form', { name: 'Add an expense' });
  await expense.getByLabel('Amount').fill('-5');
  await expense.getByLabel('Category').selectOption({ label: 'Premises' });
  await choosePayee(expense);
  await expense.getByLabel('Notes').fill('Bags');
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(expense.locator('.error').first()).toBeVisible();
  await expect(expense.getByLabel('Amount')).toHaveValue('-5');
  await expect(expense.getByLabel('Category')).not.toHaveValue('');
  await expect(expense.getByLabel('Notes')).toHaveValue('Bags');

  // Fixed and saved, it clears for the next one.
  await expense.getByLabel('Amount').fill('5.00');
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(page.getByRole('cell', { name: 'Premises' })).toBeVisible();
  await expect(expense.getByLabel('Amount')).toHaveValue('');
  await expect(expense.getByLabel('Category')).toHaveValue('');
  await expect(expense.getByLabel('Notes')).toHaveValue('');
});

test('no expense category is chosen in advance', async ({ page }) => {
  const day = farFutureDate('expenses-and-packs');
  await signIn(page);

  for (const [path, name] of [
    [`/days/${day}`, 'Add an expense'],
    ['/expenses', 'Record an expense'],
  ] as const) {
    await page.goto(path);
    if (path === '/expenses')
      await page.getByRole('button', { name: 'Record expense', exact: true }).click();
    else await openFinancialForm(page, name);
    const form = page.getByRole('form', { name });
    const category = form.getByLabel('Category');
    await expect(category).toHaveValue('');
    await expect(category.getByRole('option', { name: 'Select category' })).toBeDisabled();

    // Saving without one is stopped by the browser before anything is sent.
    await form.getByLabel('Amount').fill('7.00');
    await form.getByRole('button', { name: /^Record expense/ }).click();
    expect(await category.evaluate((el: HTMLSelectElement) => el.validity.valueMissing)).toBe(true);
    await expect(form.getByRole('status')).toHaveCount(0);
  }
});
