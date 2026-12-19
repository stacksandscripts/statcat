import { expect, test } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * A card that runs the width of the page is filled to both of its edges.
 *
 * The stock search sat in the left half of its card at a desk, its field
 * capped at 24rem and its button beside it, with the right half empty. The
 * field now takes the room there is and the button ends the row.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

test('at a desk the stock search runs the width of its card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.goto('/stock');

  const form = page
    .getByRole('search', { name: 'Search stock catalog' })
    .or(page.getByRole('form', { name: 'Search stock catalog' }));
  await expect(form).toBeVisible();
  const at = await form.evaluate((el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const button = el.querySelector('button[type="submit"]')!.getBoundingClientRect();
    const field = el.querySelector('input[type="search"]')!.getBoundingClientRect();
    return {
      inner: rect.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
      width: rect.width,
      button: button.right,
      field: field.width,
    };
  });
  // The button ends the row on the card's inner edge.
  expect(Math.abs(at.button - at.inner)).toBeLessThanOrEqual(1);
  // And the field takes the rest, not a fixed slice of it.
  expect(at.field).toBeGreaterThan(at.width * 0.7);
});
