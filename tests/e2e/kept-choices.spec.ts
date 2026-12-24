import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { choosePayee, E2E_LANDLORD, E2E_PAYEE } from './payee';
import { ADMIN_EMAIL, OWNER_EMAIL } from './seed-users';
import { signIn } from './sign-in';

/**
 * A choice on a form is the choice the form sends.
 *
 * When a form is reset, by React once its action answers or by the form's own
 * hook after a save, a list or tick box React controls goes back to what it
 * was first drawn with on the page, while React still holds what was chosen.
 * The two then disagree, and the page's is the one sent. Each test here chose
 * something, had the server answer, and found the form showing or sending
 * something else. Every name and figure is invented.
 */

async function checkFile(page: Page, csv: string): Promise<void> {
  await page.getByLabel('CSV file').setInputFiles({
    name: 'invented.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
}

test('a corrected expenses file is checked again as expenses', async ({ page }) => {
  const kind = page.getByLabel('The file holds');
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/import');
  await kind.selectOption({ label: 'Expenses' });
  await checkFile(
    page,
    'Date,Category,Paid to,Amount\n2197-12-01,Delivery,Someone Unlisted,12\n2197-12-01,Delivery,Also Unlisted,12',
  );
  await expect(page.getByRole('heading', { name: '2 problems in invented.csv' })).toBeVisible();
  await expect(kind).toHaveValue('expenses');

  // The kind is not touched again: the corrected file is all there is to choose.
  await checkFile(page, `Date,Category,Paid to,Amount\n2197-12-01,Delivery,${E2E_PAYEE},12`);
  await expect(page.getByRole('heading', { name: 'Ready to import' })).toBeVisible();
  await expect(page.getByText('invented.csv has 1 expense,')).toBeVisible();
  await expect(kind).toHaveValue('expenses');
});

test('a correction refused once still sends the category its review names', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  await signIn(page, ADMIN_EMAIL);
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  const add = page.getByRole('form', { name: 'Add an expense' });
  await add.getByLabel('Category').selectOption({ label: 'Delivery' });
  await choosePayee(add);
  await add.getByLabel('Amount').fill('12.00');
  await add.getByRole('button', { name: /^Record expense at / }).click();
  await expect(add.getByRole('status')).toBeVisible();
  await page.reload();

  const expenses = page.getByRole('table', { name: /^Expenses recorded/ });
  await expenses.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const form = page.getByRole('form', { name: 'Correct this entry' });
  const category = form.getByLabel('Category');
  await category.selectOption({ label: 'Packaging' });
  await form.getByLabel('Amount').fill('not a figure');
  await form.getByLabel('Reason for the correction').fill('Filed under the wrong category');
  await form.getByRole('button', { name: 'Review correction' }).click();
  await form.getByRole('button', { name: /^Confirm correction/ }).click();
  await expect(form.getByRole('alert')).toContainText('Nothing was saved.');
  // What pressing Confirm again would send, under a review that says Packaging.
  await expect(category.locator('option:checked')).toHaveText('Packaging');

  await form.getByRole('button', { name: 'Go back and edit' }).click();
  await expect(category.locator('option:checked')).toHaveText('Packaging');
  await form.getByLabel('Amount').fill('13.00');
  await form.getByRole('button', { name: 'Review correction' }).click();
  const review = form.getByRole('region', { name: 'Review the correction' });
  await expect(review.getByRole('row', { name: /^Category/ })).toContainText('Packaging');
  await form.getByRole('button', { name: /^Confirm correction/ }).click();
  await page.waitForURL(/done=corrected/);
  await expect(expenses.getByRole('row', { name: /\$13\.00/ })).toContainText('Packaging');
});

test('a product refused for its cost keeps its type, brand and name', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');
  await openFinancialForm(page, 'Receive stock');
  await page
    .getByRole('form', { name: 'Receive stock' })
    .getByRole('button', { name: 'Product not listed? Add a product' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  const type = dialog.getByLabel('Product type');
  await type.selectOption({ index: 1 });
  const chosen = await type.inputValue();
  await dialog.getByLabel('Brand').fill('Invented Pantry');
  await dialog.getByLabel('Name', { exact: true }).fill('Invented name');
  await dialog.getByLabel(/^Cost per/).fill('not a figure');
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog.locator('.error').first()).toBeVisible();
  await expect(type).toHaveValue(chosen);
  await expect(dialog.getByLabel('Brand')).toHaveValue('Invented Pantry');
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Invented name');
});

test('the next product type is added the way the form says', async ({ page }) => {
  const run = randomUUID().slice(0, 8);
  await signIn(page, OWNER_EMAIL);
  await page.goto('/stock');
  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product type' });
  const add = async (name: string) => {
    await dialog.getByLabel('Type name').fill(name);
    await dialog.getByRole('button', { name: 'Add type', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('Type added.');
    await expect(dialog.getByLabel('Type name')).toHaveValue('');
  };
  await dialog.getByLabel('Sold').selectOption('volume');
  await dialog.getByLabel('Amounts in').selectOption('floz');
  await add(`Cordials ${run}`);

  // Several of a kind are often added in a row, so the choices stay.
  await expect(dialog.getByLabel('Sold')).toHaveValue('volume');
  await expect(dialog.getByLabel('Amounts in')).toHaveValue('floz');
  await add(`Syrups ${run}`);
  await page.reload();
  await expect(types.getByRole('row', { name: new RegExp(`Syrups ${run}`) })).toContainText(
    'By volume · fl oz, cost per L',
  );
});

test('after a repeating bill whose amount varies, the next one starts afresh', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/bills?show=repeating');
  await openFinancialForm(page, 'Set up a repeating bill');
  const form = page.getByRole('form', { name: 'Set up a repeating bill' });
  await form.getByLabel('Category').selectOption({ label: 'Power' });
  await form.getByLabel('From').selectOption({ label: E2E_LANDLORD });
  // Far enough off that no period comes due while bill-schedules.spec.ts runs.
  await form.getByLabel('First bill on').fill('2099-01-01');
  await form.getByLabel(/Amount varies/).check();
  await form.getByRole('button', { name: /^Set up repeating bill/ }).click();
  await expect(form.getByRole('status')).toContainText(`Repeating bill from ${E2E_LANDLORD}`);
  await expect(form.getByLabel(/Amount varies/)).not.toBeChecked();
  await expect(form.getByLabel('Usual amount')).toBeEnabled();
  await expect(form.getByLabel(/Paid automatically/)).toBeEnabled();
});

test('after a key for every shop, the next key can be given one shop', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/ai');
  const form = page.getByRole('form', { name: 'Make a key' });
  await form.getByLabel('Name', { exact: true }).fill(`Every shop ${randomUUID().slice(0, 8)}`);
  await form.getByLabel('Every shop', { exact: true }).check();
  await form.getByRole('button', { name: 'Make key' }).click();
  await expect(page.getByRole('status', { name: /^Key for Every shop/ })).toBeVisible();
  await expect(form.getByLabel('Every shop', { exact: true })).not.toBeChecked();
  for (const shop of await form.locator('input[name="shops"]').all()) {
    await expect(shop).toBeEnabled();
  }
});

test('a merge refused because the row changed keeps the row to merge into', async ({ page }) => {
  const run = randomUUID().slice(0, 8);
  const [typo, kept] = [`Sundires ${run}`, `Sundries ${run}`];
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/reference?kind=category');
  for (const name of [typo, kept]) {
    await page.getByRole('button', { name: 'Add expense category', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add expense category', exact: true });
    await add.getByLabel(/name/i).first().fill(name);
    await add.locator('button[type="submit"]').click();
    await expect(add.getByRole('status')).toBeVisible();
    await page.reload();
  }
  await page
    .getByRole('table', { name: /expense category/ })
    .getByRole('link', { name: typo, exact: true })
    .click();
  const record = page.getByRole('region', { name: typo, exact: true });
  await record.getByText('Merge with another expense category').click();
  const into = record.getByLabel('Merge into');
  const value = (await into.locator('option', { hasText: kept }).getAttribute('value'))!;
  await into.selectOption(value);

  // Renamed in another tab since this page was opened.
  const other = await page.context().newPage();
  await other.goto(page.url());
  const rename = other.getByRole('form', { name: `Rename ${typo}` });
  await rename.getByRole('textbox').fill(`${typo} again`);
  await rename.getByRole('button').click();
  await expect(other.getByRole('region', { name: `${typo} again`, exact: true })).toBeVisible();
  await other.close();

  await record.getByRole('button', { name: 'Merge', exact: true }).click();
  await page
    .getByRole('dialog', { name: `Merge ${typo} into ${kept}?` })
    .getByRole('button', { name: `Merge into ${kept}` })
    .click();
  await expect(
    page
      .locator('.error')
      .filter({ hasText: /changed/i })
      .first(),
  ).toBeVisible();
  await expect(into).toHaveValue(value);
});
