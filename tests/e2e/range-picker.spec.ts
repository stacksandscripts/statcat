import { expect, test, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';
import { openRange, rangeButton, rangePicker } from './range';

/**
 * One range picker on every page that shows a span of days.
 *
 * There were four: a grid of chips above the report with its dates in a panel
 * far below, a box of dates over chips on Expenses and Pay, and chips beside
 * a "Custom dates" fold on Delivery checks. Each is now the same line: an
 * arrow back, the range in words, an arrow forward, with the quick ranges and
 * the exact dates in a panel the range opens.
 */

// The owner: Pay is the owner's alone.
async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

const PAGES = ['/reports', '/expenses', '/deliveries', '/pay'] as const;

test('every page with a range has the same picker, shut until asked', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  for (const path of PAGES) {
    await page.goto(path);
    const picker = rangePicker(page);
    const ranges = picker.getByRole('navigation', { name: 'Quick ranges' });
    // One line on the page, saying which range it is and its dates.
    expect((await picker.boundingBox())!.height, path).toBeLessThanOrEqual(48);
    await expect(rangeButton(page), path).toContainText('Last 30 days');
    await expect(rangeButton(page).locator('time'), path).toHaveText(
      /^\d+ \w+( \d+)? – \d+ \w+ \d+$/,
    );
    await expect(ranges, path).toBeHidden();
    // Nothing is later than a range that reaches today.
    await expect(picker.getByRole('link', { name: /^Later/ }), path).toHaveCount(0);

    await openRange(page);
    await expect(ranges.getByRole('link').first(), path).toContainText('Last week');
    await expect(ranges.getByRole('link', { name: /^Last month/ }), path).toBeVisible();
    await expect(ranges.locator('[aria-current="true"]'), path).toContainText('Last 30 days');
    const form = picker.getByRole('form');
    await expect(form.getByLabel('From'), path).toBeVisible();
    await expect(form.getByLabel('To', { exact: true }), path).toBeVisible();

    // Escape shuts it and hands focus back to the button.
    await page.keyboard.press('Escape');
    await expect(ranges, path).toBeHidden();
    await expect(rangeButton(page), path).toBeFocused();

    // So does a click anywhere else.
    await openRange(page);
    await page.getByRole('heading', { level: 1 }).click();
    await expect(ranges, path).toBeHidden();
  }
});

test('the arrows step to the same span earlier and later', async ({ page }) => {
  await signIn(page);

  // A whole month steps by months: thirty days before November would end on
  // 31 October and start on the 2nd.
  await page.goto('/deliveries?from=2020-11-01&to=2020-11-30');
  const picker = rangePicker(page);
  await expect(rangeButton(page)).toContainText('November 2020');
  await picker.getByRole('link', { name: /^Earlier/ }).click();
  await expect(page).toHaveURL(/from=2020-10-01&to=2020-10-31/);
  await expect(rangeButton(page)).toContainText('October 2020');
  await picker.getByRole('link', { name: /^Later/ }).click();
  await picker.getByRole('link', { name: 'Later: 1 Dec – 31 Dec 2020' }).click();
  await expect(page).toHaveURL(/from=2020-12-01&to=2020-12-31/);

  // Any other range steps by its own length, and keeps the page's grouping.
  await page.goto('/expenses?from=2020-11-23&to=2020-11-29&group=week');
  await expect(rangeButton(page)).toContainText('Custom range');
  await picker.getByRole('link', { name: /^Earlier/ }).click();
  await expect(page).toHaveURL(/from=2020-11-16&to=2020-11-22&group=week/);
});

test('a quick range or exact dates shut the panel and keep the grouping', async ({ page }) => {
  await signIn(page);
  await page.goto('/expenses?group=week');
  const picker = await openRange(page);
  const ranges = picker.getByRole('navigation', { name: 'Quick ranges' });
  await ranges.getByRole('link', { name: /^Last 7 days/ }).click();
  await expect(page).toHaveURL(/group=week/);
  await expect(rangeButton(page)).toContainText('Last 7 days');
  await expect(ranges).toBeHidden();

  await openRange(page);
  const form = picker.getByRole('form', { name: 'Expense range' });
  await form.getByLabel('From').fill('2020-03-03');
  await form.getByLabel('To', { exact: true }).fill('2020-03-09');
  await form.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page).toHaveURL(/from=2020-03-03&to=2020-03-09&group=week/);
  await expect(rangeButton(page)).toContainText('Custom range');
  await expect(rangeButton(page)).toContainText('3 Mar – 9 Mar 2020');
  await expect(ranges).toBeHidden();
});

test('on a phone the picker is the width of the page and its ranges are touch sized', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  for (const path of PAGES) {
    await page.goto(path);
    const picker = rangePicker(page);
    const box = (await picker.boundingBox())!;
    const head = (await page.locator('main.page > .page-head').boundingBox())!;
    expect(Math.abs(box.x - head.x), `${path}: left edge`).toBeLessThan(1);
    expect(Math.abs(box.width - head.width), `${path}: width`).toBeLessThan(1);
    // The range and its dates are both read in full, on a line each.
    const dates = rangeButton(page).locator('time');
    expect(
      await dates.evaluate(
        (element) => element.parentElement!.scrollWidth <= element.parentElement!.clientWidth,
      ),
      `${path}: dates cut short`,
    ).toBe(true);

    await openRange(page);
    const ranges = picker.getByRole('navigation', { name: 'Quick ranges' });
    for (const link of await ranges.getByRole('link').all()) {
      expect((await link.boundingBox())!.height, path).toBeGreaterThanOrEqual(44);
    }
    for (const arrow of await picker.locator('.range-step').all()) {
      expect((await arrow.boundingBox())!.width, path).toBeGreaterThanOrEqual(44);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${path}: sideways scroll`,
    ).toBe(true);
  }
});
