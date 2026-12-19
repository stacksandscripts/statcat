import { openFinancialForm } from './financial-actions';
import { openAdminMenu } from './menu';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { choosePayee } from './payee';
import { chooseProduct, chooseSize, E2E_PRODUCT } from './product';

/**
 * The daily workflow as a member experiences it.
 *
 * Each test claims its own far-future business date, because business rows
 * cannot be hard-deleted and a shared date would let one test see another's
 * entries.
 */

const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

/** A day of this spec's own; see dates.ts. */
const nextDate = () => farFutureDate('daily-workflow');

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

test('the Day workspace leads with the counter until counted and keeps entry forms on demand', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const date = nextDate();
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);

  const counter = page.getByRole('form', { name: 'Record counter revenue' });
  const amount = counter.getByLabel('Counted total');
  await expect(amount).toBeInViewport();
  await expect(page.getByRole('form', { name: 'Add a product sale' })).toBeHidden();
  await expect(page.getByRole('form', { name: 'Add an expense' })).toBeHidden();
  await amount.fill('120.00');
  await counter.getByRole('button', { name: /^Record revenue/ }).click();
  await expect(page.getByRole('status')).toContainText('Counter revenue of $120.00');

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/days/${date}`);
    const figures = page.getByLabel('Totals for the day').locator('.headline-totals');
    await expect(figures.locator('.stat-label')).toHaveText(['Revenue', 'Expenses', 'Net']);
    await expect(figures.locator('.stat-value')).toHaveText(['$120.00', '$0.00', '$120.00']);
    await expect(figures).toBeInViewport({ ratio: 1 });
    const shortcuts = page.getByRole('navigation', { name: 'Day shortcuts' });
    await expect(shortcuts).toBeInViewport({ ratio: 1 });
    // A zero is quiet, the shortcuts say they are an index, and the history
    // starts on the same edge as its own heading.
    await expect(figures.locator('.stat-value').nth(1)).toHaveClass(/is-zero/);
    await expect(figures.locator('.stat-value').nth(0)).not.toHaveClass(/is-zero/);
    await expect(shortcuts.getByText('Jump to', { exact: true })).toBeVisible();
    const left = async (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => el.getBoundingClientRect().left);
    expect(Math.abs((await left('.history time')) - (await left('#day-history')))).toBeLessThan(1);
    if (viewport.width > 1000) {
      // The same air under the heading as the other pages have.
      const gap = await page.evaluate(() => {
        const head = document.querySelector('.day-workspace .page-head')!;
        return (
          head.nextElementSibling!.getBoundingClientRect().top - head.getBoundingClientRect().bottom
        );
      });
      expect(gap).toBeGreaterThanOrEqual(32);
    }
    await shortcuts.getByRole('link', { name: /^Product sales/ }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Product sales', exact: true })).toBeFocused();
    const saleTrigger = page.getByRole('button', { name: 'Record sale', exact: true });
    await saleTrigger.click();
    const sale = page.getByRole('dialog', { name: 'Add a product sale' });
    await expect(sale).toBeVisible();
    await sale.getByLabel('Unit price').fill('35.00');
    await page.keyboard.press('Escape');
    await expect(saleTrigger).toBeFocused();
    await saleTrigger.click();
    await expect(sale.getByLabel('Unit price')).toHaveValue('35.00');
    await sale.getByRole('button', { name: 'Close', exact: true }).click();
    await shortcuts.getByRole('link', { name: /^Expenses/ }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Expenses', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Record expense', exact: true }).click();
    const expense = page.getByRole('dialog', { name: 'Add an expense' });
    await expect(expense).toBeVisible();
    await expect(expense.getByLabel('Category')).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expense.getByRole('button', { name: 'Close', exact: true }).click();
  }
});

test('a member records a full day and sees the totals add up', async ({ page }) => {
  const date = nextDate();
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);

  await page
    .getByRole('form', { name: 'Record counter revenue' })
    .getByLabel('Counted total')
    .fill('1234.56');
  await page
    .getByRole('form', { name: 'Record counter revenue' })
    .getByLabel('Notes')
    .fill('Busy Saturday');
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  await openFinancialForm(page, 'Add a product sale');
  await chooseProduct(page.getByRole('form', { name: 'Add a product sale' }));
  await chooseSize(page.getByRole('form', { name: 'Add a product sale' }), 'QP');
  await page.getByRole('form', { name: 'Add a product sale' }).getByLabel('Quantity').fill('3');
  await page
    .getByRole('form', { name: 'Add a product sale' })
    .getByLabel('Unit price')
    .fill('35.00');
  await page.getByRole('button', { name: /^Record sale at / }).click();
  await expect(page.getByRole('cell', { name: E2E_PRODUCT.variety })).toBeVisible();

  await expect(
    page.getByRole('form', { name: 'Add a product sale' }).getByRole('status'),
  ).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add a product sale' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await openFinancialForm(page, 'Add an expense');
  await page.getByRole('form', { name: 'Add an expense' }).getByLabel('Amount').fill('25.00');
  await page
    .getByRole('form', { name: 'Add an expense' })
    .getByLabel('Category')
    .selectOption({ label: 'Premises' });
  await choosePayee(page.getByRole('form', { name: 'Add an expense' }));
  await page.getByRole('button', { name: /^Record expense at / }).click();
  await expect(page.getByRole('cell', { name: 'Premises' })).toBeVisible();

  const totals = page.getByLabel('Totals for the day');
  // Counter 1234.56 + bulk 3 x 35.00 = 105.00, so 1339.56; net 1314.56.
  await expect(totals).toContainText('$1,234.56');
  await expect(totals).toContainText('$105.00');
  await expect(totals).toContainText('$1,339.56');
  await expect(totals).toContainText('$1,314.56');
});

test('the product sale line total is computed, not typed', async ({ page }) => {
  const date = nextDate();
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);

  await openFinancialForm(page, 'Add a product sale');
  await chooseProduct(page.getByRole('form', { name: 'Add a product sale' }));
  // The sizes offered are the product's type's, and a weight type can also be
  // sold by the weight on the scale.
  await expect(
    page
      .getByRole('form', { name: 'Add a product sale' })
      .getByLabel('Sold as', { exact: true })
      .locator('option'),
  ).toHaveText([
    'Choose how it is sold',
    'QP (112 g)',
    'HP (224 g)',
    'LB (448 g)',
    'By weight (enter the weight)',
  ]);
  await chooseSize(page.getByRole('form', { name: 'Add a product sale' }), 'HP');
  await page.getByRole('form', { name: 'Add a product sale' }).getByLabel('Quantity').fill('4');
  await page
    .getByRole('form', { name: 'Add a product sale' })
    .getByLabel('Unit price')
    .fill('60.00');
  await page.getByRole('button', { name: /^Record sale at / }).click();

  const row = page.getByRole('row', { name: new RegExp(E2E_PRODUCT.variety) });
  await expect(row).toContainText('$240.00');
  // The size's grams are copied onto the sale.
  await expect(row).toContainText('224 g');
});

const counterForm = (page: Page) => page.getByRole('form', { name: 'Record counter revenue' });

/** A member records the day's counter figure, as at closing. */
async function recordCounter(page: Page, date: string, amount: string): Promise<void> {
  await page.goto(`/days/${date}`);
  await counterForm(page).getByLabel('Counted total').fill(amount);
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByText('Saved to')).toBeVisible();
}

/** An administrator opens the counter figure's own page, from the day. */
async function openCorrection(page: Page, date: string, choice: string): Promise<void> {
  await page.goto(`/days/${date}`);
  await page
    .getByLabel('Recorded counter revenue')
    .getByRole('link', { name: 'Correct or void' })
    .click();
  await expect(page).toHaveURL(/\/corrections\/counter\/\d+$/);
  await page.getByRole('link', { name: choice }).click();
}

const review = (page: Page) => page.getByRole('region', { name: 'Review the correction' });

test('a recorded day is shown, not editable, and a member cannot correct it', async ({
  page,
  browser,
}) => {
  const date = nextDate();
  await signIn(page, MEMBER_EMAIL);
  await recordCounter(page, date, '100.00');

  // The figure is shown, with nothing to type over and no way to change it.
  await page.reload();
  await expect(page.getByLabel('Recorded counter revenue')).toContainText('$100.00');
  await expect(counterForm(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Correct or void' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Void|correction/ })).toHaveCount(0);

  // Nor can a member reach the correction page directly.
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await signIn(adminPage, ADMIN_EMAIL);
  await adminPage.goto(`/days/${date}`);
  const href = await adminPage
    .getByLabel('Recorded counter revenue')
    .getByRole('link', { name: 'Correct or void' })
    .getAttribute('href');
  await adminContext.close();

  const response = await page.goto(href!);
  expect(response?.status()).toBe(403);
});

test('an administrator corrects a figure after reviewing the change', async ({ page }) => {
  const date = nextDate();
  await signIn(page, ADMIN_EMAIL);
  await recordCounter(page, date, '100.00');
  await openCorrection(page, date, 'Correct the figures');

  const form = page.getByRole('form', { name: 'Correct this entry' });
  await form.getByLabel('Counter revenue').fill('150.00');

  // A reason is required before the change is even shown.
  await page.getByRole('button', { name: 'Review correction' }).click();
  await expect(form.getByRole('alert')).toContainText('Give a short reason');
  await expect(review(page)).toHaveCount(0);

  await form.getByLabel('Reason for the correction').fill('Till recounted');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await expect(review(page).getByRole('row', { name: /Counter revenue/ })).toContainText(
    /\$100\.00\s*\$150\.00/,
  );
  await expect(review(page)).toContainText('Till recounted');
  // The review replaces the edit step, so what is confirmed is what is read.
  await expect(form.getByLabel('Counter revenue')).toBeHidden();

  // Nothing is saved until it is confirmed.
  await page.goto(`/days/${date}`);
  await expect(page.getByLabel('Totals for the day')).toContainText('$100.00');

  await openCorrection(page, date, 'Correct the figures');
  await form.getByLabel('Counter revenue').fill('150.00');
  await form.getByLabel('Reason for the correction').fill('Till recounted');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();

  // Back on the day that was being fixed, which says so and links to the log.
  await expect(page).toHaveURL(`/days/${date}?done=corrected&entry=counter`);
  await expect(
    page.getByRole('status').filter({ hasText: 'Counter revenue corrected' }),
  ).toBeVisible();
  await page.getByRole('link', { name: /See the change and its reason/ }).click();

  // The log shows it, who made it and why.
  await expect(page).toHaveURL('/corrections');
  // This test's own entry: others running alongside write to the same log.
  const latest = page
    .locator('.correction-log > li')
    .filter({ hasText: 'Corrected · Counter revenue' })
    .filter({ has: page.locator(`time[datetime="${date}"]`) });
  await expect(latest).toHaveCount(1);
  await expect(latest).toContainText('$100.00 → $150.00');
  await expect(latest).toContainText('Till recounted');

  await page.goto(`/days/${date}`);
  await expect(page.getByLabel('Totals for the day')).toContainText('$150.00');
  await expect(page.getByRole('list').filter({ hasText: '$100.00 → $150.00' })).toBeVisible();
});

test('a correction that changes nothing is not offered', async ({ page }) => {
  const date = nextDate();
  await signIn(page, ADMIN_EMAIL);
  await recordCounter(page, date, '80.00');
  await openCorrection(page, date, 'Correct the figures');

  const form = page.getByRole('form', { name: 'Correct this entry' });
  await form.getByLabel('Counter revenue').fill('80');
  await form.getByLabel('Reason for the correction').fill('Checking');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await expect(form.getByRole('alert')).toContainText('Nothing has changed');
  await expect(review(page)).toHaveCount(0);
});

test('a correction made from a stale page is refused', async ({ page, context }) => {
  const date = nextDate();
  await signIn(page, ADMIN_EMAIL);
  await recordCounter(page, date, '100.00');
  await openCorrection(page, date, 'Correct the figures');
  const form = page.getByRole('form', { name: 'Correct this entry' });
  await form.getByLabel('Counter revenue').fill('999.00');
  await form.getByLabel('Reason for the correction').fill('First window');
  await page.getByRole('button', { name: 'Review correction' }).click();

  // A second window corrects the entry first.
  const other = await context.newPage();
  await openCorrection(other, date, 'Correct the figures');
  const otherForm = other.getByRole('form', { name: 'Correct this entry' });
  await otherForm.getByLabel('Counter revenue').fill('200.00');
  await otherForm.getByLabel('Reason for the correction').fill('Second window');
  await other.getByRole('button', { name: 'Review correction' }).click();
  await other.getByRole('button', { name: /^Confirm correction at / }).click();
  await expect(other).toHaveURL(`/days/${date}?done=corrected&entry=counter`);
  await other.close();

  await page.getByRole('button', { name: /^Confirm correction at / }).click();
  await expect(review(page).getByRole('alert')).toContainText('Someone else changed this entry');
  await page.goto(`/days/${date}`);
  await expect(page.getByLabel('Totals for the day')).toContainText('$200.00');
});

test('a voided entry leaves the totals but stays in the history and the log', async ({ page }) => {
  const date = nextDate();
  await signIn(page, ADMIN_EMAIL);
  await recordCounter(page, date, '75.00');
  await openCorrection(page, date, 'Void the entry');

  const form = page.getByRole('form', { name: 'Void this entry' });
  await form.getByLabel('Reason for voiding').fill('Entered on the wrong day');
  await page.getByRole('button', { name: 'Review void' }).click();
  const check = page.getByRole('region', { name: 'Review the void' });
  // The day reads as a person writes it, not as the database stores it.
  await expect(check).toContainText(
    /Removes \$75\.00 of counter revenue from [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{4}\./,
  );
  await page.getByRole('button', { name: /^Confirm void at / }).click();

  await expect(page).toHaveURL(`/days/${date}?done=voided&entry=counter`);
  await expect(
    page.getByRole('status').filter({ hasText: 'Counter revenue voided' }),
  ).toBeVisible();
  await page.goto('/corrections');
  // This test's own entry: others running alongside write to the same log.
  const latest = page
    .locator('.correction-log > li')
    .filter({ hasText: 'Voided · Counter revenue' })
    .filter({ has: page.locator(`time[datetime="${date}"]`) });
  await expect(latest).toHaveCount(1);
  await expect(latest).toContainText('Entered on the wrong day');

  // The figure is gone from the totals, the void is on the record, and the
  // day can be recorded again.
  await page.goto(`/days/${date}`);
  await expect(page.getByLabel('Totals for the day')).toContainText('$0.00');
  await expect(page.getByRole('list')).toContainText('voided');
  await expect(counterForm(page)).toBeVisible();
});

test('a closed period is read-only for everyone until an administrator reopens it', async ({
  page,
  browser,
}) => {
  const date = nextDate();

  // An administrator closes the day.
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await signIn(adminPage, ADMIN_EMAIL);
  await adminPage.goto('/periods');
  await adminPage.getByLabel('From').fill(date);
  await adminPage.getByLabel('To').fill(date);
  await adminPage.getByRole('button', { name: 'Close period' }).click();
  await expect(adminPage.getByRole('status')).toBeVisible();

  // The member finds the day read-only.
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);
  await expect(page.getByText('Period closed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record revenue' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Record sale', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Record expense', exact: true })).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Day shortcuts' })).toBeVisible();

  // So does the administrator, who is told where to reopen it.
  await adminPage.goto(`/days/${date}`);
  await expect(adminPage.getByText('Reopen it under Periods')).toBeVisible();
  await expect(adminPage.getByRole('button', { name: 'Record revenue' })).toBeDisabled();

  // Reopened, the day takes entries again.
  await adminPage.goto('/periods');
  await adminPage
    .getByRole('row', { name: new RegExp(date) })
    .getByRole('button', { name: 'Reopen' })
    .click();
  await expect(adminPage.getByRole('row', { name: new RegExp(date) })).toHaveCount(0);
  await adminPage.goto(`/days/${date}`);
  await adminPage.getByLabel('Counted total').fill('42.00');
  await adminPage.getByRole('button', { name: 'Record revenue' }).click();
  await expect(adminPage.getByRole('status')).toBeVisible();
  await expect(adminPage.getByLabel('Totals for the day')).toContainText('$42.00');

  await adminContext.close();
});

test('a member is refused the periods page with a real 403', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  const response = await page.goto('/periods');

  // Refused outright, rather than rendered without its controls, and with an
  // honest status rather than an unhandled error.
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
});

test('a member is not shown a link to the periods page', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await expect(page.getByRole('link', { name: 'Periods' })).toHaveCount(0);
});

test('an administrator is shown the periods link', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await openAdminMenu(page);
  await expect(page.getByRole('link', { name: 'Periods' })).toBeVisible();
});

test('days with nothing recorded still appear in the list', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);

  // Asserted structurally rather than by looking for the words "nothing
  // recorded". That marker only appears when some recent day happens to be
  // empty, so the old assertion passed on an empty development database and
  // would have failed on a shop that trades every day — the code being right
  // either way.
  //
  // What must hold is that the list is built over a date spine: fourteen rows,
  // each exactly one day after the last, whether or not anything was recorded
  // on them. A day omitted for having no rows would show up here as a gap.
  const table = page.getByRole('table', { name: /last fourteen days/i });
  // Each row's day is read the way a person reads it ("Wed 2 Dec"), and carries
  // its calendar date on the <time> element, which is what is checked here.
  const dates = await table
    .locator('tbody tr td:first-child time')
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute('datetime') ?? ''));

  expect(dates).toHaveLength(14);

  const days = dates.map((date) => Date.parse(`${date}T00:00:00Z`));
  for (const [index, day] of days.entries()) {
    expect(Number.isNaN(day)).toBe(false);
    // Newest first, so each row is exactly one day before the one above it.
    if (index > 0) expect(days[index - 1]! - day).toBe(86_400_000);
  }
});
