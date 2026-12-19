import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { formatCents } from '../../lib/money';
import { farFutureDate } from './dates';
import { E2E_PAYEE } from './payee';
import { signInShop } from './shop-choice';

/**
 * Finding an entry again, as someone actually would.
 *
 * The integration suite proves the query matches the right rows. This proves
 * the thing the phase was asked for end to end: a note typed on a day screen
 * is findable afterwards from the words in it, without knowing the date.
 *
 * Each run writes a nonsense word of its own and searches for that, rather
 * than relying on its date being unique. Dates are drawn from a small random
 * space and do collide between runs; a word nothing else contains cannot.
 */

const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const RUN = Date.now() % 900;
let counter = 0;
function nextDate(): string {
  counter += 1;
  return farFutureDate('search');
}

/** A word no other run, and no real note, will contain. */
function token(): string {
  return `zephyrine${RUN}${counter}`;
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

async function searchFor(page: Page, words: string): Promise<void> {
  await page.goto('/search');
  const form = page.getByRole('form', { name: 'Search the books' });
  await form.getByLabel('Words').fill(words);
  await form.getByRole('button', { name: 'Search' }).click();
}

test('a note written today is found by its words later', async ({ page }) => {
  const date = nextDate();
  const word = token();

  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);

  const entry = page.getByRole('form', { name: 'Record counter revenue' });
  await entry.getByLabel('Counted total').fill('500.00');
  await entry.getByLabel('Notes').fill(`Paid for the ${word} awning repair`);
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status').first()).toBeVisible();

  // Nothing about the date is given to the search — only what was written.
  await searchFor(page, word);

  // The page names the day in words; its calendar date is on the time element.
  const result = page.getByRole('link').filter({ has: page.locator(`time[datetime="${date}"]`) });
  await expect(result).toBeVisible();
  // The result carries the reader back to the day that owns the entry, which
  // is where the rules about changing it live.
  await result.click();
  await expect(page).toHaveURL(`/days/${date}`);
});

test('the matching words are marked in the result', async ({ page }) => {
  const date = nextDate();
  const word = token();

  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);
  const entry = page.getByRole('form', { name: 'Record counter revenue' });
  await entry.getByLabel('Counted total').fill('250.00');
  await entry.getByLabel('Notes').fill(`Deposit against the ${word} invoice`);
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status').first()).toBeVisible();

  await searchFor(page, word);
  await expect(page.locator('mark').first()).toHaveText(word);
});

test('a search made only of common words says so, rather than claiming nothing was found', async ({
  page,
}) => {
  // The distinction the page is careful about: "nothing matched" is a claim
  // about the books, and it must not be made for a query that never ran.
  await signIn(page, MEMBER_EMAIL);
  await searchFor(page, 'the and of');
  await expect(page.getByText(/very common words/i)).toBeVisible();
});

test('a search finds nothing when nothing matches, and says that instead', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await searchFor(page, `absent${RUN}notwritten`);
  await expect(page.getByText(/Nothing matched/i)).toBeVisible();
});

test('search is reachable from the navigation', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Search' })
    .click();
  await expect(page).toHaveURL('/search');
  await expect(page.getByRole('heading', { name: 'Search', level: 1 })).toBeVisible();
});

test('filters stay tucked away and paging reaches results beyond the old cap', async ({ page }) => {
  const date = nextDate();
  const word = `stationery${randomUUID().replaceAll('-', '')}`;
  // Playwright supplies the isolated test database. Seed enough matches to
  // exercise the cap without submitting over a hundred expense forms.
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    const { rowCount } = await pool.query(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, notes)
       SELECT (SELECT min(id) FROM shops), $1, 1500 + item, c.id, p.id, $2 || ' receipt ' || item
       FROM generate_series(1, 105) AS item, expense_categories c, payees p
       WHERE c.normalized_key = 'premises' AND p.normalized_key = lower($3)`,
      [date, word, E2E_PAYEE],
    );
    expect(rowCount).toBe(105);
    await pool.query(
      `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes)
       VALUES ((SELECT min(id) FROM shops), $1, 10000, $2)`,
      [date, word],
    );
  } finally {
    await pool.end();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/search');
  const form = page.getByRole('form', { name: 'Search the books' });
  await expect(form.getByLabel('From')).toBeHidden();
  await expect(form.getByRole('searchbox', { name: 'Words' })).toBeInViewport();
  await form.getByRole('searchbox', { name: 'Words' }).fill(word);
  await form.getByText('Filters', { exact: true }).click();
  await form.getByLabel('From').fill(date);
  await form.getByLabel('To', { exact: true }).fill(date);
  await form.getByRole('checkbox', { name: 'Expense', exact: true }).check();
  await form.getByRole('button', { name: 'Apply filters' }).click();

  const results = page.getByRole('list', { name: 'Search results' });
  const rows = results.getByRole('listitem');
  const pages = page.getByRole('navigation', { name: 'Search pages', exact: true });
  await expect(rows).toHaveCount(25);
  await expect(results).not.toContainText('Counter revenue');
  await expect(form.getByLabel('From')).toBeHidden();
  await expect(form.getByText('2 active filters')).toBeAttached();
  await expect(rows.first().getByRole('link', { name: /Premises/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  for (let index = 2; index <= 5; index++) {
    await pages.getByRole('link', { name: /Next/ }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]page=${index}(?:&|#|$)`));
    await expect(rows.first()).toContainText(
      formatCents(1501 + (index - 1) * 25, { currency: 'USD', locale: 'en-US' }),
    );
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(rows).toHaveCount(5);
  await expect(pages.getByRole('link', { name: /Next/ })).toBeHidden();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    q: word,
    from: date,
    to: date,
    kind: 'expense',
  });
  await pages.getByRole('link', { name: /Previous/ }).click();
  await expect(rows).toHaveCount(25);
  await form.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).not.toHaveURL(/[?&]page=/);
  await expect(rows.first()).toContainText('$15.01');
});
