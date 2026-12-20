import { expect, test, type Page } from '@playwright/test';
import { openAdminMenu } from './menu';
import { randomUUID } from 'node:crypto';
import { E2E_SHOP_PREFIX } from './global-setup';
import { farFutureDate } from './dates';
import { changeShop, chooseShop, signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';

/**
 * The owner managing the shops (Phase 2): adding shops and recording a day in
 * each, counting one shop's till in lines, and retiring a shop.
 *
 * Adding and retiring shops changes every sign-in, so this spec runs in the
 * serial project after the others (playwright.config.ts). Every shop it adds
 * is named with E2E_SHOP_PREFIX, and the global setup removes them before the
 * next run.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts
const RUN = randomUUID().slice(0, 6);
const named = (name: string) => `${E2E_SHOP_PREFIX}${name} ${RUN}`;
const nextDate = () => farFutureDate('shop-management');

async function signIn(page: Page, email: string, shop?: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, shop);
  await expect(page).toHaveURL('/');
}

const shopTag = (page: Page) => page.getByRole('region', { name: 'Current shop' });
const shopCard = (page: Page, name: string) =>
  page.locator('.shop-card').filter({ has: page.getByRole('heading', { name, exact: true }) });

async function addShop(page: Page, name: string): Promise<void> {
  await page.goto('/shops');
  const form = page.getByRole('form', { name: 'Add a shop' });
  await form.getByLabel('Shop name').fill(name);
  await form.getByRole('button', { name: 'Add shop' }).click();
  await expect(form.getByRole('status')).toHaveText(`Added ${name}.`);
  await expect(shopCard(page, name)).toBeVisible();
}

/** Records the day's counter figure in a shop that counts one figure. */
async function recordDay(page: Page, shop: string, date: string, amount: string): Promise<void> {
  await page.goto(`/days/${date}`);
  await expect(shopTag(page)).toContainText(shop);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByLabel('Counted total').fill(amount);
  await page.getByRole('button', { name: `Record revenue at ${shop}` }).click();
  await expect(page.getByText(`Saved to ${shop}.`)).toHaveRole('status');
}

test.describe.configure({ mode: 'serial' });

test('only the owner may manage the shops', async ({ browser }) => {
  for (const email of [ADMIN_EMAIL, MEMBER_EMAIL]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, email);
    await expect(page.getByRole('link', { name: 'Shops' })).toHaveCount(0);
    const response = await page.goto('/shops');
    expect(response?.status(), email).toBe(403);
    await context.close();
  }
});

test('the owner adds three shops, and a day is recorded in each', async ({ page }) => {
  const shops = [named('Harbourside'), named('Old Mill'), named('Station Yard')];
  await signIn(page, OWNER_EMAIL);
  await openAdminMenu(page);
  await page.getByRole('link', { name: 'Shops' }).click();
  await expect(page).toHaveURL('/shops');
  await expect(page.getByRole('heading', { name: 'Shops', level: 1 })).toBeVisible();

  for (const shop of shops) await addShop(page, shop);

  // Each wears a colour of its own.
  const tones = await Promise.all(
    shops.map((shop) => shopCard(page, shop).getAttribute('data-tone')),
  );
  expect(new Set(tones).size).toBe(3);

  const date = nextDate();
  for (const [index, shop] of shops.entries()) {
    await changeShop(page, shop, PASSWORD);
    // The shop tag wears the colour the Shops page showed.
    await expect(shopTag(page)).toHaveAttribute('data-tone', tones[index]!);
    await recordDay(page, shop, date, `${index + 1}00.00`);
  }

  // Each day is its own shop's: the last shop shows its own figure only.
  await page.goto(`/days/${date}`);
  await expect(page.getByLabel('Recorded counter revenue')).toContainText('$300.00');
  await page.goto('/shops');
  for (const shop of shops) {
    await expect(shopCard(page, shop)).toContainText('1 day recorded');
  }
});

test('the owner counts a shop’s till in two lines, and a day is recorded in them', async ({
  page,
}) => {
  const shop = named('Two Tills');
  await signIn(page, OWNER_EMAIL);
  await addShop(page, shop);

  const card = shopCard(page, shop);
  for (const line of ['Counter', 'Window']) {
    const form = card.getByRole('form', { name: `Add a line to ${shop}` });
    await form.getByLabel('New line').fill(line);
    await form.getByRole('button', { name: 'Add line' }).click();
    await expect(card.getByLabel(`Name of the line ${line}`)).toBeVisible();
  }
  // The window is counted first.
  await card.getByRole('button', { name: 'Move Window earlier' }).click();
  await expect(card.locator('.shop-line input[name="name"]').first()).toHaveValue('Window');

  await changeShop(page, shop, PASSWORD);
  const date = nextDate();
  await page.goto(`/days/${date}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  const fields = form.locator('input[name^="line-"]');
  await expect(fields).toHaveCount(2);
  await expect(form.getByLabel('Window', { exact: true })).toBeVisible();
  await form.getByLabel('Window', { exact: true }).fill('120.50');
  await form.getByLabel('Counter', { exact: true }).fill('79.50');
  await page.getByRole('button', { name: `Record revenue at ${shop}` }).click();
  await expect(page.getByText(`Saved to ${shop}.`)).toHaveRole('status');
  const recorded = page.getByLabel('Recorded counter revenue');
  await expect(recorded).toContainText('$120.50');
  await expect(recorded).toContainText('$79.50');
  await expect(recorded).toContainText('$200.00');
});

test('the owner says a line’s takings have sales tax in them, and a day splits it out', async ({
  page,
}) => {
  const shop = named('Taxed Till');
  const tax = `Invented tax ${randomUUID().slice(0, 6)}`;
  await signIn(page, OWNER_EMAIL);

  await page.goto('/settings');
  const add = page.getByRole('form', { name: 'Add a sales tax' });
  await add.getByLabel('Tax name').fill(tax);
  await add.getByLabel('Percent').fill('10');
  await add.getByRole('button', { name: 'Add tax' }).click();
  await expect(add.getByRole('status')).toContainText(`${tax} added`);

  await addShop(page, shop);
  const card = shopCard(page, shop);
  for (const line of ['Shelf', 'Fresh']) {
    const form = card.getByRole('form', { name: `Add a line to ${shop}` });
    await form.getByLabel('New line').fill(line);
    await form.getByRole('button', { name: 'Add line' }).click();
    await expect(card.getByLabel(`Name of the line ${line}`)).toBeVisible();
  }
  const taxForm = card.getByRole('form', { name: 'What the takings of Shelf are' });
  await taxForm.getByLabel('Takings of Shelf').selectOption({ label: `Sales with ${tax} (10%)` });
  await taxForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByText(/take this tax out/)).toHaveRole('status');
  // Saved, and still chosen after a reload.
  await page.reload();
  await expect(
    shopCard(page, shop)
      .getByRole('form', { name: 'What the takings of Shelf are' })
      .locator('select option:checked'),
  ).toHaveText(`Sales with ${tax} (10%)`);
  // At desk width a line is one row: its name and its tax side by side.
  const lineName = (await shopCard(page, shop).getByLabel('Name of the line Shelf').boundingBox())!;
  const lineTax = (await shopCard(page, shop)
    .getByRole('form', { name: 'What the takings of Shelf are' })
    .locator('select')
    .boundingBox())!;
  expect(Math.abs(lineName.y - lineTax.y)).toBeLessThan(8);
  expect(lineTax.x).toBeGreaterThan(lineName.x + lineName.width);

  await changeShop(page, shop, PASSWORD);
  const date = nextDate();
  await page.goto(`/days/${date}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await expect(form).toContainText(`As taken, with ${tax} at 10% in it.`);
  await form.getByLabel('Shelf', { exact: true }).fill('110.00');
  await form.getByLabel('Fresh', { exact: true }).fill('50.00');
  await page.getByRole('button', { name: `Record revenue at ${shop}` }).click();
  await expect(page.getByText(`Saved to ${shop}.`)).toHaveRole('status');
  // $160.00 was taken; $10.00 of it is tax, so $150.00 is revenue.
  const recorded = page.getByLabel('Recorded counter revenue');
  await expect(recorded).toContainText('Counted total$160.00');
  await expect(recorded).toContainText('Sales tax in the takings$10.00');
  await expect(recorded).toContainText('Revenue after tax$150.00');
  await expect(page.getByRole('region', { name: 'Totals for the day' })).toContainText(
    'Revenue$150.00',
  );

  await page.goto(`/reports?from=${date}&to=${date}`);
  const collected = page.getByRole('table', { name: /Sales tax collected/ });
  await expect(collected).toContainText(tax);
  await expect(collected).toContainText('$10.00');
});

test('the owner holds a line’s takings for others, and a day keeps them out of revenue', async ({
  page,
}) => {
  const shop = named('Tips Till');
  await signIn(page, OWNER_EMAIL);
  await addShop(page, shop);
  const card = shopCard(page, shop);
  for (const line of ['Food', 'Tips']) {
    const form = card.getByRole('form', { name: `Add a line to ${shop}` });
    await form.getByLabel('New line').fill(line);
    await form.getByRole('button', { name: 'Add line' }).click();
    await expect(card.getByLabel(`Name of the line ${line}`)).toBeVisible();
  }
  const takings = card.getByRole('form', { name: 'What the takings of Tips are' });
  await takings
    .getByLabel('Takings of Tips')
    .selectOption({ label: 'Held for others, such as tips' });
  await takings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByText(/hold this line’s takings for others/)).toHaveRole('status');

  await changeShop(page, shop, PASSWORD);
  const date = nextDate();
  await page.goto(`/days/${date}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await expect(form).toContainText('Held for others, such as tips: in the till, not revenue.');
  await form.getByLabel('Food', { exact: true }).fill('100.00');
  await form.getByLabel('Tips', { exact: true }).fill('15.00');
  await page.getByRole('button', { name: `Record revenue at ${shop}` }).click();
  await expect(page.getByText(`Saved to ${shop}.`)).toHaveRole('status');
  // $115.00 was taken; $15.00 of it is tips for staff, so $100.00 is revenue.
  const recorded = page.getByLabel('Recorded counter revenue');
  await expect(recorded).toContainText('Counted total$115.00');
  await expect(recorded).toContainText('Held for others$15.00');
  await expect(recorded).toContainText('Revenue$100.00');
  const totals = page.getByRole('region', { name: 'Totals for the day' });
  await expect(totals).toContainText('Revenue$100.00');

  await page.goto(`/reports?from=${date}&to=${date}`);
  const heldTable = page.getByRole('table', { name: /Takings held for others/ });
  await expect(heldTable).toContainText('Tips');
  await expect(heldTable).toContainText('$15.00');
});

test('a retired shop keeps its days, takes no new ones, and leaves the sign-in', async ({
  page,
  browser,
}) => {
  const shop = named('Closing Soon');
  const date = nextDate();
  await signIn(page, OWNER_EMAIL);
  await addShop(page, shop);
  await changeShop(page, shop, PASSWORD);
  await recordDay(page, shop, date, '55.00');

  // Retired from inside it: this session is asked to choose another shop.
  await page.goto('/shops');
  await shopCard(page, shop)
    .getByRole('button', { name: `Retire ${shop}` })
    .click();
  // The button only asks. Backing away leaves the shop trading.
  const ask = page.getByRole('dialog', { name: `Retire ${shop}?` });
  await expect(ask.getByRole('button', { name: 'Keep it trading' })).toBeFocused();
  await ask.getByRole('button', { name: 'Keep it trading' }).click();
  await expect(ask).toBeHidden();
  await expect(shopCard(page, shop).getByText(/^Retired/)).toHaveCount(0);
  await shopCard(page, shop)
    .getByRole('button', { name: `Retire ${shop}` })
    .click();
  await ask.getByRole('button', { name: `Retire ${shop}`, exact: true }).click();
  // The page itself moves on to choosing a shop once the retirement is saved.
  // Navigating away at once could beat the retirement to the server.
  await expect(page.getByRole('heading', { name: 'Choose your shop' })).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL('/login/shop');
  await expect(page.getByRole('heading', { name: 'Choose your shop' })).toBeVisible();
  await expect(page.getByRole('radio', { name: shop })).toHaveCount(0);
  await signInShop(page);
  await expect(page).toHaveURL('/');

  await page.goto('/shops');
  await expect(shopCard(page, shop).getByText(/^Retired/)).toBeVisible();
  await expect(shopCard(page, shop)).toContainText('1 day recorded');

  // Gone from the shop step after the password.
  const member = await browser.newContext();
  const memberPage = await member.newPage();
  await memberPage.goto('/login');
  await memberPage.getByLabel('Email').fill(MEMBER_EMAIL);
  await memberPage.getByLabel('Password').fill(PASSWORD);
  await memberPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(memberPage).toHaveURL('/login/shop');
  await expect(memberPage.getByRole('radio').first()).toBeVisible();
  await expect(memberPage.getByRole('radio', { name: shop })).toHaveCount(0);
  await member.close();

  // An administrator can still open it, see its day, and is told nothing new
  // can be recorded there.
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await signIn(adminPage, ADMIN_EMAIL);
  await adminPage.goto('/shop');
  await chooseShop(adminPage, `${shop} Retired`);
  await adminPage.getByLabel('Your password').fill(PASSWORD);
  await adminPage.getByRole('button', { name: 'Change shop' }).click();
  await adminPage.waitForURL('/');
  await expect(shopTag(adminPage)).toContainText('Retired');
  await adminPage.goto(`/days/${date}`);
  await expect(adminPage.getByLabel('Recorded counter revenue')).toContainText('$55.00');
  await recordFails(adminPage, shop, nextDate());
  await admin.close();

  // Reactivated, it trades again.
  await shopCard(page, shop)
    .getByRole('button', { name: `Reactivate ${shop}` })
    .click();
  await expect(shopCard(page, shop).getByText('Trading', { exact: true })).toBeVisible();
});

async function recordFails(page: Page, shop: string, date: string): Promise<void> {
  await page.goto(`/days/${date}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByLabel('Counted total').fill('10.00');
  await page.getByRole('button', { name: `Record revenue at ${shop}` }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'retired' })).toContainText(
    'This shop has been retired, so nothing new can be recorded in it.',
  );
}
