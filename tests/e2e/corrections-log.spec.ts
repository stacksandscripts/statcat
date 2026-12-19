import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { farFutureDate } from './dates';
import { MEMBER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

test('the audit log searches, filters, and pages through older changes at both widths', async ({
  page,
}) => {
  const date = farFutureDate('daily-workflow');
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    // Playwright guards the test database. Use test dates for both timestamps
    // and business dates so the usual fixture sweep removes these audit rows.
    await pool.query(
      `WITH fixture AS (
         SELECT min(id) AS shop_id FROM shops
       )
       INSERT INTO revenue_audit (table_name, row_id, operation, occurred_at, row_before, row_after, reason)
       SELECT
         CASE WHEN item = 106 THEN 'daily_revenue' ELSE 'expenses' END,
         item, 'UPDATE',
         (($1::date + time '12:00') AT TIME ZONE 'UTC') + make_interval(secs => item)
           + CASE WHEN item = 107 THEN interval '1 day' ELSE interval '0' END,
         jsonb_build_object('shop_id', shop_id, 'business_date', $1::date, 'amount_cents', 10000),
         jsonb_build_object('shop_id', shop_id, 'business_date', $1::date, 'amount_cents', 12500),
         CASE WHEN item = 108 THEN 'Closing count checked' ELSE 'Duplicate invoice ' || item END
       FROM fixture, generate_series(1, 108) AS item`,
      [date],
    );
  } finally {
    await pool.end();
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto('/corrections');

  const form = page.getByRole('form', { name: 'Search corrections' });
  await expect(form.getByRole('searchbox')).toBeInViewport();
  await expect(form.getByLabel('From')).toBeHidden();
  await form.getByRole('searchbox').fill('duplicate invoice');
  await form.getByText('Filters', { exact: true }).click();
  await form.getByLabel('From').fill(date);
  await form.getByLabel('To', { exact: true }).fill(date);
  await form.getByRole('combobox', { name: 'Entry type' }).selectOption('expense');
  await form.getByRole('button', { name: 'Apply filters' }).click();

  const entries = page.getByRole('list', { name: 'Correction entries' }).locator(':scope > li');
  const pages = page.getByRole('navigation', { name: 'Correction pages', exact: true });
  await expect(entries).toHaveCount(25);
  await expect(entries.first()).toContainText('Duplicate invoice 105');
  const diff = entries.first().getByRole('table', { name: 'Changed values' });
  await expect(diff.getByRole('columnheader', { name: 'Before' })).toBeVisible();
  await expect(diff.getByRole('columnheader', { name: 'After' })).toBeVisible();
  await expect(diff.getByRole('cell', { name: '$100.00', exact: true })).toBeVisible();
  await expect(diff.getByRole('cell', { name: '$125.00', exact: true })).toBeVisible();
  await pages.getByRole('link', { name: 'Next page' }).click();
  await expect(entries.first()).toContainText('Duplicate invoice 80');

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (let index = 3; index <= 5; index++) {
    await pages.getByRole('link', { name: 'Next page' }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]page=${index}(?:#|$)`));
  }
  await expect(entries).toHaveCount(5);
  await expect(entries.last()).toContainText('Duplicate invoice 1');
  await expect(pages.getByRole('link', { name: 'Next page' })).toBeHidden();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    q: 'duplicate invoice',
    from: date,
    to: date,
    kind: 'expense',
  });
  await form.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).not.toHaveURL(/[?&]page=/);
  await expect(entries.first()).toContainText('Duplicate invoice 105');
});
