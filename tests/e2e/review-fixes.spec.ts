import { openFinancialForm, confirmFinancialEntry } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { FIRST_SHOP } from './global-setup';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';
import { chooseProduct, chooseSize } from './product';

/**
 * Smaller findings from the UX review, through the browser.
 *
 * UX-24: times were printed in UTC without saying so, hours out (and sometimes
 * on the next day) for an evening entry. They are now on the shop's clock.
 * UX-25: the day's history said "Recorded deferred_sales".
 * UX-20: a correction made from Credit ended on the corrections log, and the
 * admin had to find their way back.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts
// The server's own default when .env names none (lib/env.ts).
const TIME_ZONE = process.env.APP_TIMEZONE ?? 'America/New_York';

async function signIn(page: Page, email = ADMIN_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

/** The shop's clock reading of an instant, as the page should print it. */
function onShopClock(iso: string): string {
  const at = new Date(iso);
  const read = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, ...options }).format(at);
  const weekday = read({ weekday: 'short' });
  const day = read({ day: 'numeric' });
  const month = read({ month: 'short' }).replace('Sept', 'Sep');
  const year = read({ year: 'numeric' });
  const time = read({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${weekday} ${day} ${month} ${year}, ${time}`;
}

async function addBuyer(page: Page, name: string): Promise<void> {
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: /^Add buyer/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

test("a credit sale is named in the day's history, at the shop's time", async ({ page }) => {
  const day = farFutureDate('credit');
  const buyer = `History ${day}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyer(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await form.getByLabel('Date out').fill(day);
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('10.00');
  await form.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toBeVisible();

  await page.goto(`/days/${day}`);
  const history = page.locator('.history');
  await expect(history).toContainText('Recorded a credit sale');
  await expect(history).not.toContainText('_');

  const time = history.locator('time').first();
  const iso = (await time.getAttribute('datetime'))!;
  await expect(time).toHaveText(onShopClock(iso));
});

test('a correction made from Credit comes back to Credit', async ({ page }) => {
  const day = farFutureDate('credit');
  const buyer = `Back ${day}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyer(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await form.getByLabel('Date out').fill(day);
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('2');
  await form.getByLabel('Unit price').fill('10.00');
  await form.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toBeVisible();

  await page.goto('/deferred');
  const row = page
    .getByRole('table', { name: /money still owed/i })
    .getByRole('row', { name: new RegExp(buyer) });
  await row.getByRole('button', { name: 'Manage debt', exact: true }).click();
  await row.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const correct = page.getByRole('form', { name: 'Correct this entry' });
  await correct.getByLabel('Quantity').fill('3');
  await correct.getByLabel('Reason for the correction').fill('Three went out');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();

  await expect(page).toHaveURL('/deferred?done=corrected&entry=credit-sale');
  await expect(page.getByRole('status').filter({ hasText: 'Credit sale corrected' })).toContainText(
    `at ${FIRST_SHOP}`,
  );
});

test('only an administrator or the owner is offered a write-off', async ({ page, browser }) => {
  // Members used to hold it. A write-off gives up money the shop is owed.
  const day = farFutureDate('credit');
  const buyer = `Owes ${day}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyer(page, buyer);
  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await form.getByLabel('Date out').fill(day);
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('10.00');
  await form.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toBeVisible();

  const debt = (on: Page) =>
    on
      .getByRole('table', { name: /money still owed/i })
      .getByRole('row', { name: new RegExp(buyer) });

  await page.goto('/deferred');
  await debt(page).getByRole('button', { name: 'Manage debt', exact: true }).click();
  await expect(
    page
      .getByRole('dialog', { name: `Manage debt for ${buyer}` })
      .getByText('Write off a real sale when you no longer expect payment.'),
  ).toBeVisible();

  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  await signIn(memberPage, MEMBER_EMAIL);
  await memberPage.goto('/deferred');
  await expect(debt(memberPage)).toBeVisible();
  // Recording a payment stays; managing the debt is not offered.
  await expect(
    debt(memberPage).getByRole('button', { name: 'Manage debt', exact: true }),
  ).toHaveCount(0);
  await memberContext.close();
});

test('at tablet width an open debt fits its panel, payment form included', async ({ page }) => {
  // UX-13: between 640px and 960px the nine-column table broke buyer names
  // inside words and ran the payment form past the panel.
  const day = farFutureDate('credit');
  const buyer = `Tablet Buyer ${day}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyer(page, buyer);
  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await form.getByLabel('Date out').fill(day);
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('10.00');
  await form.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toBeVisible();

  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto('/deferred');
  const panel = page.locator('.table-wrap').filter({ hasText: 'Open debts' });
  // Oldest first, and a long list shows its first six at this width: the new
  // debt is the last of them, so ask for the rest.
  const all = panel.getByText(/^Show all \d+ debts$/);
  if (await all.isVisible()) await all.click();
  const button = panel
    .getByRole('row', { name: new RegExp(buyer) })
    .getByRole('button', { name: 'Record payment', exact: true });
  await button.scrollIntoViewIfNeeded();
  const outer = (await panel.boundingBox())!;
  const inner = (await button.boundingBox())!;
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);

  // The buyer's name is on one line, not broken inside its words.
  const name = panel.getByText(buyer, { exact: true }).first();
  const lineHeight = await name.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect((await name.boundingBox())!.height).toBeLessThan(lineHeight * 1.5);
});
