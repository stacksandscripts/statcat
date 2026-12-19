import { expect, test, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

/**
 * The accessibility review before launch (WCAG 2.1 AA), in the browser. The
 * stylesheet and source rules are in tests/unit/accessibility.test.ts.
 */

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

/** The colour a token resolves to on this page, as the browser writes it. */
function tokenColour(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

test('a refused entry in a dialog is red, tied to its field, and keeps focus on it', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record an expense' });
  const form = dialog.getByRole('form', { name: 'Record an expense' });
  const amount = form.getByLabel('Amount');
  await amount.fill('12.345');
  // Past the browser's own checks, so the server's refusal is what is shown.
  await form.evaluate((element) => ((element as HTMLFormElement).noValidate = true));
  await form.getByRole('button', { name: /^Record expense at/ }).click();

  const message = form.getByText('Enter an amount with at most two decimal places.');
  await expect(message).toBeVisible();
  // Red like every other refusal: the page head's grey subtitle rule once
  // reached into the dialog and made it look like a hint.
  await expect(message).toHaveCSS('color', await tokenColour(page, '--critical'));
  // Tied to the field, so a screen reader reads it with the field.
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toHaveAccessibleDescription(/at most two decimal places/);
  // And focus waits there, inside the dialog, rather than on the page behind.
  await expect(amount).toBeFocused();
  await expect(dialog).toBeVisible();

  // Fixed, the field is no longer marked.
  await amount.fill('12.34');
  await form.getByRole('button', { name: /^Record expense at/ }).click();
  await expect(message).toBeHidden();
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  // Refused again (no category yet): focus is still somewhere in the dialog.
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
});

test('every page part is inside a landmark, and the account pages have a main', async ({
  page,
}) => {
  await signIn(page);
  for (const path of ['/', '/account/password', '/account/security']) {
    await page.goto(path);
    await expect(page.getByRole('main'), path).toHaveCount(1);
    await expect(page.getByRole('banner'), path).toHaveCount(1);
    await expect(page.getByRole('banner').getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('button', { name: 'Sign out' })).toBeVisible();
  }
});

test('Days and a single day have titles of their own', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveTitle(/^Days — /);
  await page.getByRole('link', { name: 'Record today' }).click();
  await expect(page).toHaveURL(/\/days\/\d{4}-\d{2}-\d{2}$/);
  await expect(page).toHaveTitle(/^\w{3} \d{1,2} \w{3} \d{4} — /);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('Escape closes the menu straight after it is opened', async ({ page }) => {
    await signIn(page);
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    // Focus is still on the button: Escape used to be heard only in the menu.
    await expect(menu).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
  });

  test('a box on a choice card answers a tap anywhere on the card', async ({ page }) => {
    await signIn(page);
    await page.goto('/users');
    await page.getByRole('button', { name: 'Add account', exact: true }).click();
    const form = page.getByRole('form', { name: 'Add an account' });
    // "Every shop", the first card of the account's shops.
    const card = form.locator('.feature-choice').first();
    const box = card.locator('input[type="checkbox"]').first();
    const before = await box.isChecked();
    const where = (await card.boundingBox())!;
    expect(where.height).toBeGreaterThanOrEqual(44);
    // Near the card's right edge, well away from the box and its words.
    await page.mouse.click(where.x + where.width - 8, where.y + where.height / 2);
    await expect(box).toBeChecked({ checked: !before });
    // Nothing is saved until the form is sent; put it back all the same.
    await page.mouse.click(where.x + where.width - 8, where.y + where.height / 2);
    await expect(box).toBeChecked({ checked: before });
  });

  test('the range picker and header controls are a full finger high', async ({ page }) => {
    await signIn(page);
    await page.goto('/expenses');
    for (const control of [
      page.locator('.range-trigger').first(),
      page.locator('.range-step').first(),
      page.locator('.rail .brand'),
    ]) {
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  });
});
