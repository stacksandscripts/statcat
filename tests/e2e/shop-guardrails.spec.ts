import { expect, test, type Browser, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { hashPassword } from '../../lib/auth/password.ts';
import { farFutureDate } from './dates';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { choosePayee, E2E_PAYEE } from './payee';
import { chooseShop, signInShop } from './shop-choice';

/**
 * An administrator kept to one shop, tried against the other by every way in
 * (migration 0018).
 *
 * shop-staff.spec.ts covers a member: signing in, the shop chooser and the
 * owner's Accounts page. This covers the journey the owner will actually
 * make — add an administrator on the Accounts page, hand over the link — and
 * then everything that administrator could try to reach the shop they were
 * not given: signing in to it, the change-shop page, a link to one of its
 * entries, a form changed to name it, and forms left open in a shop the owner
 * has since taken away. Every attempt must be refused and write nothing.
 *
 * Each test uses accounts of its own, so the shared fixtures keep working in
 * every shop.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? 'e2e-owner@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

let pool: Pool;
/** This worker's accounts. Workers run side by side, so each removes only its own. */
const createdEmails: string[] = [];

test.beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 3 });
});

test.afterAll(async () => {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM app_users WHERE lower(email) = ANY($1::text[])',
    [createdEmails.map((email) => email.toLowerCase())],
  );
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) {
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [ids]);
    await pool.query('ALTER TABLE user_shops DISABLE TRIGGER user_shops_no_delete');
    try {
      await pool.query('DELETE FROM user_shops WHERE user_id = ANY($1::uuid[])', [ids]);
    } finally {
      await pool.query('ALTER TABLE user_shops ENABLE TRIGGER user_shops_no_delete');
    }
    // A download is recorded against the account that made it.
    await pool.query('ALTER TABLE activity_log DISABLE TRIGGER activity_log_immutable');
    try {
      await pool.query('DELETE FROM activity_log WHERE actor_id = ANY($1::uuid[])', [ids]);
    } finally {
      await pool.query('ALTER TABLE activity_log ENABLE TRIGGER activity_log_immutable');
    }
    await pool.query('ALTER TABLE auth_events DISABLE TRIGGER auth_events_immutable');
    try {
      await pool.query('DELETE FROM auth_events WHERE user_id = ANY($1::uuid[])', [ids]);
    } finally {
      await pool.query('ALTER TABLE auth_events ENABLE TRIGGER auth_events_immutable');
    }
    await pool.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [ids]);
  }
  await pool.end();
});

function newEmail(): string {
  const email = `shop-guard-${randomUUID()}@authtest.local`;
  createdEmails.push(email);
  return email;
}

async function shopId(name: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>('SELECT id::int FROM shops WHERE name = $1', [
    name,
  ]);
  return rows[0]!.id;
}

/** An administrator who signs in with this run's password, kept to these shops. */
async function adminAt(...shops: string[]): Promise<string> {
  const email = newEmail();
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, password_updated_at,
                            display_name, all_shops)
     VALUES ($1, 'admin', 'active', $2, now(), 'Shop Admin', false) RETURNING id`,
    [email, await hashPassword(PASSWORD)],
  );
  for (const shop of shops) {
    await pool.query('INSERT INTO user_shops (user_id, shop_id) VALUES ($1, $2)', [
      rows[0]!.id,
      await shopId(shop),
    ]);
  }
  return email;
}

/** The shop the account's live sessions sit in, by name (null for none chosen). */
async function sessionShops(email: string): Promise<(string | null)[]> {
  const { rows } = await pool.query<{ name: string | null }>(
    `SELECT s.name FROM sessions x
       JOIN app_users u ON u.id = x.user_id
       LEFT JOIN shops s ON s.id = x.shop_id
      WHERE lower(u.email) = lower($1) AND x.revoked_at IS NULL AND x.expires_at > now()`,
    [email],
  );
  return rows.map((row) => row.name);
}

/** How many expenses carry this note, in any shop. */
async function expensesNoted(note: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM expenses WHERE notes = $1',
    [note],
  );
  return rows[0]!.n;
}

async function signIn(page: Page, email: string, shop: string = FIRST_SHOP): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page, shop);
}

/** The owner, in a browser of their own, leaves this account only these shops. */
async function ownerLeavesShops(browser: Browser, email: string, shops: string[]): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, OWNER_EMAIL);
    await expect(page).toHaveURL('/');
    await page.goto('/users');
    await page
      .getByRole('table', { name: /Every account/ })
      .getByRole('link', { name: new RegExp(email) })
      .click();
    const region = page.getByRole('region', { name: 'Account shops' });
    for (const shop of [FIRST_SHOP, SECOND_SHOP]) {
      const box = region.getByLabel(shop, { exact: true });
      if (shops.includes(shop)) await box.check();
      else await box.uncheck();
    }
    await region.getByRole('button', { name: 'Save shops' }).click();
    await expect(region.getByRole('status')).toHaveText(/^Shops saved/);
  } finally {
    await context.close();
  }
}

/** Opens the expense form on the expenses page and fills it in, without saving. */
async function fillExpense(page: Page, date: string, note: string) {
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill('12.34');
  await form.getByLabel('Category').selectOption({ label: 'Packaging' });
  await choosePayee(form);
  await form.getByLabel('Notes').fill(note);
  return form;
}

test('an administrator the owner adds for one shop is never offered, and cannot change to, the other', async ({
  page,
  browser,
}) => {
  const email = newEmail();

  // The owner adds them on the Accounts page, for the first shop only.
  await signIn(page, OWNER_EMAIL);
  await expect(page).toHaveURL('/');
  await page.goto('/users');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add an account' });
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Name').fill('Invented Admin');
  await form.getByLabel('Role').selectOption('admin');
  await form.getByLabel(FIRST_SHOP, { exact: true }).check();
  await page.getByRole('button', { name: 'Create and get a link' }).click();
  const shown = page.getByRole('status').filter({ hasText: '/setup/' }).locator('.code-line');
  await expect(shown).toBeVisible();
  const setupPath = new URL((await shown.textContent())!.trim(), page.url()).pathname;

  // They open the link in a browser of their own and choose a password.
  const theirs = await browser.newContext();
  try {
    const admin = await theirs.newPage();
    await admin.goto(setupPath);
    await admin.getByLabel('New password').fill(PASSWORD);
    await admin.getByLabel('Confirm password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Set password' }).click();
    await expect(admin).toHaveURL(/\/login\?ready=1/);

    // With one shop to work at, the password takes them straight into it: no
    // shop is named before the password, and the other is never offered.
    await signIn(admin, email);
    await expect(admin).toHaveURL('/');
    await admin.goto('/login/shop');
    await expect(admin).toHaveURL('/');
    expect(await sessionShops(email)).toEqual([FIRST_SHOP]);

    // The shell offers no change of shop, and the change-shop page sends them home.
    await expect(admin.getByRole('link', { name: /Change/ })).toHaveCount(0);
    await admin.goto('/shop');
    await expect(admin).toHaveURL('/');

    // An administrator sees the Accounts page, but cannot give themselves a shop.
    await admin.goto('/users');
    await admin
      .getByRole('table', { name: /Every account/ })
      .getByRole('link', { name: new RegExp(email) })
      .click();
    const shops = admin.getByRole('region', { name: 'Account shops' });
    await expect(shops).toContainText(FIRST_SHOP);
    await expect(shops.getByRole('button', { name: 'Save shops' })).toHaveCount(0);
    await expect(shops.getByRole('checkbox')).toHaveCount(0);
  } finally {
    await theirs.close();
  }
});

test('a link to an entry in the other shop shows nothing of it', async ({ page, browser }) => {
  const date = farFutureDate('shops');
  const note = `guardrail ${randomUUID()}`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, notes)
     SELECT $1, $2, 4321, c.id, p.id, $3
       FROM expense_categories c, payees p
      WHERE c.normalized_key = 'packaging' AND p.normalized_key = lower($4)
     RETURNING id::text`,
    [await shopId(SECOND_SHOP), date, note, E2E_PAYEE],
  );
  const entry = `/corrections/expense/${rows[0]!.id}`;

  // The link is real: the owner, in the second shop, opens it.
  const owners = await browser.newContext();
  try {
    const owner = await owners.newPage();
    await signIn(owner, OWNER_EMAIL, SECOND_SHOP);
    await expect(owner).toHaveURL('/');
    const response = await owner.goto(entry);
    expect(response!.status()).toBe(200);
    await expect(owner.getByRole('heading', { name: 'Correct or void the expense' })).toBeVisible();
    await expect(owner.getByText('Expense · Packaging · $43.21')).toBeVisible();
  } finally {
    await owners.close();
  }

  const email = await adminAt(FIRST_SHOP);
  await signIn(page, email, FIRST_SHOP);
  await expect(page).toHaveURL('/');

  const response = await page.goto(entry);
  expect(response!.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Correct or void the expense' })).toHaveCount(0);
  await expect(page.getByText('$43.21')).toHaveCount(0);

  // Nor does its day, its expenses list or a search for its words.
  await page.goto(`/days/${date}`);
  await expect(page.getByText(note)).toHaveCount(0);
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
  await page.goto('/search');
  const search = page.getByRole('form', { name: 'Search the books' });
  await search.getByLabel('Words').fill(note);
  await search.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText(/Nothing matched/i)).toBeVisible();

  // The other shop's export answers for their own shop, never the other one.
  const csv = await page.request.get(`/api/expenses/export?from=${date}&to=${date}`);
  expect(await csv.text()).not.toContain(note);

  // And a session cannot be pointed at the other shop behind the app's back.
  await expect(
    pool.query(
      `UPDATE sessions SET shop_id = $1
        WHERE user_id = (SELECT id FROM app_users WHERE lower(email) = lower($2))`,
      [await shopId(SECOND_SHOP), email],
    ),
  ).rejects.toMatchObject({ code: 'SC051' });
  expect(await sessionShops(email)).toEqual([FIRST_SHOP]);
});

/** What the signed-in page gets from an address, fetched as the page would. */
async function fetched(page: Page, path: string): Promise<{ status: number; text: string }> {
  return page.evaluate(async (url) => {
    const response = await fetch(url);
    return { status: response.status, text: await response.text() };
  }, path);
}

test('an administrator kept to one shop cannot export the other shop’s entries', async ({
  page,
  browser,
}) => {
  const date = farFutureDate('shops');
  const note = `guardrail export ${randomUUID()}`;
  await pool.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes)
     VALUES ($1, $2, 765400, $3)`,
    [await shopId(SECOND_SHOP), date, note],
  );
  const file = `/api/exports/counter?from=${date}&to=${date}`;

  // The entry is in the file: the owner, in the second shop, downloads it.
  const owners = await browser.newContext();
  try {
    const owner = await owners.newPage();
    await signIn(owner, OWNER_EMAIL, SECOND_SHOP);
    await expect(owner).toHaveURL('/');
    const theirs = await fetched(owner, file);
    expect(theirs.status).toBe(200);
    expect(theirs.text).toContain(note);
  } finally {
    await owners.close();
  }

  const email = await adminAt(FIRST_SHOP);
  await signIn(page, email, FIRST_SHOP);
  await expect(page).toHaveURL('/');
  // The same address answers for the shop they are in, and no other.
  const mine = await fetched(page, file);
  expect(mine.status).toBe(200);
  const { text } = mine;
  expect(text).toContain(`# Shop,${FIRST_SHOP}`);
  expect(text).not.toContain(note);
  expect(text).not.toContain('7654.00');
  // Naming the other shop changes nothing: the file is the session's shop's.
  const named = await fetched(page, `${file}&shop=${await shopId(SECOND_SHOP)}`);
  expect(named.text).not.toContain(note);
  // The whole business is the owner's alone.
  const whole = await fetched(page, `/api/profit/csv?from=${date}&to=${date}&shops=all`);
  expect(whole.status).toBe(403);
});

test('a form changed to name the other shop saves nothing', async ({ page }) => {
  const date = farFutureDate('shops');
  const note = `guardrail ${randomUUID()}`;
  const email = await adminAt(FIRST_SHOP);
  await signIn(page, email, FIRST_SHOP);
  await expect(page).toHaveURL('/');

  const form = await fillExpense(page, date, note);
  const other = await shopId(SECOND_SHOP);
  await form
    .locator('input[name="shopId"]')
    .evaluate((input: HTMLInputElement, id) => (input.value = String(id)), other);
  await page.getByRole('button', { name: /^Record expense at / }).click();

  await expect(form.getByRole('alert')).toHaveText(
    `You are not set up to work at ${SECOND_SHOP}, so nothing was saved. Reload the page to work in ${FIRST_SHOP}.`,
  );
  expect(await expensesNoted(note)).toBe(0);
});

test('a change-shop form left open is refused once the owner takes that shop away', async ({
  page,
  browser,
}) => {
  const email = await adminAt(FIRST_SHOP, SECOND_SHOP);
  await signIn(page, email, FIRST_SHOP);
  await expect(page).toHaveURL('/');

  // With both shops, the change-shop page offers the second one.
  await page.goto('/shop');
  await chooseShop(page, SECOND_SHOP);
  await page.getByLabel('Your password').fill(PASSWORD);

  // Before they press it, the owner takes the second shop away.
  await ownerLeavesShops(browser, email, [FIRST_SHOP]);

  // Refused, and said: with one shop left this used to go home as if it had
  // worked, still in the first shop.
  await page.getByRole('button', { name: 'Change shop' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'not set up' })).toHaveText(
    `You are not set up to work at ${SECOND_SHOP}. Choose a shop you work at, or ask the owner to add this one to your account.`,
  );
  await expect(page).toHaveURL('/shop');
  expect(await sessionShops(email)).toEqual([FIRST_SHOP]);
});

test('a form left open in a shop the owner takes away saves nothing there', async ({
  page,
  browser,
}) => {
  const date = farFutureDate('shops');
  const note = `guardrail ${randomUUID()}`;
  const email = await adminAt(FIRST_SHOP, SECOND_SHOP);
  await signIn(page, email, SECOND_SHOP);
  await expect(page).toHaveURL('/');

  const form = await fillExpense(page, date, note);
  await ownerLeavesShops(browser, email, [FIRST_SHOP]);
  await page.getByRole('button', { name: /^Record expense at / }).click();

  // Not "you have since changed to": they did not. The owner took it away.
  await expect(form.getByRole('alert')).toHaveText(
    `You are not set up to work at ${SECOND_SHOP}, so nothing was saved. Reload the page to work in ${FIRST_SHOP}.`,
  );
  expect(await expensesNoted(note)).toBe(0);
  // Their session has left the shop that was taken away.
  expect(await sessionShops(email)).not.toContain(SECOND_SHOP);
});
