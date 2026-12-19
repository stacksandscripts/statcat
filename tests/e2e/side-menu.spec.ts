import { expect, test, type Page } from '@playwright/test';
import { FIRST_SHOP } from './global-setup';
import { MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * The side menu, redrawn (2026-12-19): the shop beside the business's name,
 * one tap from changing it, on a phone as on a desk; a card for yesterday; section
 * names in small mono capitals; the person signed in at the foot.
 *
 * What the counts and the card add up is proved in
 * tests/integration/rail-summary.test.ts; this is where each sits and opens.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email = OWNER_EMAIL): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

const banner = (page: Page) => page.getByRole('banner');
const shopTag = (page: Page) => banner(page).getByRole('region', { name: 'Current shop' });
// Not a landmark of its own: named for a day, it answered getByLabel searches.
const card = (page: Page) => banner(page).locator('.rail-day');

test('on a desk the shop sits under the name, then the card, then the links', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);

  const brand = (await banner(page).locator('.brand').boundingBox())!;
  const tag = (await shopTag(page).boundingBox())!;
  const box = (await card(page).boundingBox())!;
  const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
  expect(tag.y).toBeGreaterThanOrEqual(brand.y + brand.height - 1);
  expect(box.y).toBeGreaterThan(tag.y + tag.height - 1);
  expect(nav.y).toBeGreaterThan(box.y + box.height - 1);

  // One tap from changing shop.
  await expect(shopTag(page).getByRole('link', { name: /Change shop/ })).toHaveAttribute(
    'href',
    '/shop',
  );
  await expect(shopTag(page)).toContainText(FIRST_SHOP);

  // Section names in the menu's mono face.
  const face = await page
    .locator('.rail .rail-section', { hasText: 'Trade' })
    .evaluate((el) => getComputedStyle(el).fontFamily);
  expect(face).toMatch(/^"?Geist Mono/);

  // Who is signed in, and signing out, at the foot.
  const foot = banner(page).locator('.rail-foot');
  await expect(foot.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect((await foot.boundingBox())!.y).toBeGreaterThan(nav.y);
});

test('the card shows yesterday, and opens its page and its till check', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await expect(card(page).getByRole('heading', { name: 'Yesterday' })).toBeVisible();
  // The day before the one the menu's Record today opens.
  const today = await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Record today' })
    .getAttribute('href');
  expect(today).toMatch(/^\/days\/\d{4}-\d{2}-\d{2}$/);
  const before = new Date(`${today!.slice('/days/'.length)}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const day = `/days/${before.toISOString().slice(0, 10)}`;
  await expect(card(page).getByRole('link', { name: /^Taken yesterday/ })).toHaveAttribute(
    'href',
    day,
  );
  const till = card(page).getByRole('link', { name: /^Till (checked|not checked)$/ });
  await expect(till).toHaveAttribute('href', `${day}#till-check`);
  await till.click();
  await expect(page).toHaveURL(new RegExp(`${day}#till-check$`));
  await expect(page.getByRole('heading', { name: 'Till check' })).toBeVisible();
});

test('Sign out says so in words, on a desk and on a phone', async ({ page }) => {
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await signIn(page);
    if (viewport.width < 960) await page.getByRole('button', { name: 'Menu' }).click();
    const button = banner(page).getByRole('button', { name: 'Sign out' });
    await expect(button).toBeVisible();
    // The words are drawn, not only read out.
    const words = await button.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].some((rect) => rect.width > 30);
    });
    expect(words, `${viewport.width}px`).toBe(true);
    await expect(button.locator('.visually-hidden')).toHaveCount(0);
    await button.click();
    await expect(page).toHaveURL(/\/login/);
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the shop is in the one-row header, with the menu closed', async ({ page }) => {
    await signIn(page);
    const menu = page.getByRole('button', { name: 'Menu' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(shopTag(page)).toBeVisible();
    await expect(shopTag(page)).toContainText(FIRST_SHOP);

    // One row: the name, the shop and the button share a line.
    const tag = (await shopTag(page).boundingBox())!;
    const button = (await menu.boundingBox())!;
    expect(Math.abs(tag.y + tag.height / 2 - (button.y + button.height / 2))).toBeLessThan(2);
    expect(tag.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    // Nothing runs past the screen's edge.
    expect(button.x + button.width).toBeLessThanOrEqual(390);

    // The card waits in the menu, above the links.
    await expect(card(page)).toBeHidden();
    await menu.click();
    await expect(card(page)).toBeVisible();
    const box = (await card(page).boundingBox())!;
    const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(nav.y + 1);
  });
});

test('a member sees the card but no count from the owner’s pages', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, MEMBER_EMAIL);
  await expect(card(page)).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'AI access' })).toHaveCount(0);
  // Nor a count for them on the folded Admin line, if it has one.
  await expect(nav.locator('.rail-group > summary .nav-count')).toHaveCount(0);
});
