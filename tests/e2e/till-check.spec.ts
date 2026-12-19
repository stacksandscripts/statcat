import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * The daily till check (migration 0047): a member types the cash the till
 * started with, took, paid out and holds; the day says how far the count is
 * over or short, Reports lists it, and an administrator voids a wrong check
 * so the till can be counted again. Every figure is invented.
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

test('a member checks the till, the day says it is short, and an administrator voids the check', async ({
  page,
  browser,
}) => {
  const date = farFutureDate('daily-workflow');
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);
  await expect(page.getByText('The till has not been checked for this day.')).toBeVisible();

  await openFinancialForm(page, 'Check the till');
  const form = page.getByRole('form', { name: 'Check the till' });
  await form.getByLabel('Cash at the start').fill('100.00');
  await form.getByLabel('Cash taken').fill('450.00');
  await form.getByLabel('Cash paid out').fill('30.00');
  // The sum is shown before anything is saved.
  await expect(form).toContainText('Should be in the till$520.00');
  await form.getByLabel('Cash counted').fill('518.00');
  await expect(form).toContainText('ResultShort by $2.00');
  await form.getByLabel('Notes').fill('Coins not recounted');
  await form.getByRole('button', { name: /^Record till check/ }).click();

  const recorded = page.getByLabel('Recorded till check');
  await expect(recorded).toContainText('Should be in the till$520.00');
  await expect(recorded).toContainText('Cash counted$518.00');
  await expect(recorded).toContainText('ResultShort by $2.00');
  // A day is checked once, and a member cannot void the check.
  await expect(page.getByRole('button', { name: 'Check the till' })).toHaveCount(0);
  await expect(recorded.getByRole('button', { name: 'Void', exact: true })).toHaveCount(0);
  // The check is no part of the day's revenue.
  await expect(page.getByRole('region', { name: 'Totals for the day' })).toContainText(
    'Revenue$0.00',
  );

  await page.goto(`/reports?from=${date}&to=${date}`);
  const table = page.getByRole('table', { name: /^Till checks/ });
  await expect(table).toContainText('$520.00');
  await expect(table).toContainText('Short by $2.00');

  const context = await browser.newContext();
  const admin = await context.newPage();
  await signIn(admin, ADMIN_EMAIL);
  await admin.goto(`/days/${date}`);
  const theirs = admin.getByLabel('Recorded till check');
  // Void sits beside the figures, on the Result's row, not on a row of its
  // own under them with half the card empty.
  const voidBox = (await theirs.getByRole('button', { name: 'Void', exact: true }).boundingBox())!;
  const resultBox = (await theirs.getByText('Short by $2.00', { exact: true }).boundingBox())!;
  const figures = (await theirs.locator('.recorded-figures').boundingBox())!;
  expect(voidBox.y + voidBox.height).toBeLessThanOrEqual(figures.y + figures.height + 1);
  expect(voidBox.x).toBeGreaterThan(resultBox.x + resultBox.width);
  await theirs.getByRole('button', { name: 'Void', exact: true }).click();
  const voiding = admin.getByRole('form', { name: 'Void the till check' });
  await voiding.getByLabel('Reason').fill('Counted before the last sale');
  await voiding.getByRole('button', { name: 'Void till check' }).click();
  await expect(admin.getByText('The till has not been checked for this day.')).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Check the till' })).toBeVisible();
  await context.close();
});
