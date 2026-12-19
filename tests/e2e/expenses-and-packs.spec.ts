import { openFinancialForm } from './financial-actions';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { choosePayee } from './payee';
import { chooseProduct, E2E_PRODUCT } from './product';
import { openRange } from './range';

/**
 * The views added so expenses and inventory are more than a per-day list.
 *
 * Each test works on its own far-future date, because business rows cannot be
 * hard-deleted and a shared date would let one test see another's entries.
 */

const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

/** A day of this spec's own; see dates.ts. */
const nextDate = () => farFutureDate('expenses-and-packs');

async function signIn(page: Page, email = MEMBER_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

test('an expense recorded on a day shows up in the expense view', async ({ page }) => {
  const date = nextDate();
  await signIn(page);

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  await page.getByRole('form', { name: 'Add an expense' }).getByLabel('Amount').fill('125.00');
  await page
    .getByRole('form', { name: 'Add an expense' })
    .getByLabel('Category')
    .selectOption({ label: 'Delivery' });
  await choosePayee(page.getByRole('form', { name: 'Add an expense' }));
  await page.getByRole('form', { name: 'Add an expense' }).getByLabel('Notes').fill('Cab fare');
  await page.getByRole('button', { name: /^Record expense at / }).click();
  await expect(page.getByRole('cell', { name: 'Delivery' }).first()).toBeVisible();

  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await expect(page.getByLabel('Expense totals')).toContainText('$125.00');
  // Both the category breakdown and the individual entry are present.
  await expect(page.getByRole('link', { name: 'Delivery' })).toBeVisible();
  await expect(page.getByText('Cab fare')).toBeVisible();
});

test('the Expenses list opens the exact entry before any correction is made', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const date = nextDate();
  await signIn(page, ADMIN_EMAIL);
  await page.goto(`/days/${date}`);

  await openFinancialForm(page, 'Add an expense');
  const expense = page.getByRole('form', { name: 'Add an expense' });
  for (const note of ['First cab fare', 'Second cab fare']) {
    await expense.getByLabel('Amount').fill('42.00');
    await expense.getByLabel('Category').selectOption({ label: 'Delivery' });
    await choosePayee(expense);
    await expense.getByLabel('Notes').fill(note);
    await expense.getByRole('button', { name: /^Record expense/ }).click();
    await expect(page.getByRole('cell', { name: new RegExp(note) })).toBeVisible();
  }

  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page
    .getByRole('table', { name: /Individual expense entries/ })
    .getByRole('row', { name: /First cab fare/ })
    .getByRole('link', { name: 'View entry', exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/days/${date}#expense-entry-\\d+$`));

  const target = page.getByRole('row', { name: /First cab fare/ });
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('id', new URL(page.url()).hash.slice(1));
  await target.getByRole('link', { name: 'Correct or void' }).click();
  await expect(page.getByRole('heading', { name: 'Correct or void the expense' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Correct this entry' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  await expect(
    page.getByRole('form', { name: 'Correct this entry' }).getByLabel('Notes'),
  ).toHaveValue('First cab fare');
});

test('a category can be filtered down to its own entries', async ({ page }) => {
  const date = nextDate();
  await signIn(page);

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  for (const [amount, category] of [
    ['80.00', 'Packaging'],
    ['300.00', 'Premises'],
  ] as const) {
    await page.getByRole('form', { name: 'Add an expense' }).getByLabel('Amount').fill(amount);
    await page
      .getByRole('form', { name: 'Add an expense' })
      .getByLabel('Category')
      .selectOption({ label: category });
    await choosePayee(page.getByRole('form', { name: 'Add an expense' }));
    await page.getByRole('button', { name: /^Record expense at / }).click();
    await expect(page.getByRole('cell', { name: category }).first()).toBeVisible();
  }

  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page.getByRole('link', { name: 'Premises' }).click();

  await expect(page.getByRole('heading', { name: 'Premises entries' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Clear filter' })).toBeVisible();
});

test('Delivery checks lead with supplier performance and pages through the selected range', async ({
  page,
}) => {
  const date = nextDate();
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    // The Playwright configuration guards the test database. A bulk fixture
    // makes it possible to check the old cap without 205 browser submissions.
    const { rowCount } = await pool.query(
      `INSERT INTO pack_receipts
         (shop_id, business_date, product_id, size_id, expected_quantity, actual_quantity, notes)
       SELECT (SELECT min(id) FROM shops), $1, p.id, z.id, 10, 9, 'Receipt ' || item
       FROM generate_series(1, 205) AS item, products p
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties s ON s.id = p.variety_id
       JOIN product_types t ON t.id = p.product_type_id
       JOIN product_sizes z ON z.product_type_id = t.id AND z.normalized_key = 'qp'
       WHERE b.normalized_key = lower($2) AND s.normalized_key = lower($3)
         AND t.normalized_key = lower($4)
       ORDER BY item`,
      [date, E2E_PRODUCT.brand, E2E_PRODUCT.variety, E2E_PRODUCT.type],
    );
    expect(rowCount).toBe(205);
  } finally {
    await pool.end();
  }

  const url = `/deliveries?from=${date}&to=${date}`;
  const caption = `Individual delivery checks between ${date} and ${date}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto(url);
  const form = page.getByRole('form', { name: 'Check a delivery' });
  const supplier = page.getByRole('heading', { name: 'By supplier' });
  const ledger = page.getByRole('heading', { name: 'Receipts', exact: true });
  await expect(form).toBeHidden();
  await expect(supplier).toBeInViewport();
  expect((await supplier.boundingBox())!.y).toBeLessThan((await ledger.boundingBox())!.y);
  const trigger = page.getByRole('button', { name: 'Check a delivery', exact: true });
  await trigger.click();
  await form.getByLabel('Notes').fill('Draft receipt');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(form.getByLabel('Notes')).toHaveValue('Draft receipt');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  const totals = page.getByLabel('Inventory totals');
  await expect(totals).toContainText('1,845');
  const rows = page.getByRole('table', { name: caption }).locator('tbody tr');
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toContainText('Receipt 205');
  await expect(rows.last()).toContainText('Receipt 181');
  const pages = page.getByRole('navigation', { name: 'Receipt pages', exact: true });
  await pages.getByRole('link', { name: 'Next page' }).click();
  await expect(page).toHaveURL(`${url}&page=2#pack-receipts`);
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toContainText('Receipt 180');
  await expect(totals).toContainText('1,845');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileReceipts = page.getByRole('group', { name: caption });
  await expect(mobileReceipts.getByRole('listitem')).toHaveCount(25);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto(`${url}&page=9`);
  await expect(mobileReceipts.getByRole('listitem')).toHaveCount(5);
  await mobileReceipts.getByRole('listitem').first().locator('summary').click();
  await expect(mobileReceipts.getByText('Receipt 5', { exact: true })).toBeVisible();
  await expect(pages.getByRole('link', { name: 'Next page' })).toBeHidden();
  await expect(page.getByText('Showing 201–205 of 205 receipts')).toBeVisible();
  await openRange(page);
  const range = page.getByRole('form', { name: 'Delivery check range' });
  await expect(range.getByLabel('From')).toHaveValue(date);
  await expect(range.getByLabel('To', { exact: true })).toHaveValue(date);
  await range.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(url);
  await expect(mobileReceipts.getByRole('listitem')).toHaveCount(25);
});

/** Adds a product of the test type from the pack form, which selects it. */
async function addPackProduct(page: Page, form: Locator, brand: string, name: string) {
  await form.getByRole('button', { name: 'Product not listed? Add a product' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a product', exact: true });
  await dialog
    .getByLabel('Product type')
    .selectOption({ label: `${E2E_PRODUCT.type} (by weight)` });
  await dialog.getByLabel('Brand').fill(brand);
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Add product' }).click();
  await expect(dialog).toHaveCount(0);
}

test('inventory can be recorded, and a shortfall is called out', async ({ page }) => {
  const date = nextDate();
  const name = `Moonbeam ${randomUUID().slice(0, 8)}`;
  await signIn(page);
  await page.goto('/deliveries');

  // Scoped to the entry form: every recorded row carries a void control whose
  // label mentions its name, which would otherwise match here too.
  await openFinancialForm(page, 'Check a delivery');
  const form = page.getByRole('form', { name: 'Check a delivery' });
  await form.getByLabel('Date received').fill(date);
  // A product missing from the catalog is added without leaving the form.
  await addPackProduct(page, form, 'Zero Gravity', name);
  await expect(form.getByText('Checking a delivery does not change stock.')).toBeVisible();
  await form.getByLabel('Size', { exact: true }).selectOption({ label: 'QP (112 g)' });
  await form.getByLabel('Expected').fill('32');
  await form.getByLabel('Actually received').fill('30');
  await form.getByLabel('Notes').fill('Missing 2');
  await page.getByRole('button', { name: 'Record delivery check' }).click();
  // Wait for the save to confirm before navigating: a click returns as soon as
  // it is dispatched, so leaving immediately races the server action.
  await expect(page.getByRole('status')).toBeVisible();

  // The page defaults to the last thirty days, so look at the range the receipt
  // was actually recorded in.
  await page.goto(`/deliveries?from=${date}&to=${date}`);

  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toBeVisible();
  // The gap between expected and actual is the reason the record exists.
  await expect(row).toContainText('2 short');
  const totals = page.getByLabel('Inventory totals');
  await expect(totals).toContainText('Units missing');
  await expect(totals).toContainText('across 1 receipt');
  await expect(totals).toContainText('93.8%');

  // And the supplier breakdown answers who is short-shipping. Scoped by the
  // table's caption, since the brand also appears in the receipts table below.
  const byBrand = page.getByRole('table', { name: /by brand/ });
  await expect(byBrand.getByRole('row', { name: /Zero Gravity/ })).toContainText('93.8%');

  // Packs are what the supplier sent; stock still comes in on the Stock page.
  await page.goto('/stock');
  await expect(
    page.getByRole('table', { name: /stock on hand/ }).getByRole('row', { name: new RegExp(name) }),
  ).toContainText('Out of stock');
});

test('a pack is one of its product type’s sizes', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await page.goto('/deliveries');

  await openFinancialForm(page, 'Check a delivery');
  const form = page.getByRole('form', { name: 'Check a delivery' });
  await form.getByLabel('Date received').fill(date);
  await expect(form.getByLabel('Size', { exact: true })).toBeDisabled();
  await chooseProduct(form);
  // The test type's sizes (global-setup.ts), not a fixed list of weights.
  await expect(form.getByLabel('Size', { exact: true }).locator('option')).toHaveText([
    'Select size',
    'QP (112 g)',
    'HP (224 g)',
    'LB (448 g)',
  ]);
  await form.getByLabel('Size', { exact: true }).selectOption({ label: 'LB (448 g)' });
  await form.getByLabel('Expected').fill('4');
  await form.getByLabel('Actually received').fill('4');
  await page.getByRole('button', { name: 'Record delivery check' }).click();
  await expect(page.getByRole('status')).toBeVisible();
  await page.goto(`/deliveries?from=${date}&to=${date}`);

  const row = page
    .getByRole('table', { name: /Individual delivery checks/ })
    .getByRole('row', { name: new RegExp(E2E_PRODUCT.brand) });
  await expect(row).toContainText('LB (448 g)');
  await expect(row).toContainText(E2E_PRODUCT.type);
});

test('a delivery check must have a whole positive expected quantity', async ({ page }) => {
  await signIn(page);
  await page.goto('/deliveries');

  await openFinancialForm(page, 'Check a delivery');
  const form = page.getByRole('form', { name: 'Check a delivery' });
  await form.getByLabel('Date received').fill(nextDate());
  await chooseProduct(form);
  await form.getByLabel('Size', { exact: true }).selectOption({ label: 'QP (112 g)' });
  await form.getByLabel('Expected').fill('0');
  await form.getByLabel('Actually received').fill('0');
  await page.getByRole('button', { name: 'Record delivery check' }).click();

  await expect(page.locator('form .error')).toContainText('above zero');
});

test('reports group by year', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports?from=2026-01-01&to=2026-12-31&group=year');

  await expect(page.getByLabel('Group by')).toHaveValue('year');
  await expect(page.getByRole('table').first()).toContainText('2026');
});

test('the navigation reaches every view and marks the current one', async ({ page }) => {
  await signIn(page);

  for (const [name, heading] of [
    ['Reports', 'Reports'],
    ['Expenses', 'Expenses'],
    ['Deliveries', 'Delivery checks'],
    ['Days', 'Last fourteen days'],
  ] as const) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  }

  // The current page is announced, not merely coloured.
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Days' }),
  ).toHaveAttribute('aria-current', 'page');
});

test('an expense can be recorded without leaving the expenses page', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);

  // Scoped to the entry form: the page also lists entries and filters.
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill('64.50');
  await form.getByLabel('Category').selectOption({ label: 'Power' });
  await choosePayee(form);
  await form.getByLabel('Notes').fill('Electric');
  await page.getByRole('button', { name: /^Record expense at / }).click();

  await expect(form.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Record an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await expect(page.getByLabel('Expense totals')).toContainText('$64.50');
  await expect(page.getByText('Electric')).toBeVisible();
});

test('expenses export as CSV with provenance', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);

  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill('30.00');
  await form.getByLabel('Category').selectOption({ label: 'Packaging' });
  await choosePayee(form);
  await page.getByRole('button', { name: /^Record expense at / }).click();
  await expect(form.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Record an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await expect(page.getByLabel('Expense totals')).toContainText('$30.00');

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export CSV' }).click();
  const download = await downloadPromise;

  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const csv = Buffer.concat(chunks).toString('utf8');

  expect(csv).toContain('# Statcat expense report');
  expect(csv).toContain(`# Range from,${date}`);
  // Money as a plain decimal, so a spreadsheet reads a number not a label.
  expect(csv).toContain('30.00');
  expect(csv).not.toContain('$');
});

test('the report shows breakdowns over counter days', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports?from=2026-08-10&to=2026-09-11&group=week');

  const breakdown = page.getByLabel('Breakdown for the selected range');
  await expect(breakdown).toContainText('Average counter day');
  await expect(breakdown).toContainText('Median counter day');
  await expect(breakdown).toContainText('Best counter day');
  await expect(breakdown).toContainText('Weakest counter day');
  await expect(breakdown).toContainText('Expense ratio');
});

test('expense analytics stay above the paged ledger and recording opens on demand', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const date = nextDate();
  await signIn(page);
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);

  const open = page.getByRole('button', { name: 'Record expense', exact: true });
  const editor = page.getByRole('dialog', { name: 'Record an expense' });
  const form = editor.getByRole('form', { name: 'Record an expense' });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(editor).toBeHidden();
    await open.click();
    await expect(editor.getByRole('heading')).toBeFocused();
    await form.getByLabel('Notes').fill('Unsubmitted draft');
    await editor.press('Escape');
    await expect(open).toBeFocused();
    await open.click();
    await expect(form.getByLabel('Notes')).toHaveValue('Unsubmitted draft');
    await editor.getByRole('button', { name: 'Close', exact: true }).click();
  }

  await open.click();
  for (let index = 1; index <= 27; index++) {
    await form.getByLabel('Date', { exact: true }).fill(date);
    await form.getByLabel('Amount').fill('1.00');
    await form
      .getByLabel('Category')
      .selectOption({ label: index === 27 ? 'Premises' : 'Packaging' });
    await choosePayee(form);
    await form.getByLabel('Notes').fill(`Expense fixture ${index}`);
    await form.getByRole('button', { name: /^Record expense/ }).click();
    await expect(form.getByRole('status')).toContainText(
      index === 27 ? '(Premises)' : '(Packaging)',
    );
    await expect(form.getByLabel('Amount')).toHaveValue('');
  }
  await editor.getByRole('button', { name: 'Close', exact: true }).click();

  const trend = page.getByRole('heading', { name: 'Spend over time' });
  const ledger = page.getByRole('region', { name: 'Expense ledger' });
  const rows = ledger
    .getByRole('table', { name: /Individual expense entries/ })
    .locator('tbody tr');
  const range = page.getByRole('form', { name: 'Expense range' });
  const categoryFilter = ledger.getByRole('form', { name: 'Filter expense entries' });
  const pageNav = ledger.getByRole('navigation', { name: 'Expense pages', exact: true });
  const totals = page.getByRole('region', { name: 'Expense totals' });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' });
    await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
    expect((await trend.boundingBox())!.y).toBeLessThan((await ledger.boundingBox())!.y);
    await expect(editor).toBeHidden();
    await expect(rows).toHaveCount(25);
    await expect(rows.first()).toContainText('Expense fixture 27');

    await categoryFilter.getByLabel('Entry category').selectOption({ label: 'Packaging' });
    await categoryFilter.getByRole('button', { name: 'Filter entries', exact: true }).click();
    await expect(ledger.getByRole('heading', { name: 'Packaging entries' })).toBeVisible();
    await expect(ledger).toContainText('Showing 1–25 of 26 entries');
    await expect(rows).toHaveCount(25);
    await expect(rows.first()).toContainText('Expense fixture 26');
    await expect(rows.last()).toContainText('Expense fixture 2');
    await expect(totals).toContainText('$27.00');
    const category = new URL(page.url()).searchParams.get('category');
    expect(category).not.toBeNull();

    await pageNav.getByRole('link', { name: 'Next page' }).click();
    await expect(ledger).toContainText('Showing 26–26 of 26 entries');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Expense fixture 1');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      from: date,
      to: date,
      group: 'day',
      category,
      page: '2',
    });
    await expect(totals).toContainText('$27.00');
    await pageNav.getByRole('link', { name: 'Previous page' }).click();
    await expect(rows).toHaveCount(25);
    await pageNav.getByRole('link', { name: 'Next page' }).click();
    await expect(rows).toHaveCount(1);
    await openRange(page);
    await range.getByLabel('Group by').selectOption('week');
    await range.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(ledger.getByRole('heading', { name: 'Packaging entries' })).toBeVisible();
    await expect(rows).toHaveCount(25);
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      from: date,
      to: date,
      group: 'week',
      category,
    });
  }
});
