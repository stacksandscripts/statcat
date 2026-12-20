import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import process from 'node:process';
import {
  emptyInstall,
  FIRST_RUN_DATABASE,
  migrateScratchInstall,
  withDatabase,
} from '../fixtures/empty-install.ts';
import { issueSetupCode } from '../../lib/setup/setup-code.ts';
import { hashPassword } from '../../lib/auth/password.ts';

/**
 * From an empty install to a first recorded day.
 *
 * Runs against a server of its own over an empty database (the "first-run"
 * project in playwright.config.ts): migrated, no accounts, no shops, as a
 * customer's install starts. The setup code is issued the way
 * `npm run setup -- code` does, on the schema owner's connection, and typed
 * into the page. Every value is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const PASSWORD = 'invented-first-run-password-7';

let owner: Pool;
let code: string;

test.beforeAll(async () => {
  await migrateScratchInstall(OWNER_URL, FIRST_RUN_DATABASE);
  owner = new Pool({ connectionString: withDatabase(OWNER_URL, FIRST_RUN_DATABASE), max: 1 });
});

test.beforeEach(async () => {
  await emptyInstall(owner);
  code = await issueSetupCode(owner);
});

test.afterAll(async () => {
  await owner?.end();
});

async function continueTo(page: Page, heading: string): Promise<void> {
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { level: 2 })).toContainText(heading);
}

test('an empty install is set up at /welcome and records its first day', async ({ page }) => {
  // Every page of an install with no accounts sends to setup, sign-in included.
  await page.goto('/');
  await expect(page).toHaveURL('/welcome');
  await page.goto('/login');
  await expect(page).toHaveURL('/welcome');

  // No business exists yet, so the page is headed by Statcat's own logo, and
  // the tab carries Statcat's cat.
  const logo = page.getByRole('img', { name: 'Statcat' });
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  // Big enough to read the name under the cat: it is the page's only mark.
  expect((await logo.boundingBox())!.width).toBeGreaterThanOrEqual(200);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /statcat-mark-32/);

  // A wrong code is refused, and the rest of setup stays shut.
  await page.getByLabel('Setup code').fill('AAAA-AAAA-AAAA');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(
    page.getByRole('form', { name: 'Set up the business' }).locator('#welcome-code-error'),
  ).toContainText('That is not the setup code');
  await expect(page.getByRole('heading', { level: 2 })).toContainText('Setup code');

  // Typed loosely, as off a screen.
  await page.getByLabel('Setup code').fill(code.toLowerCase().replaceAll('-', ' '));
  await continueTo(page, 'The business');

  await page.getByLabel('Business name').fill('Hollow Pine Provisions');
  await page.getByLabel('Currency').selectOption('CAD');
  await page.getByLabel('Timezone').selectOption('America/Toronto');
  await continueTo(page, 'Your account');

  await page.getByLabel('Your name').fill('Ari Example');
  await page.getByLabel('Email address').fill('ari@example.test');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Password again').fill(PASSWORD);
  await continueTo(page, 'Shops');

  await page.getByLabel('Shop name').fill('Harbour Street');
  await continueTo(page, 'What you track');

  // Every feature starts on; this business lends no cash.
  for (const name of ['Delivery checks', 'Products & stock', 'Credit', 'Loans']) {
    await expect(page.getByRole('checkbox', { name, exact: true })).toBeChecked();
  }
  await page.getByRole('checkbox', { name: 'Loans', exact: true }).uncheck();
  await continueTo(page, 'Spending');

  // A starter set fills the box, which stays the owner's to edit.
  const categories = page.getByLabel(/Expense categories/);
  await page.getByRole('button', { name: 'General retail' }).click();
  await expect(categories).toHaveValue(/^Rent\nUtilities\nWages\n/);
  await page.getByRole('button', { name: 'Start empty' }).click();
  await expect(categories).toHaveValue('');
  await categories.fill('Rent\nSupplies');
  await page.getByRole('button', { name: 'Open the books' }).click();

  // Signed straight in, as the owner, in the business just named.
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('link', { name: /Hollow Pine Provisions/ }).first()).toBeVisible();

  // Loans was left off: no link, and its page is not there.
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link', { name: 'Credit' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Loans' })).toHaveCount(0);
  expect((await page.goto('/loans'))?.status()).toBe(404);

  // Setup is closed now.
  await page.goto('/welcome');
  await expect(page).toHaveURL('/');

  // The first day.
  await page.getByRole('link', { name: 'Record today' }).first().click();
  const counter = page.getByRole('form', { name: 'Record counter revenue' });
  await counter.getByLabel('Counted total').fill('120.00');
  await counter.getByRole('button', { name: /^Record revenue/ }).click();
  await expect(page.getByRole('status')).toContainText('Counter revenue of CA$120.00');
});

test('a business set up in the browser records staff pay, naming the person', async ({ page }) => {
  await page.goto('/welcome');
  await page.getByLabel('Setup code').fill(code);
  await continueTo(page, 'The business');
  await page.getByLabel('Business name').fill('Hollow Pine Provisions');
  await continueTo(page, 'Your account');
  await page.getByLabel('Your name').fill('Ari Example');
  await page.getByLabel('Email address').fill('ari@example.test');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Password again').fill(PASSWORD);
  await continueTo(page, 'Shops');
  await page.getByLabel('Shop name').fill('Harbour Street');
  await continueTo(page, 'What you track');
  await continueTo(page, 'Spending');

  // A starter set says which of its categories staff pay goes under, and the
  // owner may change it or leave it empty.
  const payCategory = page.getByLabel(/Staff pay is filed under/);
  await expect(payCategory).toHaveValue('');
  await page.getByRole('button', { name: 'General retail' }).click();
  await expect(payCategory).toHaveValue('Wages');
  // And which it files stock bought under, so profit counts it as cost of goods.
  await expect(page.getByLabel(/Stock you buy is filed under/)).toHaveValue('Stock purchases');
  await page.getByRole('button', { name: 'Open the books' }).click();
  await expect(page).toHaveURL('/');

  // The person paid comes from the Staff list.
  await page.goto('/reference?kind=staff');
  await page.getByRole('button', { name: 'Add staff member' }).click();
  const add = page.getByRole('form', { name: 'Add a staff member' });
  await add.getByLabel('Name').fill('Invented Helper');
  await add.getByRole('button', { name: 'Add staff member' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added.' })).toBeVisible();

  // Wages asks who was paid, and offers the person just added.
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Amount').fill('80.00');
  await form.getByLabel('Category').selectOption({ label: 'Wages' });
  await form.getByLabel('Paid to').selectOption({ label: 'Invented Helper' });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(page.getByRole('status').first()).toContainText('$80.00');
  const pay = page.getByRole('table', { name: /Salary paid to each person/ });
  await expect(pay.getByRole('row', { name: /Invented Helper/ })).toContainText('$80.00');

  // Wages now has an expense, so whether it pays staff is settled.
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Wages', exact: true }).click();
  const staffPay = page.getByRole('region', { name: 'Staff pay' });
  await expect(staffPay).toContainText('Pays staff');
  await expect(staffPay).toContainText('can no longer change');

  // A category nothing is filed under yet can be switched, by the owner.
  await page.goto('/reference?kind=category');
  await page.getByRole('link', { name: 'Marketing', exact: true }).click();
  await page.getByRole('button', { name: 'Use for staff pay' }).click();
  await expect(page.getByRole('status')).toContainText('now name the person paid');
  await expect(page.getByRole('button', { name: 'Stop paying staff from this' })).toBeVisible();
});

test('a refusal at the end returns to its step, keeping what was typed', async ({ page }) => {
  await page.goto('/welcome');
  await page.getByLabel('Setup code').fill(code);
  await continueTo(page, 'The business');
  await page.getByLabel('Business name').fill('Hollow Pine Provisions');
  await continueTo(page, 'Your account');
  await page.getByLabel('Your name').fill('Ari Example');
  await page.getByLabel('Email address').fill('ari@example.test');
  // The shop's own name, which the server refuses as a password.
  await page.getByLabel('Password', { exact: true }).fill('Harbour Street 2024');
  await page.getByLabel('Password again').fill('Harbour Street 2024');
  await continueTo(page, 'Shops');
  await page.getByLabel('Shop name').fill('Harbour Street');
  await continueTo(page, 'What you track');
  await continueTo(page, 'Spending');
  await page.getByRole('button', { name: 'Open the books' }).click();

  await expect(page.getByRole('heading', { level: 2 })).toContainText('Your account');
  await expect(page.getByText('name of the business or a shop')).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveValue('ari@example.test');

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Password again').fill(PASSWORD);
  await continueTo(page, 'Shops');
  await expect(page.getByLabel('Shop name')).toHaveValue('Harbour Street');
  await continueTo(page, 'What you track');
  await continueTo(page, 'Spending');
  await page.getByRole('button', { name: 'Open the books' }).click();
  await expect(page).toHaveURL('/');
});

test('five wrong codes lock setup, even for the right one', async ({ page }) => {
  await page.goto('/welcome');
  const field = page.getByLabel('Setup code');
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await field.fill('AAAA-AAAA-AAAA');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
  }
  await field.fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(
    page.getByRole('form', { name: 'Set up the business' }).locator('#welcome-code-error'),
  ).toContainText('Setup is locked for 15 minutes');
  await expect(page.getByRole('heading', { level: 2 })).toContainText('Setup code');
});

/**
 * An install whose accounts were made from the command line, before any
 * shop: signing in used to fail on every page ("No shop configured").
 */
test.describe('accounts but no shop yet', () => {
  test.beforeEach(async () => {
    const hash = await hashPassword(PASSWORD);
    await owner.query(
      `INSERT INTO app_users (email, role, status, password_hash, password_updated_at, display_name)
       VALUES ('owner@example.test', 'owner', 'active', $1, now(), 'Invented Owner'),
              ('member@example.test', 'member', 'active', $1, now(), 'Invented Member')`,
      [hash],
    );
  });

  async function signIn(page: Page, email: string): Promise<void> {
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }

  test('the owner is sent to add one', async ({ page }) => {
    await signIn(page, 'owner@example.test');
    await expect(page).toHaveURL('/shops');
    await expect(page.getByRole('heading', { name: 'Shops', level: 1 })).toBeVisible();
    const add = page.getByRole('form', { name: 'Add a shop' });
    await add.getByLabel('Shop name').fill('Harbour Street');
    await add.getByRole('button').click();
    await expect(page.getByRole('heading', { name: 'Harbour Street' })).toBeVisible();
    // With its one shop, the business opens as any other does.
    await page.goto('/');
    await expect(page).toHaveURL('/');
  });

  test('everyone else is told to ask the owner', async ({ page }) => {
    await signIn(page, 'member@example.test');
    await expect(page).toHaveURL('/shop');
    await expect(page.getByRole('heading', { name: 'No shop yet' })).toBeVisible();
  });
});

/**
 * Setup is measured like every other page. "Back" stood two pixels above the
 * button beside it; the fourth starter set wrapped onto a row of its own,
 * indented; filling the box from a set left it scrolled to its last rows; and
 * the note under "What you track" touched the choice above it.
 */
/** Each step rises into place as it opens; measure once it has landed. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.allSettled(document.getAnimations().map((animation) => animation.finished)),
  );
}

test('setup keeps its buttons level, its starter sets in rows, and its list at the top', async ({
  page,
}) => {
  await page.goto('/welcome');
  await page.getByLabel('Setup code').fill(code);
  await continueTo(page, 'The business');
  await page.getByLabel('Business name').fill('Hollow Pine Provisions');
  await continueTo(page, 'Your account');
  await page.getByLabel('Your name').fill('Ari Example');
  await page.getByLabel('Email address').fill('ari@example.test');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Password again').fill(PASSWORD);
  await continueTo(page, 'Shops');
  await page.getByLabel('Shop name').fill('Harbour Street');
  await continueTo(page, 'What you track');

  await settled(page);
  const loans = page.locator('.feature-choices > *').last();
  const note = page.getByText('Credit sales and delivery checks are of products');
  const optionBox = (await loans.boundingBox())!;
  const noteBox = (await note.boundingBox())!;
  expect(noteBox.y - (optionBox.y + optionBox.height)).toBeGreaterThanOrEqual(8);

  await continueTo(page, 'Spending');
  const sets = page.getByRole('group', { name: 'Start from a set' }).getByRole('button');
  const categories = page.getByLabel(/Expense categories/);

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await settled(page);
    const back = (await page.getByRole('button', { name: 'Back' }).boundingBox())!;
    const open = (await page.getByRole('button', { name: 'Open the books' }).boundingBox())!;
    expect(Math.round(back.y)).toBe(Math.round(open.y));
    expect(Math.round(back.height)).toBe(Math.round(open.height));

    const boxes = await Promise.all(
      (await sets.all()).map(async (each) => (await each.boundingBox())!),
    );
    expect(boxes).toHaveLength(4);
    const edge = (await categories.boundingBox())!.x;
    const rows = [...new Set(boxes.map((box) => Math.round(box.y)))];
    // Every row of sets starts on the form's own left edge.
    for (const y of rows) {
      const first = Math.min(...boxes.filter((box) => Math.round(box.y) === y).map((box) => box.x));
      expect(Math.round(first)).toBe(Math.round(edge));
    }
    if (viewport.width === 1280) {
      expect(rows).toHaveLength(1);
    } else {
      // Two rows of two, each as wide as the next.
      expect(rows).toHaveLength(2);
      expect(new Set(boxes.map((box) => Math.round(box.width))).size).toBe(1);
    }
  }

  await page.getByRole('button', { name: 'General retail' }).click();
  await expect(categories).toHaveValue(/^Rent\n/);
  expect(await categories.evaluate((box: HTMLTextAreaElement) => box.scrollTop)).toBe(0);
});
