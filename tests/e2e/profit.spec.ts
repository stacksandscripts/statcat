import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { farFutureDate } from './dates';
import { E2E_PAYEE } from './payee';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, OWNER_EMAIL } from './seed-users';
import { pdfText } from '../unit/pdf-text';

/**
 * Profit and loss (migration 0031): the owner's statement, and which expense
 * categories count as stock bought. Nobody else has the page or the link.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

test('the owner marks a category as stock bought and reads profit and loss', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Profit and loss' })
    .click();
  await page.waitForURL(/\/profit/);
  await expect(page.getByRole('heading', { level: 1, name: 'Profit and loss' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'counts as stock bought' }),
  ).toBeVisible();
  const statement = page.getByRole('table', { name: /^Profit and loss from/ });
  for (const line of [
    'Total revenue',
    'Total cost of goods sold',
    'Total running costs',
    'Net profit',
  ]) {
    await expect(statement.getByRole('rowheader', { name: line, exact: true })).toBeVisible();
  }

  // Power is a running cost until the owner says it buys stock.
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Power', exact: true }).click();
  const setting = page.getByRole('region', { name: 'Profit and loss' });
  await expect(setting).toContainText('A running cost');
  await setting.getByRole('button', { name: 'Count as stock bought' }).click();
  await expect(setting.getByRole('status')).toContainText('counts these expenses as stock bought');
  await expect(setting).toContainText('Stock bought:');

  await page.goto('/profit');
  await expect(page.getByRole('status').filter({ hasText: 'counts as stock bought' })).toHaveCount(
    0,
  );

  // And back, so other specs find it as it was.
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Power', exact: true }).click();
  await setting.getByRole('button', { name: 'Count as a running cost' }).click();
  await expect(setting).toContainText('A running cost');
});

test('the owner marks a category as not a business cost, and it leaves the costs', async ({
  page,
}) => {
  // Fuel, which no other test changes: tests in this file run side by side.
  await signIn(page, OWNER_EMAIL);
  // A day of the reports block: no two tests in a run are given the same one.
  const DRAW_DATE = farFutureDate('reports');
  // A drawing of 12.00 under Fuel, on a far-future day of this spec's own
  // (the app refuses a date that far ahead, so it is written directly).
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    const { rowCount } = await pool.query(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
       SELECT s.id, $1, 1200, c.id, p.id
         FROM shops s, expense_categories c, payees p
        WHERE s.name = 'North' AND c.name = 'Fuel' AND p.normalized_key = lower($2)`,
      [DRAW_DATE, E2E_PAYEE],
    );
    expect(rowCount).toBe(1);
  } finally {
    await pool.end();
  }

  const range = `/profit?from=${DRAW_DATE}&to=${DRAW_DATE}`;
  await page.goto(range);
  const statement = page.getByRole('table', { name: /^Profit and loss from/ });
  await expect(statement.getByRole('row', { name: /Total running costs/ })).toContainText('12.00');
  await expect(statement).not.toContainText('not a business cost');

  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Fuel', exact: true }).click();
  const setting = page.getByRole('region', { name: 'Profit and loss' });
  await setting.getByRole('button', { name: 'Not a business cost' }).click();
  await expect(setting.getByRole('status')).toContainText('leaves these expenses out of the costs');
  await expect(setting).toContainText('Not a business cost:');
  // One or the other: stock bought is not offered while it is not a cost.
  await expect(setting.getByRole('button', { name: 'Count as stock bought' })).toHaveCount(0);

  await page.goto(range);
  await expect(statement.getByRole('row', { name: /Total running costs/ })).toContainText('0.00');
  await expect(statement.getByRole('row', { name: /^Net profit/ })).toContainText('0.00');
  await expect(
    statement.getByRole('row', { name: /Total paid out, not a business cost/ }),
  ).toContainText('12.00');

  // And back, so other specs find it as it was.
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Fuel', exact: true }).click();
  await setting.getByRole('button', { name: 'Count as a running cost' }).click();
  await expect(setting).toContainText('A running cost');
});

test('an administrator has no profit and loss', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profit and loss' }),
  ).toHaveCount(0);
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Power', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Profit and loss' })).toHaveCount(0);
  const response = await page.goto('/profit');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { level: 1, name: 'Profit and loss' })).toHaveCount(0);
});

test('the owner downloads profit and loss as a PDF; an administrator cannot', async ({
  page,
  browser,
}) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/profit');
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(
    /-profit-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.pdf$/,
  );
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  const text = pdfText(Buffer.concat(chunks)).join(' ');
  for (const line of [
    'PROFIT AND LOSS',
    'Total revenue',
    'Gross profit',
    'Net profit',
    'Page 1 of',
  ]) {
    expect(text).toContain(line);
  }

  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await signIn(adminPage, ADMIN_EMAIL);
  const refused = await adminPage.request.get('/api/profit/pdf', { maxRedirects: 0 });
  // Refused with a status, never the file.
  expect([303, 403]).toContain(refused.status());
  expect(refused.headers()['content-type']).not.toBe('application/pdf');
  await admin.close();
});

test('the owner reads profit and loss for all shops, a column per shop', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/profit');
  const scope = page.getByRole('navigation', { name: 'Which shops' });
  await expect(scope.getByRole('link', { name: 'North' })).toHaveAttribute('aria-current', 'true');
  await scope.getByRole('link', { name: 'All shops' }).click();
  await page.waitForURL(/shops=all/);

  const table = page.getByRole('table', { name: /by shop$/ });
  await expect(table.getByRole('columnheader', { name: 'North' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Total' })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: 'Net profit' })).toBeVisible();
  // The PDF is one shop's; the whole business is a CSV.
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveCount(0);

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^statcat-all-shops-profit-.*\.csv$/);
});
