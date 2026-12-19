import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';
import { farFutureDate } from './dates';
import { changeShop, chooseShop, signInShop } from './shop-choice';

/**
 * Working in more than one shop.
 *
 * The same people work every shop. The shop is chosen just after the password
 * when signing in, and changing it later means entering the password again on
 * a page of its own, so an entry is never one stray tap from the wrong shop. Every page says
 * which shop it is in, and every button that adds an entry says where it goes.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts
const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;

/** A day of this spec's own; see dates.ts. */
const nextDate = () => farFutureDate('shops');

async function fillSignIn(page: Page, email: string = MEMBER_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
}

async function signIn(
  page: Page,
  shop: string = FIRST_SHOP,
  email: string = MEMBER_EMAIL,
): Promise<void> {
  await fillSignIn(page, email);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, shop);
  await expect(page).toHaveURL('/');
}

const shopTag = (page: Page) => page.getByRole('region', { name: 'Current shop' });

const counterForm = (page: Page) => page.getByRole('form', { name: 'Record counter revenue' });
const counted = (page: Page) => counterForm(page).getByLabel('Counted total');
const line = (page: Page, name: string) => counterForm(page).getByLabel(name, { exact: true });

/** The second shop counts Window and Floor, as South does. */
async function recordLines(page: Page, windowLine: string, floorLine: string): Promise<void> {
  await line(page, 'Window').fill(windowLine);
  await line(page, 'Floor').fill(floorLine);
  await page.getByRole('button', { name: `Record revenue at ${SECOND_SHOP}` }).click();
}

test('signing in names no shop until the password is right, then asks which', async ({ page }) => {
  await fillSignIn(page);
  // Nobody who has not signed in learns the shops' names.
  await expect(page.getByRole('group', { name: 'Which shop are you at?' })).toHaveCount(0);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByText(SECOND_SHOP)).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/login/shop');
  await expect(page.getByRole('heading', { name: 'Choose your shop' })).toBeVisible();
  const choices = page.getByRole('group', { name: 'Which shop are you at?' });
  for (const shop of [FIRST_SHOP, SECOND_SHOP]) {
    await expect(choices.getByRole('radio', { name: shop, exact: true })).toBeVisible();
  }
  // The test database may hold more shops than the two, from other suites.
  await expect(choices.getByRole('radio', { checked: true })).toHaveCount(0);

  // Not sent without a choice: the browser asks for one and stays put.
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL('/login/shop');

  await signInShop(page, SECOND_SHOP);
  await expect(page).toHaveURL('/');
  await expect(shopTag(page)).toContainText(SECOND_SHOP);
});

test('the shop step keeps the page someone was headed for', async ({ page }) => {
  await page.goto('/expenses');
  await expect(page).toHaveURL('/login?next=%2Fexpenses');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/login/shop?next=%2Fexpenses');
  await signInShop(page, FIRST_SHOP);
  await expect(page).toHaveURL('/expenses');
  // Chosen: going back to the step goes straight on.
  await page.goto('/login/shop');
  await expect(page).toHaveURL('/');
});

test('there is no shop switch on the page, only a link to change shop', async ({ page }) => {
  await signIn(page);
  await expect(shopTag(page)).toContainText(FIRST_SHOP);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByRole('button', { name: SECOND_SHOP, exact: true })).toHaveCount(0);

  await shopTag(page).getByRole('link', { name: 'Change shop' }).click();
  await expect(page).toHaveURL('/shop');
  // The shop in use is not offered, so the choice is always a change.
  await expect(page.getByRole('radio', { name: FIRST_SHOP, exact: true })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: SECOND_SHOP, exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
});

test('on a phone the shop is in the header beside the name, and its colour stays in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, SECOND_SHOP);

  // The header is one row: the name, the shop and the Menu button. The shop is
  // in view with the menu closed, one tap from changing it (side menu, 2026-12-19).
  const name = await page.getByRole('link', { name: 'Statcat' }).boundingBox();
  const menu = page.getByRole('button', { name: 'Menu' });
  const button = await menu.boundingBox();
  expect(button!.y).toBeLessThan(name!.y + name!.height);
  await expect(shopTag(page)).toBeVisible();
  await expect(shopTag(page)).toContainText(SECOND_SHOP);
  const tag = (await shopTag(page).boundingBox())!;
  expect(tag.y).toBeLessThan(name!.y + name!.height);
  expect(tag.x).toBeGreaterThan(name!.x);
  expect(tag.x + tag.width).toBeLessThanOrEqual(button!.x);

  // A thin line in the shop's colour says which shop meanwhile, and stays at
  // the top while the page scrolls.
  const stripe = page.locator('.shop-stripe');
  await expect.poll(async () => (await stripe.boundingBox())?.height).toBeLessThanOrEqual(4);
  await page.mouse.wheel(0, 1500);
  await expect.poll(async () => (await stripe.boundingBox())?.y).toBe(0);

  await page.mouse.wheel(0, -1500);
  await shopTag(page)
    .getByRole('link', { name: /Change shop/ })
    .click();
  await expect(page).toHaveURL('/shop');
});

test('a session that has no shop is asked for one before anything is shown', async ({
  page,
  context,
}) => {
  await signIn(page);

  // As every session signed in before shops were chosen at sign-in is. Only
  // this browser's session, found by its cookie: other tests share the account.
  const cookie = (await context.cookies()).find((each) => each.name.includes('statcat'));
  const pool = new Pool({ connectionString: OWNER_URL, max: 1 });
  try {
    const hash = createHash('sha256').update(cookie!.value).digest('base64url');
    const { rowCount } = await pool.query(
      'UPDATE sessions SET shop_id = NULL WHERE token_hash = $1',
      [hash],
    );
    expect(rowCount).toBe(1);
  } finally {
    await pool.end();
  }

  // Asked on the shop step, as at sign-in: the session is in no shop yet, so
  // choosing one moves nothing, and no password is asked again.
  for (const path of ['/', '/expenses', `/days/${nextDate()}`, '/shop']) {
    await page.goto(path);
    await expect(page).toHaveURL('/login/shop');
  }
  await expect(page.getByRole('heading', { name: 'Choose your shop' })).toBeVisible();
  // Nothing to export from a shop nobody picked, either.
  // (In the browser rather than page.request, which does not send the
  // Secure cookie to the plain-http test server.)
  await page.goto('/api/expenses/export');
  await expect(page).toHaveURL('/login/shop');

  await expect(page.getByLabel('Your password')).toHaveCount(0);
  await signInShop(page, SECOND_SHOP);
  await expect(page).toHaveURL('/');
  await expect(shopTag(page)).toContainText(SECOND_SHOP);
});

test('changing shop needs the password', async ({ page }) => {
  await signIn(page);
  await page.goto('/shop');
  await chooseShop(page, SECOND_SHOP);
  await page.getByLabel('Your password').fill('not-the-password-at-all');
  await page.getByRole('button', { name: 'Change shop' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'password' })).toHaveText(
    'Your password is incorrect.',
  );

  // Still in the first shop.
  await page.goto('/');
  await expect(shopTag(page)).toContainText(FIRST_SHOP);

  await changeShop(page, SECOND_SHOP, PASSWORD);
  await expect(shopTag(page)).toContainText(SECOND_SHOP);
});

test('an entry belongs to the shop it was made in, and says so', async ({ page }) => {
  const date = nextDate();
  await signIn(page, SECOND_SHOP);
  await page.goto(`/days/${date}`);

  await recordLines(page, '4000.00', '321.09');
  await expect(page.getByText(`Saved to ${SECOND_SHOP}.`)).toHaveRole('status');
  // Recorded, so shown rather than offered for editing.
  const recorded = page.getByLabel('Recorded counter revenue');
  await expect(recorded).toContainText('$4,000.00');
  await expect(recorded).toContainText('$321.09');

  await changeShop(page, FIRST_SHOP, PASSWORD);
  await page.goto(`/days/${date}`);
  await expect(shopTag(page)).toContainText(FIRST_SHOP);
  await expect(page.getByRole('button', { name: `Record revenue at ${FIRST_SHOP}` })).toBeVisible();
  await expect(counted(page)).toHaveValue('');
});

test('a page left open on one shop cannot save into another', async ({ page, context }) => {
  const date = nextDate();
  await signIn(page);
  await page.goto(`/days/${date}`);

  // The same session, changed in another tab.
  const other = await context.newPage();
  await changeShop(other, SECOND_SHOP, PASSWORD);

  await counted(page).fill('55.00');
  await page.getByRole('button', { name: `Record revenue at ${FIRST_SHOP}` }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'opened for' })).toContainText(
    `This page was opened for ${FIRST_SHOP}, but you have since changed to ${SECOND_SHOP}. Nothing was saved.`,
  );

  // Nothing was written to either shop. The reload shows the shop changed
  // to, which counts in lines.
  await page.reload();
  await expect(shopTag(page)).toContainText(SECOND_SHOP);
  await expect(line(page, 'Window')).toHaveValue('');
  await changeShop(page, FIRST_SHOP, PASSWORD);
  await page.goto(`/days/${date}`);
  await expect(counted(page)).toHaveValue('');
});

test("a buyer added at one shop is not on the other shop's list", async ({ page }) => {
  const name = `Shop buyer ${Date.now()}`;
  await signIn(page, SECOND_SHOP);
  await page.goto('/deferred');

  await openFinancialForm(page, 'Record a credit sale');

  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByRole('form', { name: 'Add a buyer' }).getByLabel('Name').fill(name);
  await page.getByRole('button', { name: `Add buyer at ${SECOND_SHOP}` }).click();
  await expect(dialog.getByRole('status')).toContainText(`Buyer added at ${SECOND_SHOP}.`);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await openFinancialForm(page, 'Record a credit sale');
  const buyer = page.getByRole('form', { name: 'Record a credit sale' }).getByLabel('Buyer');
  await expect(buyer).toContainText(name);

  await page
    .getByRole('dialog', { name: 'Record a credit sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await changeShop(page, FIRST_SHOP, PASSWORD);
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await expect(buyer).not.toContainText(name);
});

test('a shop that counts in lines records each, and the day is their sum', async ({ page }) => {
  const date = nextDate();
  await signIn(page, SECOND_SHOP);
  await page.goto(`/days/${date}`);

  // The total is shown as the lines are typed, not entered.
  await line(page, 'Window').fill('1,200.50');
  await line(page, 'Floor').fill('99.50');
  await expect(counterForm(page).getByLabel('Counted total')).toHaveText('$1,300.00');
  await page.getByRole('button', { name: `Record revenue at ${SECOND_SHOP}` }).click();
  await expect(page.getByText(`Saved to ${SECOND_SHOP}.`)).toBeVisible();

  const totals = page.getByLabel('Totals for the day');
  await expect(totals).toContainText('Window');
  await expect(totals).toContainText('$1,200.50');
  await expect(totals).toContainText('$99.50');
  await expect(totals).toContainText('$1,300.00');
});

test('a shop that counts in lines reports each line, in place of Counter', async ({ page }) => {
  const date = nextDate();
  await signIn(page, SECOND_SHOP);
  await page.goto(`/days/${date}`);
  await recordLines(page, '700.00', '45.50');
  await expect(page.getByText(`Saved to ${SECOND_SHOP}.`)).toBeVisible();

  const report = `/reports?from=${date}&to=${date}&group=day`;
  await page.goto(report);
  const table = page.getByRole('table').first();
  await expect(table.getByRole('columnheader', { name: 'Window' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Floor' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Counter' })).toHaveCount(0);
  await expect(table).toContainText('$700.00');
  await expect(table).toContainText('$45.50');
  await expect(table).toContainText('$745.50');

  // The first shop reports one Counter column, as before.
  await changeShop(page, FIRST_SHOP, PASSWORD);
  await page.goto(report);
  await expect(
    page.getByRole('table').first().getByRole('columnheader', { name: 'Counter' }),
  ).toBeVisible();
});

test('correcting a day counted in lines shows each line and the new total', async ({ page }) => {
  const date = nextDate();
  await signIn(page, SECOND_SHOP, ADMIN_EMAIL);
  await page.goto(`/days/${date}`);
  await recordLines(page, '700.00', '45.50');
  await expect(page.getByText(`Saved to ${SECOND_SHOP}.`)).toBeVisible();

  await page
    .getByLabel('Recorded counter revenue')
    .getByRole('link', { name: 'Correct or void' })
    .click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const form = page.getByRole('form', { name: 'Correct this entry' });
  await form.getByLabel('Floor').fill('54.50');
  await form.getByLabel('Reason for the correction').fill('Floor miscounted');
  await page.getByRole('button', { name: 'Review correction' }).click();

  const review = page.getByRole('region', { name: 'Review the correction' });
  await expect(review.getByRole('row', { name: /Floor/ })).toContainText(/\$45\.50\s*\$54\.50/);
  await expect(review.getByRole('row', { name: /Counted total/ })).toContainText(
    /\$745\.50\s*\$754\.50/,
  );
  await expect(review.getByRole('row', { name: /Window/ })).toHaveCount(0);
  await page.getByRole('button', { name: `Confirm correction at ${SECOND_SHOP}` }).click();

  await expect(page).toHaveURL(`/days/${date}?done=corrected&entry=counter`);
  await expect(
    page.getByRole('status').filter({ hasText: `corrected at ${SECOND_SHOP}` }),
  ).toBeVisible();
  const totals = page.getByLabel('Totals for the day');
  await expect(totals).toContainText('$54.50');
  await expect(totals).toContainText('$754.50');
});
