import { expect, test, type Locator, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { OWNER_EMAIL } from './seed-users';
import { todayIn } from '../../lib/reporting/today';

/**
 * The first screen on a phone.
 *
 * Laid out in full, the navigation and the account took the top 257 to 321
 * pixels of an 844-pixel phone on every page, and the day page put a row of
 * empty totals before its form, so the first field started below the first
 * screen. The links now wait behind a Menu button, and a day with nothing
 * counted opens on its form.
 *
 * And the reports page no longer lists every day's note: a daily row says what
 * the day was in a word and links to the day, where its note is.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

/** The contrast ratio of an element's text against its own background. */
function contrast(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    const luminance = (css: string) => {
      const [r, g, b] = css
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .map((v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    // A transparent button shows the header behind it.
    const fill = (node: Element | null): string => {
      for (; node; node = node.parentElement) {
        const bg = getComputedStyle(node).backgroundColor;
        if (!/rgba\(.*, 0\)$/.test(bg) && bg !== 'transparent') return bg;
      }
      return 'rgb(255, 255, 255)';
    };
    const [a, b] = [luminance(style.color), luminance(fill(el))];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const menu = (page: Page) => page.getByRole('button', { name: 'Menu' });

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the links wait behind a Menu button that opens and closes', async ({ page }) => {
    await signIn(page);

    // Closed, the header is one row and the links are not drawn.
    await expect(nav(page)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden();
    await expect(menu(page)).toHaveAttribute('aria-expanded', 'false');
    const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
    expect(heading!.y).toBeLessThan(140);

    // Open: every link, and the account.
    await menu(page).click();
    await expect(menu(page)).toHaveAttribute('aria-expanded', 'true');
    // Still under the pointer, the open button keeps a readable label: the
    // app's light button hover once washed it out on the dark header.
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      expect(await contrast(menu(page)), scheme).toBeGreaterThanOrEqual(4.5);
    }
    await expect(nav(page).getByRole('link', { name: 'Reports' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

    // Following a link closes it.
    await nav(page).getByRole('link', { name: 'Reports' }).click();
    await expect(page).toHaveURL(/\/reports/);
    await expect(nav(page)).toBeHidden();
    await expect(menu(page)).toHaveAttribute('aria-expanded', 'false');

    // So does Escape, which hands focus back to the button.
    await menu(page).click();
    await expect(nav(page)).toBeVisible();
    await nav(page).getByRole('link', { name: 'Credit' }).focus();
    await page.keyboard.press('Escape');
    await expect(nav(page)).toBeHidden();
    await expect(menu(page)).toBeFocused();
  });

  test('a day with nothing counted opens on its form', async ({ page }) => {
    const day = farFutureDate('daily-workflow');
    await signIn(page);
    await page.goto(`/days/${day}`);

    const form = page.getByRole('form', { name: 'Record counter revenue' });
    const totals = page.getByLabel('Totals for the day');
    const formBox = await form.boundingBox();
    const totalsBox = await totals.boundingBox();
    expect(formBox!.y).toBeLessThan(totalsBox!.y);
    // The first field is on the first screen.
    const field = await form.getByRole('textbox').first().boundingBox();
    expect(field!.y + field!.height).toBeLessThan(844);

    // Once counted, the totals lead.
    await form.getByRole('textbox').first().fill('10.00');
    await form.getByRole('button', { name: /^Record revenue/ }).click();
    await expect(page.getByLabel('Recorded counter revenue')).toBeVisible();
    const recorded = await page.getByLabel('Recorded counter revenue').boundingBox();
    expect((await totals.boundingBox())!.y).toBeLessThan(recorded!.y);
  });

  test('Reports and Record today live in the menu while the overview keeps its date picker', async ({
    page,
  }) => {
    await signIn(page);
    const overview = page.getByRole('main');
    await expect(overview.getByRole('form', { name: 'Find a day' })).toBeVisible();
    await expect(
      overview.getByRole('link', { name: /^(Reports|Open reports|Record today)$/ }),
    ).toHaveCount(0);

    await menu(page).click();
    const today = nav(page).getByRole('link', { name: 'Record today', exact: true });
    await expect(nav(page).getByRole('link', { name: 'Reports', exact: true })).toBeVisible();
    await expect(today.locator('svg path')).toHaveAttribute('d', /^[Mm]/);
    await today.click();
    await expect(page).toHaveURL(
      // The global setup clears the business settings, so the install's zone.
      `/days/${todayIn(process.env.APP_TIMEZONE ?? 'America/New_York')}`,
    );
    await expect(nav(page)).toBeHidden();
  });
});

test('on a wide screen there is no Menu button and the rail shows every link', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await expect(menu(page)).toBeHidden();
  await expect(nav(page).getByRole('link', { name: 'Reports' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test("the reports page keeps a day's note on the day's own page", async ({ page }) => {
  const day = farFutureDate('reports');
  const note = `Note kept on the day ${day}`;
  await signIn(page);

  await page.goto(`/days/${day}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByRole('textbox').first().fill('10.00');
  await form.getByLabel('Notes').fill(note);
  await form.getByRole('button', { name: /^Record revenue/ }).click();
  await expect(page.getByLabel('Recorded counter revenue')).toContainText(note);

  // Grouped by week: no list of day notes under the table.
  await page.goto(`/reports?from=${day}&to=${day}&group=week`);
  await expect(page.getByRole('heading', { name: 'Day notes' })).toHaveCount(0);
  await expect(page.getByText(note)).toHaveCount(0);

  // Daily: the row links to its day, and the note is there, not here.
  await page.goto(`/reports?from=${day}&to=${day}&group=day`);
  await expect(page.getByText(note)).toHaveCount(0);
  const table = page.getByRole('table', { name: /^Revenue for each period/ });
  await table.getByRole('link').first().click();
  await expect(page).toHaveURL(`/days/${day}`);
  await expect(page.getByLabel('Recorded counter revenue')).toContainText(note);
});
