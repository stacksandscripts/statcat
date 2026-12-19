import { expect, test, type Locator, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

/** The left and right edges of the room a dialog gives its form. */
async function edges(dialog: Locator) {
  return dialog
    .locator('.financial-dialog-body')
    .first()
    .evaluate((body) => {
      const box = body.getBoundingClientRect();
      const style = getComputedStyle(body);
      return {
        left: box.left + parseFloat(style.paddingLeft),
        right: box.right - parseFloat(style.paddingRight),
      };
    });
}

/**
 * One rule for every dialog: a field alone in its row runs edge to edge, and
 * the button that saves ends the foot on the right edge. Each form used to
 * place its own, so a product list stopped two-thirds across and one dialog's
 * button sat left where the next one's sat right.
 */
const DIALOGS = [
  { route: '/stock', trigger: 'Receive stock', lone: 'Product', save: 'Receive stock' },
  { route: '/stock', trigger: 'Adjust count', lone: 'What happened', save: 'Save adjustment' },
  { route: '/deferred', trigger: 'New credit sale', lone: 'Date out', save: 'Record credit sale' },
  { route: '/loans', trigger: 'New loan', lone: 'Repayment due', save: 'Lend cash' },
];

test('every dialog keeps its fields and its button on the same two edges', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  for (const each of DIALOGS) {
    await page.goto(each.route);
    await page.getByRole('button', { name: each.trigger, exact: true }).first().click();
    const dialog = page.locator('dialog[open]').first();
    const { left, right } = await edges(dialog);
    const lone = (await dialog.getByLabel(each.lone, { exact: true }).boundingBox())!;
    const save = (await dialog.getByRole('button', { name: each.save }).boundingBox())!;
    const where = `${each.trigger}: `;
    expect(Math.abs(lone.x - left), `${where}${each.lone} starts on the left edge`).toBeLessThan(1);
    expect(
      Math.abs(lone.x + lone.width - right),
      `${where}${each.lone} ends on the right edge`,
    ).toBeLessThan(1);
    expect(
      Math.abs(save.x + save.width - right),
      `${where}the button ends on the right edge`,
    ).toBeLessThan(1);
  }
});

test('an address that leads nowhere is answered in the app’s own voice', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to the dashboard' }).click();
  await expect(page).toHaveURL('/');
});

/**
 * Pages are measured the same way as dialogs. Each page used to set its own
 * space under its heading (16, 20 or 36 pixels), Search and Corrections were
 * narrower than the rest, and a date field stood a pixel taller than the
 * button beside it.
 */
const PAGES = [
  '/',
  '/stock',
  '/deliveries',
  '/invoices',
  '/deferred',
  '/loans',
  '/reports',
  '/expenses',
  '/search',
  '/corrections',
  '/periods',
  '/users',
  '/reference',
  '/shops',
  '/settings',
];

test('every page has the same edges and the same space under its heading', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  const seen: Record<string, { left: number; right: number; gap: number }> = {};
  for (const route of PAGES) {
    await page.goto(route);
    seen[route] = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const head = main.querySelector('.page-head')!;
      const style = getComputedStyle(main);
      const box = main.getBoundingClientRect();
      return {
        left: Math.round(box.left + parseFloat(style.paddingLeft)),
        right: Math.round(box.right - parseFloat(style.paddingRight)),
        gap: Math.round(
          head.nextElementSibling!.getBoundingClientRect().top -
            head.getBoundingClientRect().bottom,
        ),
      };
    });
  }
  const first = seen['/']!;
  expect(seen).toEqual(Object.fromEntries(PAGES.map((route) => [route, first])));

  // A date field is exactly as tall as the button beside it.
  await page.goto('/');
  const date = (await page.getByLabel('Go to date').boundingBox())!;
  const open = (await page.getByRole('button', { name: 'Open day' }).boundingBox())!;
  expect(date.height).toBe(open.height);
});

/**
 * The change-shop card is measured too. Its question sat two pixels in from
 * the heading above it, "Sign out" stopped short of the right edge the button
 * above it reaches, and the heading sat tight on its paragraph.
 */
test('the change-shop card keeps one left edge and one right edge', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/shop');
    await expect(page.getByRole('heading', { level: 1, name: 'Change shop' })).toBeVisible();
    await measure(page);
  }
});

async function measure(page: Page) {
  const seen = await page.evaluate(() => {
    // Where the words themselves start and end, not the box around them.
    const words = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = range.getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right) };
    };
    const card = document.querySelector('.auth-card')!;
    const heading = card.querySelector('h1')!;
    const save = card.querySelector('.auth-form button')!.getBoundingClientRect();
    return {
      edgeLeft: Math.round(save.left),
      edgeRight: Math.round(save.right),
      heading: words(heading).left,
      question: words(card.querySelector('legend')!).left,
      signOut: words(card.querySelector('.auth-foot button')!).right,
      underHeading: Math.round(
        heading.nextElementSibling!.getBoundingClientRect().top -
          heading.getBoundingClientRect().bottom,
      ),
    };
  });
  expect(seen.heading).toBe(seen.edgeLeft);
  expect(seen.question).toBe(seen.edgeLeft);
  expect(seen.signOut).toBe(seen.edgeRight);
  expect(seen.underHeading).toBeGreaterThanOrEqual(8);
}

/**
 * The controls at the head of a day. "Go to date" stood over the date alone,
 * so one control of four carried a label and the row looked lopsided; the
 * space between controls was 12 pixels in two places and 8 in the third; and
 * on a phone the date field stood two pixels taller than the buttons.
 */
test('the day’s controls stand in one row at one height, evenly spaced', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/days/2170-06-01');
    const picker = page.getByRole('form', { name: 'Find a day' });
    // Still named for assistive technology, though the words are not shown.
    const date = (await picker.getByLabel('Go to date').boundingBox())!;
    const open = (await picker.getByRole('button', { name: 'Open day' }).boundingBox())!;
    const steps = await page.locator('.day-head-controls > .day-step').all();
    const back = (await steps[0]!.boundingBox())!;
    const forward = (await steps[1]!.boundingBox())!;

    const row = [back, date, open, forward];
    expect(row.map((box) => Math.round(box.y))).toEqual(row.map(() => Math.round(back.y)));
    expect(row.map((box) => Math.round(box.height))).toEqual(row.map(() => 44));
    const gaps = row.slice(1).map((box, i) => Math.round(box.x - (row[i]!.x + row[i]!.width)));
    expect(gaps).toEqual([8, 8, 8]);

    // And on the dashboard, where the label is shown, the same height.
    await page.goto('/');
    const home = page.getByRole('form', { name: 'Find a day' });
    expect((await home.getByLabel('Go to date').boundingBox())!.height).toBe(
      (await home.getByRole('button', { name: 'Open day' }).boundingBox())!.height,
    );
  }
});
