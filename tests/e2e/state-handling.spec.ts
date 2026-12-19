import { expect, test, type Browser, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { openFinancialForm } from './financial-actions';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { ADMIN_EMAIL, OWNER_EMAIL } from './seed-users';
import { choosePayee } from './payee';

/**
 * What a page does with what it holds in the browser while the server moves
 * on: a save whose answer never arrived, a tab left open past midnight, a
 * product whose stock changed after it was chosen, a refused save, and a
 * record someone else changed while it was being edited. Every name and
 * figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email: string, shop?: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, shop);
  await page.waitForURL('/');
}

/** A second person, in a browser of their own. */
async function secondPerson(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, email);
  return page;
}

test('a save whose answer is lost keeps the form, and saving again does not record it twice', async ({
  page,
}) => {
  const day = farFutureDate('expenses-and-packs');
  const note = `Lost answer ${randomUUID().slice(0, 8)}`;
  await signIn(page, ADMIN_EMAIL);
  await page.goto(`/days/${day}`);

  // The first save reaches the server and is stored, but its answer never
  // comes back, as when a phone drops off the shop's wifi mid-save.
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
  await expense.getByLabel('Amount').fill('7.25');
  await expense.getByLabel('Category').selectOption({ label: 'Premises' });
  await choosePayee(expense);
  await expense.getByLabel('Notes').fill(note);
  await expense.getByRole('button', { name: /^Record expense/ }).click();

  // The form is still there with everything typed, and says what happened.
  await expect(expense.getByRole('alert')).toContainText('connection');
  await expect(expense.getByLabel('Amount')).toHaveValue('7.25');
  await expect(expense.getByLabel('Notes')).toHaveValue(note);
  expect(dropped).toBe(true);

  // Saving again resolves to the entry the first save stored.
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(expense.getByLabel('Amount')).toHaveValue('');
  await page.reload();
  await expect(page.getByText(note, { exact: true })).toHaveCount(1);
});

test('a page left open past midnight fetches the new day', async ({ page }) => {
  await page.clock.install();
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/expenses');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // A refresh of this page, not a prefetch of another.
  const refreshed = page.waitForRequest(
    (request) =>
      request.method() === 'GET' &&
      request.headers()['rsc'] === '1' &&
      !request.headers()['next-router-prefetch'] &&
      new URL(request.url()).pathname === '/expenses',
    { timeout: 10_000 },
  );
  await page.clock.setSystemTime(Date.now() + 26 * 60 * 60 * 1000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
});

test('the stock warning on a move follows stock received after the product was chosen', async ({
  page,
}) => {
  const date = farFutureDate('daily-workflow');
  const run = randomUUID().slice(0, 8);
  const typeName = `Lamp ${run}`;
  const name = `Desk lamp ${run}`;
  await signIn(page, OWNER_EMAIL, FIRST_SHOP);
  await page.goto('/stock');

  const types = page.getByRole('region', { name: 'Product types' });
  await types.getByRole('button', { name: 'Add type', exact: true }).click();
  const addType = page.getByRole('dialog', { name: 'Add a product type' });
  await addType.getByLabel('Type name').fill(typeName);
  await addType.getByLabel('Sold').selectOption('count');
  await addType.getByRole('button', { name: 'Add type', exact: true }).click();
  await expect(addType.getByRole('status')).toContainText('Type added.');
  await addType.getByRole('button', { name: 'Close', exact: true }).click();

  // Five received.
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const receive = page.getByRole('form', { name: 'Receive stock' });
  await receive.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog.getByLabel('Product type').selectOption({ label: `${typeName} (by count)` });
  await dialog.getByLabel('Brand').fill('Invented Light');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('5');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 5 units');
  await page.reload();

  // The product is chosen on the move form, which is then put aside.
  await page.getByRole('button', { name: 'Move stock', exact: true }).click();
  const move = page.getByRole('form', { name: 'Move stock' });
  const product = move.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await move.getByLabel('To shop').selectOption({ label: SECOND_SHOP });
  await move.getByLabel('Units moved').fill('6');
  await expect(move.getByText('Only 5 units in stock here')).toBeVisible();
  await move.getByLabel('Units moved').fill('');
  await page
    .getByRole('dialog', { name: 'Move stock to another shop' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  // Three more arrive.
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await receive.getByLabel('Product', { exact: true }).selectOption(value!);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('3');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 3 units');
  await page
    .getByRole('dialog', { name: 'Receive stock' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  // Six of the eight now here is not more than the shop has.
  await page.getByRole('button', { name: 'Move stock', exact: true }).click();
  await move.getByLabel('Units moved').fill('6');
  await expect(move.getByText(/in stock here/)).toHaveCount(0);
  await move.getByLabel('Units moved').fill('9');
  await expect(move.getByText('Only 8 units in stock here')).toBeVisible();
});

test('a refused save keeps what was typed', async ({ page }) => {
  const payee = `Kept payee ${randomUUID().slice(0, 8)}`;
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/reference?kind=payee');

  // A payee with no category is refused; the name stays to be finished.
  await page.getByRole('button', { name: 'Add payee', exact: true }).click();
  const add = page.getByRole('form', { name: 'Add a payee' });
  await add.getByLabel('Name').fill(payee);
  await add.getByRole('button', { name: 'Add payee' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Choose at least one category' }),
  ).toBeVisible();
  await expect(add.getByLabel('Name')).toHaveValue(payee);

  // Finished and saved, the form clears for the next one.
  await add.getByLabel('Premises').check();
  await add.getByRole('button', { name: 'Add payee' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added.' })).toBeVisible();
  await expect(add.getByLabel('Name')).toHaveValue('');
});

test('a cost typed before someone else changed it is refused, not saved over theirs', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const date = farFutureDate('daily-workflow');
  const run = randomUUID().slice(0, 8);
  const typeName = `Rug ${run}`;
  const name = `Hall rug ${run}`;
  const label = `Invented Loom · ${name} (${typeName})`;
  await signIn(page, OWNER_EMAIL, FIRST_SHOP);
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
  await dialog.getByLabel('Brand').fill('Invented Loom');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('2');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 2 units');
  await page.reload();

  // This person starts typing a new cost, and leaves it unsaved.
  const manage = (on: Page) =>
    on
      .getByRole('table', { name: /stock on hand/ })
      .getByRole('row', { name: new RegExp(name) })
      .getByRole('button', { name: 'Manage product' });
  await manage(page).click();
  const cost = page.getByRole('form', { name: `Cost of ${label}` });
  await cost.getByRole('textbox').fill('4.00');
  await page
    .getByRole('dialog', { name: label })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  // Meanwhile someone else sets the cost.
  const other = await secondPerson(browser, OWNER_EMAIL);
  await other.goto('/stock');
  await manage(other).click();
  const theirs = other.getByRole('form', { name: `Cost of ${label}` });
  await theirs.getByRole('textbox').fill('5.00');
  await theirs.getByRole('button', { name: 'Save' }).click();
  await expect(theirs.getByRole('status')).toContainText('Cost updated');

  // This page saves something else, so it is drawn again with their version.
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const product = receive.getByLabel('Product', { exact: true });
  const value = await product.locator('option', { hasText: name }).first().getAttribute('value');
  await product.selectOption(value!);
  await receive.getByLabel('Date received').fill(date);
  await receive.getByLabel('Units received').fill('1');
  await receive.getByRole('button', { name: /^Receive stock/ }).click();
  await expect(receive.getByRole('status')).toContainText('Receipt of 1 unit');
  await page
    .getByRole('dialog', { name: 'Receive stock' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  // Saving the cost now would quietly undo theirs.
  await manage(page).click();
  await expect(cost.getByRole('textbox')).toHaveValue('4.00');
  await cost.getByRole('button', { name: 'Save' }).click();
  await expect(cost.getByRole('alert')).toContainText('Someone else changed');
  await other.reload();
  await expect(
    other
      .getByRole('table', { name: /stock on hand/ })
      .getByRole('row', { name: new RegExp(name) }),
  ).toContainText('$5.00');
});
