import { expect, test, type Locator, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { openAdminMenu } from './menu';
import { MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * The final UI review before launch (2026-12-19): each finding that shows in
 * the browser, measured where it showed.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const DESK = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };

async function signIn(page: Page, email = OWNER_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
}

/** What a CSS colour (a custom property, say) computes to, as rgb(). */
async function colourOf(page: Page, css: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement('span');
    probe.style.color = value;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, css);
}

test('Count stock on a phone gives each product the width of the card', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page);
  await page.goto('/stock/count');
  const table = page.getByRole('table', { name: 'Products to count' });
  const first = table.locator('tbody tr').first();
  await expect(first).toBeVisible();
  const at = await first.evaluate((row) => {
    const name = row.querySelector('th')!.getBoundingClientRect();
    const input = row.querySelector('input')!.getBoundingClientRect();
    return { row: row.getBoundingClientRect().width, name: name.width, input: input.width };
  });
  // The name ran in a column a sixth of the row wide, a word to a line, and
  // the count box was about 40px.
  expect(at.name).toBeGreaterThan(at.row * 0.8);
  expect(at.input).toBeGreaterThanOrEqual(100);
});

test('the figure to land on first is never coloured by where it sits', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const path of ['/bills', '/deferred', '/loans', '/invoices', '/money-in']) {
      await page.goto(path);
      const accent = await colourOf(page, 'var(--accent)');
      const first = page.locator('section.stats .stat').first().locator('.stat-value');
      await expect(first).toBeVisible();
      // The first tile's figure was painted the accent (green on the default
      // theme) whatever it held: money owed, or $0.00.
      expect(
        await first.evaluate((el) => getComputedStyle(el).color),
        `${path} ${scheme}`,
      ).not.toBe(accent);
    }
  }
});

test('the Reports chart opens on its newest periods', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  // A day of takings at the end of a 30-day range, so the chart has bars.
  const date = farFutureDate('reports');
  await page.goto(`/days/${date}`);
  await page
    .getByRole('form', { name: 'Record counter revenue' })
    .getByLabel('Counted total')
    .fill('120.00');
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status')).toBeVisible();
  const start = new Date(Date.parse(`${date}T00:00:00Z`) - 29 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  await page.goto(`/reports?from=${start}&to=${date}&group=day`);
  const scroller = page.getByRole('region', { name: 'Scrollable revenue chart' });
  await expect(scroller).toBeVisible();
  await expect
    .poll(() =>
      scroller.evaluate((el) => ({
        overflows: el.scrollWidth > el.clientWidth + 1,
        atEnd: Math.abs(el.scrollLeft + el.clientWidth - el.scrollWidth) <= 2,
      })),
    )
    .toEqual({ overflows: true, atEnd: true });
});

async function box(locator: Locator) {
  await expect(locator).toBeVisible();
  return (await locator.boundingBox())!;
}

test('page-head actions sit top right on Stock, as on every other page', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/stock');
  const head = await box(page.locator('.page-head').first());
  const actions = await box(page.locator('.page-head .head-actions').first());
  const title = await box(page.getByRole('heading', { level: 1 }));
  // They sat under the description, at the left.
  expect(Math.abs(actions.x + actions.width - (head.x + head.width))).toBeLessThanOrEqual(2);
  expect(actions.y).toBeLessThan(title.y + title.height);
});

test('the account pages fill their row with what the account is', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  for (const path of ['/account/password', '/account/security']) {
    await page.goto(path);
    const aside = await box(page.getByRole('complementary', { name: 'Your account' }));
    const form = await box(page.locator('main .panel').first());
    expect(aside.x, path).toBeGreaterThanOrEqual(form.x + form.width);
    await expect(page.getByRole('complementary', { name: 'Your account' })).toContainText(
      OWNER_EMAIL,
    );
  }
});

test('the expense filter is in the head of the ledger it filters', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/expenses');
  const ledger = page.getByRole('region', { name: 'Expense ledger' });
  const panel = ledger.locator('.table-wrap').first();
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(panel.getByRole('form', { name: 'Filter expense entries' })).toBeVisible();
});

test('a month of spending is charted by week, not in part-month bars', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/expenses?from=2026-11-01&to=2026-11-30');
  await expect(page.getByText('One bar per week', { exact: true })).toBeVisible();
});

test('the invoice list leads, with its filters in its own head', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/invoices');
  const list = page.locator('.table-wrap').filter({
    has: page.getByRole('heading', { name: 'Invoices', exact: true, level: 2 }),
  });
  await expect(list.getByRole('form', { name: 'Filter invoices' })).toBeVisible();
  const statement = page.getByRole('region', { name: 'Customer statement' });
  if ((await statement.count()) > 0) {
    expect((await box(list)).y).toBeLessThan((await box(statement)).y);
  }
});

test('every sign-in step wears the same sign and opens its form at the same height', async ({
  page,
}) => {
  await page.setViewportSize(DESK);
  await page.goto('/setup/not-a-real-link');
  // The setup link was a small plain card.
  await expect(page.locator('main.signin')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Statcat', exact: true })).toBeVisible();
  await expect(page.getByText('This link is not valid.')).toBeVisible();
  const tops: number[] = [];
  for (const path of ['/login', '/login/forgot', '/setup/not-a-real-link']) {
    await page.goto(path);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    tops.push((await box(page.locator('.signin-form'))).y);
  }
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
});

test('Not allowed keeps a member inside the app, menu and all', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page, MEMBER_EMAIL);
  const response = await page.goto('/settings');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('a badge keeps the body face, even inside a heading', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/invoices');
  const face = await page.getByRole('heading', { level: 1 }).evaluate((heading) => {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'Part paid';
    heading.append(badge);
    const family = getComputedStyle(badge).fontFamily;
    badge.remove();
    return family;
  });
  expect(face).not.toMatch(/Gloock/);
});

test('Delivery checks lines its tile labels up, note or no note', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/deliveries');
  const labels = page.getByRole('region', { name: 'Inventory totals' }).locator('.stat-label');
  await expect(labels.first()).toBeVisible();
  const tops = await labels.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
});

test('on a short laptop screen only the menu scrolls, not the name above it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await signIn(page);
  await page.goto('/settings');
  await openAdminMenu(page);
  const sizes = await page.locator('.rail').evaluate((rail) => {
    const nav = rail.querySelector('.nav')!;
    return {
      rail: rail.scrollHeight - rail.clientHeight,
      nav: nav.scrollHeight - nav.clientHeight,
    };
  });
  expect(sizes.rail).toBeLessThanOrEqual(1);
  expect(sizes.nav).toBeGreaterThan(0);
});

test('Settings saves each tax on its own row, and Legal name is as wide as the address', async ({
  page,
}) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/settings');
  const add = page.getByRole('form', { name: 'Add a sales tax' });
  const name = await box(add.getByLabel('Tax name'));
  const button = await box(add.getByRole('button', { name: 'Add tax' }));
  expect(Math.abs(name.y + name.height - (button.y + button.height))).toBeLessThanOrEqual(4);
  // Invoice details shows only while products and stock are switched on.
  const details = page.getByRole('form', { name: 'Invoice details' });
  if ((await details.count()) > 0) {
    const legal = await box(details.getByLabel('Legal name'));
    const address = await box(details.getByLabel('Address'));
    expect(Math.abs(legal.width - address.width)).toBeLessThanOrEqual(2);
  }
});

test('Accounts dates a sign-in as the rest of the app does', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/users');
  const table = page.getByRole('table', { name: 'Every account on this device, owners first' });
  await expect(table).toBeVisible();
  await expect(table).not.toContainText(/\d{4}-\d{2}-\d{2}/);
  await expect(table.locator('.directory-self')).toHaveClass(/badge/);
});

test('the accountant files line up in even columns, and the phone shares the report row', async ({
  page,
}) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/reports');
  const widths = await page
    .locator('.ledger-files .button')
    .evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().width)));
  expect(widths.length).toBeGreaterThan(1);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);

  await page.setViewportSize(PHONE);
  await page.reload();
  const pdf = await box(page.getByRole('button', { name: 'Download PDF' }));
  const csv = await box(page.getByRole('link', { name: 'Export CSV' }));
  expect(Math.abs(pdf.y - csv.y)).toBeLessThanOrEqual(1);
});

test('every Lists tab name stays on one line', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/reference');
  const heights = await page
    .getByRole('navigation', { name: 'Which list' })
    .getByRole('link')
    .evaluateAll((all) =>
      all.map((el) => {
        const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().height / line;
      }),
    );
  for (const lines of heights) expect(lines).toBeLessThan(1.5);
});

test('the file button is drawn as the app draws a place to drop a file', async ({ page }) => {
  await page.setViewportSize(DESK);
  await signIn(page);
  await page.goto('/import');
  const style = await page
    .locator('input[type="file"]')
    .first()
    .evaluate((input) => getComputedStyle(input).borderTopStyle);
  expect(style).toBe('dashed');
});
