import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, OWNER_EMAIL } from './seed-users';
import { choosePayee } from './payee';
import { E2E_PRODUCT_LABEL } from './product';

/**
 * What a form shows after the server has answered: a saved choice stays
 * chosen, a cleared filter is cleared, a refused sign-in keeps the email, a
 * draft keeps a buyer who has since been retired, and a dialog inside a
 * reviewed form is not itself reviewed. Every name and figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email: string = ADMIN_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

/** Fills one line of an invoice with the test product, by size. */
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

/** Puts a buyer on the list, from the credit page. */
async function addBuyer(page: Page, buyer: string): Promise<void> {
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByRole('form', { name: 'Add a buyer' }).getByLabel('Name').fill(buyer);
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');
}

test('a role that was just changed is the one the list shows', async ({ page }) => {
  const email = `role-kept-${randomUUID()}@authtest.local`;
  await signIn(page, OWNER_EMAIL);
  await page.goto('/users');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const add = page.getByRole('form', { name: 'Add an account' });
  await add.getByLabel('Email').fill(email);
  await add.getByLabel('Name').fill('Invented Person');
  await add.getByLabel('Role').selectOption('member');
  await add.getByLabel('Every shop').check();
  await page.getByRole('button', { name: 'Create and get a link' }).click();
  await expect(page.getByRole('status').filter({ hasText: '/setup/' })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add an account' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  await page
    .getByRole('table', { name: /Every account/ })
    .getByRole('link', { name: new RegExp(email) })
    .click();
  const role = page.getByRole('form', { name: 'Change role' });
  await role.getByLabel('Role', { exact: true }).selectOption('admin');
  await role.getByRole('button', { name: 'Change role' }).click();
  await expect(role.getByRole('button', { name: 'Change role' })).toBeEnabled();
  await expect(page.getByRole('status').last()).toBeVisible();

  // The form resets once the save is answered; the list must not go back to
  // Member, or the next press of the button would undo the change.
  await expect(role.getByLabel('Role', { exact: true })).toHaveValue('admin');
});

test('clearing the invoice filter clears the lists that chose it', async ({ page }) => {
  await signIn(page);
  await page.goto('/invoices');
  const filter = page.getByRole('form', { name: 'Filter invoices' });
  await filter.getByLabel('Status').selectOption('paid');
  await filter.getByRole('button', { name: 'Apply' }).click();
  await page.waitForURL(/status=paid/);
  await filter.getByRole('link', { name: 'Clear' }).click();
  await page.waitForURL((url) => url.pathname === '/invoices' && url.search === '');
  await expect(filter.getByLabel('Status')).toHaveValue('');
});

test('a refused sign-in keeps the email and asks for the password again', async ({ page }) => {
  const email = `nobody-${randomUUID().slice(0, 8)}@authtest.local`;
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(randomUUID());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  // The password goes once the refusal has been drawn; the email must not.
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await expect(page.getByLabel('Password')).toBeFocused();
});

test('a lost answer is not recorded twice when the page is redrawn before saving again', async ({
  page,
}) => {
  const day = farFutureDate('expenses-and-packs');
  const note = `Redrawn ${randomUUID().slice(0, 8)}`;
  await page.clock.install();
  await signIn(page);
  await page.goto(`/days/${day}`);

  let dropped = false;
  await page.route(`**/days/${day}`, async (route) => {
    const request = route.request();
    if (!dropped && request.method() === 'POST' && request.headers()['next-action']) {
      dropped = true;
      await route.fetch();
      await route.abort('connectionreset');
      return;
    }
    await route.continue();
  });

  await openFinancialForm(page, 'Add an expense');
  const expense = page.getByRole('form', { name: 'Add an expense' });
  await expense.getByLabel('Amount').fill('6.40');
  await expense.getByLabel('Category').selectOption({ label: 'Premises' });
  await choosePayee(expense);
  await expense.getByLabel('Notes').fill(note);
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(expense.getByRole('alert')).toContainText('connection');
  expect(dropped).toBe(true);

  // The page is drawn again before the second try, as it is when the day
  // turns over or another save on the page is answered. Each drawing hands
  // the form a new key; the one the lost save went out under must be kept.
  //
  // The redraw is known to have landed when another form on the page shows a
  // new key. Waiting for the redraw's request to finish instead hung in CI:
  // there the browser reports every streamed page update as aborted once the
  // app has read it, so the request never "finishes".
  const revenueKey = page
    .getByRole('form', { name: 'Record counter revenue' })
    .locator('input[name="idempotencyKey"]');
  const keyBefore = await revenueKey.inputValue();
  await page.clock.setSystemTime(Date.now() + 26 * 60 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(revenueKey).not.toHaveValue(keyBefore);
  await expect(expense.getByLabel('Notes')).toHaveValue(note);

  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(expense.getByLabel('Amount')).toHaveValue('');
  await page.reload();
  await expect(page.getByText(note, { exact: true })).toHaveCount(1);
});

test('a draft keeps its buyer after the buyer is retired', async ({ page }) => {
  const date = farFutureDate('credit');
  const buyer = `Invented Bistro ${randomUUID().slice(0, 8)}`;
  await signIn(page);
  await addBuyer(page, buyer);

  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Buyer (optional)').selectOption({ label: buyer });
  await fillLine(form.getByRole('group', { name: 'Line 1' }), '1', '12.00');
  await form.getByRole('button', { name: 'Save as draft' }).click();
  await confirmFinancialEntry(page);
  await form.getByRole('link', { name: 'Open the draft' }).click();
  await expect(page.getByRole('heading', { name: /^Draft invoice/ })).toBeVisible();
  const draftUrl = page.url();

  await page.goto(`/reference?kind=buyer&q=${encodeURIComponent(buyer)}`);
  await page.getByRole('link', { name: buyer }).click();
  const record = page.getByRole('region', { name: buyer, exact: true });
  await record.getByRole('button', { name: 'Retire', exact: true }).click();
  await page
    .getByRole('dialog', { name: `Retire ${buyer}?` })
    .getByRole('button', { name: `Retire ${buyer}` })
    .click();
  await expect(record.getByRole('button', { name: 'Reactivate' })).toBeVisible();

  // Still on the draft's list, marked, so saving the draft does not drop them.
  await page.goto(draftUrl);
  const draft = page.getByRole('form', { name: 'Edit the draft invoice' });
  const chosen = draft.getByLabel('Buyer (optional)').locator('option:checked');
  await expect(chosen).toHaveText(`${buyer} (retired)`);
  await draft.getByRole('group', { name: 'Line 1' }).getByLabel('Quantity').fill('2');
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await confirmFinancialEntry(page);
  await expect(draft.getByRole('status')).toContainText(`to ${buyer}`);
  await page.reload();
  await expect(chosen).toHaveText(`${buyer} (retired)`);
});

test('adding a product from an invoice is not reviewed as the invoice', async ({ page }) => {
  const run = randomUUID().slice(0, 8);
  const name = `Invented blend ${run}`;
  await signIn(page);
  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByRole('button', { name: 'Product not listed? Add a product' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  const type = dialog.getByLabel('Product type');
  const typeValue = await type
    .locator('option', { hasText: 'E2E Coffee' })
    .first()
    .getAttribute('value');
  await type.selectOption(typeValue!);
  await dialog.getByLabel('Brand').fill('Invented Roasters');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();

  // The product is added and chosen; the invoice has not been asked about.
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Confirm and save/ })).toHaveCount(0);
  await expect(
    form
      .getByRole('group', { name: 'Line 1' })
      .getByLabel('Product', { exact: true })
      .locator('option:checked'),
  ).toContainText(name);
});

test('the invoice review reads out the payment terms and the date in words', async ({ page }) => {
  const date = farFutureDate('credit');
  const buyer = `Invented Grocer ${randomUUID().slice(0, 8)}`;
  await signIn(page);
  await addBuyer(page, buyer);

  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Sale', { exact: true }).selectOption('credit');
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Buyer', { exact: true }).selectOption({ label: buyer });
  await form.getByLabel('Payment terms').selectOption('30');
  await fillLine(form.getByRole('group', { name: 'Line 1' }), '1', '9.00');
  await form.getByRole('button', { name: 'Save as draft' }).click();

  // Asked about before anything is saved: the terms are part of what is
  // being agreed to, and the date is read as a day, not as digits.
  await expect(page.getByRole('button', { name: /^Confirm and save/ })).toBeVisible();
  const said = (term: string) =>
    page
      .getByRole('term')
      .filter({ hasText: new RegExp(`^${term}$`) })
      .locator('xpath=following-sibling::dd[1]');
  await expect(said('Payment terms')).toContainText('30');
  await expect(said('Date')).toHaveText(
    new RegExp(`^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d{1,2} [A-Z][a-z]{2} ${date.slice(0, 4)}$`),
  );
});

test('a refused line’s error does not move to another line when a line is removed', async ({
  page,
}) => {
  const date = farFutureDate('credit');
  await signIn(page);
  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Date').fill(date);
  await fillLine(form.getByRole('group', { name: 'Line 1' }), '1', 'abc');
  await form.getByRole('button', { name: 'Add a line' }).click();
  await fillLine(form.getByRole('group', { name: 'Line 2' }), '1', '11.00');
  await form.getByRole('button', { name: /^Issue invoice/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('group', { name: 'Line 1' }).locator('.error')).toHaveCount(1);

  // The good line moves up into the refused line's place, without its error.
  await form.getByRole('button', { name: 'Remove line 1' }).click();
  const moved = form.getByRole('group', { name: 'Line 1' });
  await expect(moved.getByLabel('Unit price')).toHaveValue('11.00');
  await expect(moved.locator('.error')).toHaveCount(0);
});

test('the import summary describes the file that was checked, not the list moved since', async ({
  page,
}) => {
  const day = (n: number) =>
    new Date(Date.UTC(2197, 5, 1) + (test.info().workerIndex * 10 + n) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  await signIn(page);
  await page.goto('/import');
  await page.getByLabel('The file holds').selectOption({ label: 'Daily revenue' });
  await page.getByLabel('CSV file').setInputFiles({
    name: 'invented.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Date,Amount,Notes\n${day(1)},80,\n${day(2)},95.50,`),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText(/invented\.csv has 2 days/)).toBeVisible();

  await page.getByLabel('The file holds').selectOption({ label: 'Expenses' });
  await expect(page.getByText(/invented\.csv has 2 days/)).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Category · paid to' })).toHaveCount(0);
});
