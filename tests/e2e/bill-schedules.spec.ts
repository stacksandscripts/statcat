import { expect, test, type Page } from '@playwright/test';
import { formatDay } from '../../lib/reporting/days';
import { todayIn } from '../../lib/reporting/today';
import { openFinancialForm } from './financial-actions';
import { E2E_LANDLORD } from './payee';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';

/**
 * Repeating bills (migration 0033): an administrator sets one up, and each
 * period is listed on the Bills page when it comes due, for anyone who records
 * bills to add or skip. They come due on real days, so they are for a payee
 * of this spec's own, and global-setup.ts sweeps them before each run.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

// In order: the second test expects the first one's period to be added.
test.describe.configure({ mode: 'serial' });

const today = todayIn(process.env.APP_TIMEZONE ?? 'America/New_York');

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

async function setUp(page: Page, cycle: string, amount: string | null) {
  await page.goto('/bills?show=repeating');
  await openFinancialForm(page, 'Set up a repeating bill');
  const form = page.getByRole('form', { name: 'Set up a repeating bill' });
  await form.getByLabel('Category').selectOption({ label: 'Power' });
  await form.getByLabel('From').selectOption({ label: E2E_LANDLORD });
  await form.getByLabel('How often').selectOption({ label: cycle });
  await form.getByLabel('First bill on').fill(today);
  await form.getByLabel('Due after (days)').fill('5');
  if (amount === null) await form.getByLabel(/Amount varies/).check();
  else await form.getByLabel('Usual amount').fill(amount);
  await form.getByRole('button', { name: /^Set up repeating bill/ }).click();
  await expect(form.getByRole('status')).toContainText(`Repeating bill from ${E2E_LANDLORD}`);
  await page.reload();
}

const dueTable = (page: Page) => page.getByRole('table', { name: /^Periods of repeating bills/ });

test('a repeating bill comes due and is added as a bill', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await setUp(page, 'Yearly', '250.00');

  const schedule = page
    .getByRole('table', { name: /^Bills that come round again/ })
    .getByRole('row', { name: new RegExp(E2E_LANDLORD) });
  await expect(schedule).toContainText('Yearly');
  await expect(schedule).toContainText('$250.00');

  const due = dueTable(page).getByRole('row', { name: new RegExp(E2E_LANDLORD) });
  await expect(due).toContainText('$250.00');

  // On a phone it is a slip, not a list of labelled values: the figure sits
  // opposite the name, the dates share a line, and Add is thumb-sized.
  await page.setViewportSize({ width: 390, height: 844 });
  const slip = page.locator('.bills-due tbody tr', { hasText: E2E_LANDLORD });
  const box = async (nth: number) => (await slip.locator('td').nth(nth).boundingBox())!;
  const [who, date, dueOn, figure] = [await box(0), await box(2), await box(3), await box(4)];
  expect(Math.abs(who.y + who.height / 2 - (figure.y + figure.height / 2))).toBeLessThan(10);
  expect(figure.x).toBeGreaterThan(who.x + who.width - 1);
  expect(Math.abs(date.y - dueOn.y)).toBeLessThan(2);
  const add = (await slip.getByRole('button', { name: 'Add' }).boundingBox())!;
  expect(add.height).toBeGreaterThanOrEqual(44);
  expect((await slip.boundingBox())!.height).toBeLessThan(190);
  await expect(slip.locator('td').nth(3)).toContainText('Due ');
  await page.setViewportSize({ width: 1280, height: 720 });
  const name = `Record bill: ${E2E_LANDLORD}, ${formatDay(today)}`;
  await openFinancialForm(page, name);
  const form = page.getByRole('form', { name });
  await expect(form.getByLabel('Amount')).toHaveValue('250.00');
  await form.getByLabel('Bill number').fill(`E2E-RENT-${today}`);
  await form.getByRole('button', { name: /^Record bill/ }).click();

  // Added, it is no longer listed as due, and is owed like any bill.
  await expect(dueTable(page)).toHaveCount(0);
  await page.goto('/bills');
  await expect(
    page
      .getByRole('table', { name: /^Bills still to pay/ })
      .getByRole('row', { name: new RegExp(`E2E-RENT-${today}`) }),
  ).toContainText('$250.00');
});

test('a member skips a period whose amount varies, and cannot set one up', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await setUp(page, 'Monthly', null);

  await page.context().clearCookies();
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/bills?show=repeating');
  await expect(page.getByRole('button', { name: 'Add repeating bill' })).toHaveCount(0);
  await expect(dueTable(page).getByRole('row', { name: new RegExp(E2E_LANDLORD) })).toContainText(
    'Varies',
  );

  const name = `Skip bill: ${E2E_LANDLORD}, ${formatDay(today)}`;
  await openFinancialForm(page, name);
  const form = page.getByRole('form', { name });
  await form.getByLabel('Reason').fill('Waived this month');
  await form.getByRole('button', { name: 'Skip this bill' }).click();
  await expect(dueTable(page)).toHaveCount(0);
});

test('an administrator takes back a skip, and the period is due again', async ({ page }) => {
  // The period the member skipped in the test before.
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/bills?show=repeating');
  await expect(dueTable(page)).toHaveCount(0);

  const name = `Undo skip of ${formatDay(today)}`;
  await openFinancialForm(page, name);
  const form = page.getByRole('form', { name });
  await expect(page.getByText('Waived this month')).toBeVisible();
  await form.getByLabel('Why it is taken back').fill('Skipped by mistake');
  await form.getByRole('button', { name: 'Undo skip' }).click();
  // Nothing is skipped now, so the button goes with the dialog.
  await expect(page.getByRole('button', { name: /^Skipped/ })).toHaveCount(0);
  await expect(dueTable(page).getByRole('row', { name: new RegExp(E2E_LANDLORD) })).toContainText(
    'Varies',
  );
});
