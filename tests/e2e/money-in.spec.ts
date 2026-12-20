import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { E2E_PAYEE } from './payee';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * Money in that is not revenue (migration 0044): an administrator records
 * what the owner put in and a supplier's refund, and voids one entered by
 * mistake; the owner's profit and loss lists it under the result. A member
 * has neither the page nor the link.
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

test('an administrator records money in, and voids one entered by mistake', async ({ page }) => {
  // Recorded on today's date, as the form offers: the app refuses a day far
  // ahead. The notes carry this worker's own mark, and the refund is voided
  // again, so no figure another spec reads is left changed.
  const mark = `E2E ${test.info().workerIndex}-${Date.now()}`;
  await signIn(page, ADMIN_EMAIL);
  // In the Admin section, which stays folded until it is wanted.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.locator('summary', { hasText: 'Admin' }).click();
  await nav.getByRole('link', { name: 'Other money in' }).click();
  await page.waitForURL(/\/money-in/);
  await expect(page.getByRole('heading', { level: 1, name: 'Other money in' })).toBeVisible();

  await openFinancialForm(page, 'Record money in');
  const form = page.getByRole('form', { name: 'Record money in' });
  // Who it is from is asked only of a refund.
  await expect(form.getByLabel('Category')).toHaveCount(0);
  await form.getByLabel('Amount').fill('2,500.00');
  await form.getByLabel('Kind').selectOption({ label: 'Put in by the owner' });
  await form.getByLabel('Notes').fill(`${mark} savings`);
  await form.getByRole('button', { name: /^Record money in/ }).click();
  await expect(form.getByRole('status')).toContainText('Put in by the owner: $2,500.00');

  await form.getByLabel('Amount').fill('45.00');
  await form.getByLabel('Kind').selectOption({ label: 'Refund from a supplier' });
  await form.getByLabel('Category').selectOption({ label: 'Premises' });
  await form.getByLabel('Supplier').selectOption({ label: E2E_PAYEE });
  await form.getByLabel('Notes').fill(`${mark} refund`);
  await form.getByRole('button', { name: /^Record money in/ }).click();
  await expect(form.getByRole('status')).toContainText('Refund from a supplier: $45.00');

  await page.reload();
  const table = page.getByRole('table', { name: /^Money in that is not a sale/ });
  const capital = table.getByRole('row', { name: new RegExp(`${mark} savings`) });
  await expect(capital).toContainText('Put in by the owner');
  await expect(capital).toContainText('$2,500.00');
  const refund = table.getByRole('row', { name: new RegExp(`${mark} refund`) });
  await expect(refund).toContainText(`${E2E_PAYEE} · Premises`);

  // The refund was entered by mistake: voided, it stays listed and cannot be
  // voided twice.
  await refund.getByRole('button', { name: 'Void', exact: true }).click();
  const voiding = refund.getByRole('form', { name: 'Void the entry' });
  await voiding.getByLabel('Reason').fill(`${mark} never arrived`);
  await voiding.getByRole('button', { name: 'Void entry' }).click();
  const voided = table.getByRole('row', { name: new RegExp(`${mark} never arrived`) });
  await expect(voided).toContainText('Voided:');
  await expect(voided.getByRole('button', { name: 'Void', exact: true })).toHaveCount(0);
});

test('profit and loss takes a refund off its category and lists the rest under the result', async ({
  page,
}) => {
  // A far-future day of the reports block, which no other test is given
  // (the app refuses a date that far ahead, so the rows are written directly).
  const date = farFutureDate('reports');
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    const capital = await pool.query(
      `INSERT INTO money_in (shop_id, business_date, kind, amount_cents)
       SELECT s.id, $1, 'capital', 120000 FROM shops s WHERE s.name = 'North'`,
      [date],
    );
    const refund = await pool.query(
      `INSERT INTO money_in (shop_id, business_date, kind, amount_cents, category_id, payee_id)
       SELECT s.id, $1, 'refund', 3000, c.id, p.id
         FROM shops s, expense_categories c, payees p
        WHERE s.name = 'North' AND c.name = 'Premises' AND p.normalized_key = lower($2)`,
      [date, E2E_PAYEE],
    );
    expect([capital.rowCount, refund.rowCount]).toEqual([1, 1]);
  } finally {
    await pool.end();
  }

  await signIn(page, OWNER_EMAIL);
  await page.goto(`/profit?from=${date}&to=${date}`);
  const statement = page.getByRole('table', { name: /^Profit and loss from/ });
  await expect(statement.getByRole('row', { name: /^Total revenue/ })).toContainText('$0.00');
  const premises = statement.getByRole('row', { name: /^Premises/ });
  await expect(premises).toContainText('-$30.00');
  await expect(premises).toContainText('less $30.00 refunded');
  await expect(statement.getByRole('row', { name: /^Net profit/ })).toContainText('$30.00');
  await expect(statement.getByRole('row', { name: /^Put in by the owner/ })).toContainText(
    '$1,200.00',
  );
  await expect(statement.getByRole('row', { name: /^Total paid in, not revenue/ })).toContainText(
    '$1,200.00',
  );

  await page.goto(`/money-in?from=${date}&to=${date}`);
  const totals = page.getByRole('region', { name: 'Money in for the selected range' });
  await expect(totals).toContainText('$1,200.00');
  await expect(totals).toContainText('$30.00');
});

test('other income, such as rent received, counts as revenue on the day, Reports and profit and loss', async ({
  page,
}) => {
  const date = farFutureDate('reports');
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    const income = await pool.query(
      `INSERT INTO money_in (shop_id, business_date, kind, amount_cents, notes)
       SELECT s.id, $1, 'income', 65000, 'Rent from the flat upstairs'
         FROM shops s WHERE s.name = 'North'`,
      [date],
    );
    expect(income.rowCount).toBe(1);
  } finally {
    await pool.end();
  }

  await signIn(page, OWNER_EMAIL);
  // The form says which kind is revenue.
  await page.goto('/money-in');
  await openFinancialForm(page, 'Record money in');
  const form = page.getByRole('form', { name: 'Record money in' });
  await form.getByLabel('Kind').selectOption({ label: 'Other income' });
  await expect(form.getByText(/Counted as revenue/)).toBeVisible();
  await expect(form.getByLabel('Category')).toHaveCount(0);

  await page.goto(`/days/${date}`);
  const day = page.getByRole('region', { name: 'Totals for the day' });
  await day.locator('summary', { hasText: 'Revenue breakdown' }).click();
  await expect(day.locator('dl')).toContainText('Other income');
  await expect(day.locator('dl')).toContainText('$650.00');

  await page.goto(`/reports?from=${date}&to=${date}`);
  await expect(
    page.getByRole('table', { name: /^Revenue for each period/ }).getByRole('columnheader', {
      name: 'Other income',
    }),
  ).toBeVisible();

  await page.goto(`/profit?from=${date}&to=${date}`);
  const statement = page.getByRole('table', { name: /^Profit and loss from/ });
  await expect(statement.getByRole('row', { name: /^Other income/ })).toContainText('$650.00');
  await expect(statement.getByRole('row', { name: /^Total revenue/ })).toContainText('$650.00');
  await expect(statement.getByRole('row', { name: /^Total paid in, not revenue/ })).toHaveCount(0);

  await page.goto(`/money-in?from=${date}&to=${date}`);
  const totals = page.getByRole('region', { name: 'Money in for the selected range' });
  await expect(totals).toContainText('Other income');
  await expect(totals).toContainText('counted as revenue');
});

test('a member has no page for it', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Other money in' }),
  ).toHaveCount(0);
  const response = await page.goto('/money-in');
  expect(response?.status()).toBe(403);
});
