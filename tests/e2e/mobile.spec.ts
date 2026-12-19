import { expect, test, type Page } from '@playwright/test';
import { SECOND_SHOP } from './global-setup';
import { OWNER_EMAIL } from './seed-users';
import { changeShop, signInShop } from './shop-choice';

/**
 * Every page fits a phone.
 *
 * The dashboard is used on phones as much as at a desk, and a page wider than
 * the screen has to be scrolled sideways to reach a field or a figure. Each
 * page is rendered at the narrow widths phones use and checked for two things:
 * nothing reaching past the edge of the screen, and no field, button, link or
 * table spilling out of the box it sits in, which is how a phone screenshot
 * showed the report range's To field. Content inside a deliberately scrolling
 * container, such as a wide table, is allowed to be wider than the screen.
 *
 * This runs in Chromium. Safari on iPhone draws date fields its own way, and
 * that rule is pinned in tests/unit/styles.test.ts instead.
 *
 * Its first run found the Periods page 528px wide on a phone, but only because
 * another test had left a closed period behind: the hidden label of that
 * table's actions column escaped its scrolling box. So the spec now closes a
 * period of its own, on a date no other spec uses, rather than depending on
 * the order the suite runs in.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

const PAGES = [
  '/',
  '/reports',
  '/reports?group=week&from=2026-01-01&to=2026-11-01',
  '/expenses',
  '/deliveries',
  '/stock',
  '/days/2026-10-30',
  '/deferred',
  '/search?q=a',
  '/periods',
  '/backups',
  '/users',
  '/reference',
  '/account/password',
  '/shop',
  '/corrections',
];

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

/**
 * So the Periods page has a table to lay out. Dated in 2199, past every date
 * the other specs write to, so it cannot stop them recording an entry; the
 * global setup sweeps it away before the next run.
 */
async function closePeriod(page: Page, width: number): Promise<void> {
  const day = `2199-0${width === 320 ? 1 : 2}-15`;
  await page.goto('/periods');
  await page.getByLabel('From', { exact: true }).fill(day);
  await page.getByLabel('To', { exact: true }).fill(day);
  await page.getByLabel('Note').fill('Mobile layout check');
  await page.getByRole('button', { name: 'Close period' }).click();
  await expect(page.getByRole('cell', { name: day }).first()).toBeVisible();
}

/** What spills sideways, described so a failure says where to look. */
function overflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    // Whether a box that scrolls or clips sideways actually contains this
    // element. An absolutely positioned element is clipped only by such a box
    // at or above its containing block; ones in between do not hold it, which
    // is how the Periods label escaped its table. A fixed one is never held.
    const scrollsSideways = (el: Element) => {
      const position = getComputedStyle(el).position;
      if (position === 'fixed') return false;
      let a: Element | null =
        position === 'absolute' ? (el as HTMLElement).offsetParent : el.parentElement;
      for (; a && a !== document.documentElement; a = a.parentElement) {
        if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true;
      }
      return false;
    };
    const describe = (el: Element) =>
      el.tagName.toLowerCase() +
      (el.id ? `#${el.id}` : '') +
      (el.getAttribute('name') ? `[name=${el.getAttribute('name')}]` : '') +
      (typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).join('.')}`
        : '');

    if (document.documentElement.scrollWidth > width) {
      found.push(
        `the page is ${document.documentElement.scrollWidth}px wide on a ${width}px screen`,
      );
    }
    for (const el of document.body.querySelectorAll('*')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || scrollsSideways(el)) continue;
      if (box.right > width + 0.5 || box.left < -0.5) {
        found.push(`${describe(el)} reaches ${Math.round(box.left)}..${Math.round(box.right)}`);
      }
      const parent = el.parentElement;
      if (parent && /^(INPUT|SELECT|TEXTAREA|BUTTON|A|TABLE)$/.test(el.tagName)) {
        const outer = parent.getBoundingClientRect();
        if (box.right > outer.right + 1) {
          found.push(
            `${describe(el)} spills ${Math.round(box.right - outer.right)}px out of ${describe(parent)}`,
          );
        }
      }
    }
    return [...new Set(found)];
  });
}

for (const width of [320, 390]) {
  test.describe(`at ${width}px wide`, () => {
    test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });

    test('every page fits the screen', async ({ page }) => {
      test.setTimeout(120_000);
      // Signed out first: the sign-in page asks which shop.
      await page.goto('/login');
      expect(await overflow(page), `/login at ${width}px`).toEqual([]);
      await signIn(page);
      await closePeriod(page, width);
      for (const path of PAGES) {
        await page.goto(path);
        await page.waitForLoadState('load');
        expect(await overflow(page), `${path} at ${width}px`).toEqual([]);
      }

      // The second shop counts in lines, so its day has a different counter
      // form, with a box per line and their total.
      await changeShop(page, SECOND_SHOP, PASSWORD);
      await page.goto('/days/2026-10-30');
      await expect(page.getByRole('form', { name: 'Record counter revenue' })).toContainText(
        'Window',
      );
      expect(await overflow(page), `the second shop's day at ${width}px`).toEqual([]);
    });

    test("a day's back, date and forward controls share one row", async ({ page }) => {
      await signIn(page);
      await page.goto('/days/2026-10-30');
      const back = page.getByRole('link', { name: 'Previous day, Thu 29 Oct' });
      const forward = page.getByRole('link', { name: 'Next day, Sat 31 Oct' });
      const date = page.getByRole('form', { name: 'Find a day' }).getByLabel('Go to date');
      const rows = await Promise.all([back, date, forward].map((each) => each.boundingBox()));
      const middles = rows.map((box) => box!.y + box!.height / 2);
      for (const middle of middles) expect(Math.abs(middle - middles[0]!)).toBeLessThan(4);
      // Back on the left, forward on the right, the date between them.
      expect(rows[0]!.x).toBeLessThan(rows[1]!.x);
      expect(rows[1]!.x).toBeLessThan(rows[2]!.x);
    });
  });
}
