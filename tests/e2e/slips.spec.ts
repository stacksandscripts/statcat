import { expect, test, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * A table on a phone is a list of slips, and every card keeps one inner edge.
 *
 * Tables used to restack as label and value pairs on a phone, a form rather
 * than a ledger, and what a card held started 8px to the left of the card's
 * own heading (6px at a desk). Both are measured here on the Accounts page,
 * whose table always has rows: the seeded accounts themselves.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function openAccounts(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.goto('/users');
  await expect(page.getByRole('heading', { name: 'Who has access' })).toBeVisible();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
}

/** Where the first row's cells and the panel's heading sit. */
function measure(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector('.table-wrap:has(table)')!;
    const row = wrap.querySelector('tbody tr')!;
    const box = (selector: string) => {
      const cell = row.querySelector<HTMLElement>(selector)!;
      const rect = cell.getBoundingClientRect();
      const style = getComputedStyle(cell);
      return {
        left: rect.left + parseFloat(style.paddingLeft),
        right: rect.right - parseFloat(style.paddingRight),
        top: rect.top,
        bottom: rect.bottom,
      };
    };
    const rowStyle = getComputedStyle(row);
    return {
      heading: wrap.querySelector('h2')!.getBoundingClientRect().left,
      rowRight: row.getBoundingClientRect().right - parseFloat(rowStyle.paddingRight),
      name: box('td.cell-lead'),
      role: box("td[data-label='Role']"),
      state: box("td[data-label='State']"),
    };
  });
}

test('on a phone an account is a slip: its role above its name, its state opposite', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAccounts(page);
  const at = await measure(page);

  // One inner edge: the name starts where the panel's heading does.
  expect(Math.abs(at.name.left - at.heading)).toBeLessThanOrEqual(1);
  expect(Math.abs(at.role.left - at.heading)).toBeLessThanOrEqual(1);
  // The role is the eyebrow over the name, not a labelled line under it.
  expect(at.role.bottom).toBeLessThanOrEqual(at.name.top + 1);
  // The state sits on the eyebrow's line, against the slip's right edge.
  expect(at.state.top).toBeLessThan(at.name.top);
  expect(Math.abs(at.state.right - at.rowRight)).toBeLessThanOrEqual(1);
});

test('at a desk a row starts on the same edge as its panel heading', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openAccounts(page);
  const at = await measure(page);
  expect(Math.abs(at.name.left - at.heading)).toBeLessThanOrEqual(1);
});

test('on a phone a dialog opened from a page heading keeps its Close button in reach', async ({
  page,
}) => {
  // The heading's buttons keep their labels on one line; a dialog written
  // inside one must not inherit that, or its heading runs off the screen and
  // takes Close with it.
  await page.setViewportSize({ width: 390, height: 844 });
  await openAccounts(page);
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record an expense' });
  await expect(dialog).toBeVisible();
  // Measured as the rule, not as an overflow: whether the heading runs off
  // depends on how long the business's name is.
  expect(await dialog.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('normal');
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  const outer = (await dialog.boundingBox())!;
  const inner = (await close.boundingBox())!;
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
});
