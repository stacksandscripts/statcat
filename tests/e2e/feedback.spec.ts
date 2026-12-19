import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { FIRST_SHOP } from './global-setup';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { choosePayee } from './payee';
import { chooseProduct, chooseSize, E2E_PRODUCT_LABEL } from './product';

/**
 * Saying what happened.
 *
 * A save used to confirm only "Saved to North.", which does not answer "did my
 * last one go in?", and the message stayed beside the next entry while it was
 * still being typed. A tap on the navigation showed nothing until the next
 * page arrived, which on a phone over Tailscale got a second tap.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

/** Holds back the server's answer for a page, so its pending state can be seen. */
async function slow(page: Page, path: string): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      await held;
      await route.continue();
    },
  );
  return release;
}

test('a save says what it saved, and the message goes once the next is typed', async ({ page }) => {
  const day = farFutureDate('expenses-and-packs');
  await signIn(page);
  await page.goto(`/days/${day}`);

  await openFinancialForm(page, 'Add an expense');
  const expense = page.getByRole('form', { name: 'Add an expense' });
  await expense.getByLabel('Amount').fill('42.10');
  await expense.getByLabel('Category').selectOption({ label: 'Premises' });
  await choosePayee(expense);
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(expense.getByRole('status')).toHaveText(
    `Expense of $42.10 (Premises) saved to ${FIRST_SHOP}.`,
  );

  // Typing the next one clears it, so it never sits beside an unsaved entry.
  await expense.getByLabel('Amount').fill('1');
  await expect(expense.getByRole('status')).toHaveCount(0);

  await page
    .getByRole('dialog', { name: 'Add an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await openFinancialForm(page, 'Add a product sale');
  const sale = page.getByRole('form', { name: 'Add a product sale' });
  await chooseProduct(sale);
  await chooseSize(sale, 'QP');
  await sale.getByLabel('Quantity').fill('2');
  await sale.getByLabel('Unit price').fill('35.00');
  await sale.getByRole('button', { name: /^Record sale/ }).click();
  await expect(sale.getByRole('status')).toHaveText(
    `Sale of 2 × QP ${E2E_PRODUCT_LABEL} at $35.00 each saved to ${FIRST_SHOP}.`,
  );
});

test('a tapped navigation link shows its page is on its way', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  const release = await slow(page, '/reports');

  const link = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Reports' });
  await link.click();
  await expect(link.locator('.nav-pending')).toHaveAttribute('data-pending', 'true');

  release();
  await expect(page).toHaveURL(/\/reports/);
  await expect(link.locator('.nav-pending')).not.toHaveAttribute('data-pending', 'true');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the menu stays open on the tapped link until its page arrives', async ({ page }) => {
    await signIn(page);
    const release = await slow(page, '/reports');
    const nav = page.getByRole('navigation', { name: 'Main' });

    await page.getByRole('button', { name: 'Menu' }).click();
    const link = nav.getByRole('link', { name: 'Reports' });
    await link.click();
    await expect(link.locator('.nav-pending')).toHaveAttribute('data-pending', 'true');
    await expect(nav).toBeVisible();

    release();
    await expect(page).toHaveURL(/\/reports/);
    await expect(nav).toBeHidden();
  });

  test('a link to the page already open closes the menu at once', async ({ page }) => {
    await signIn(page);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await page.getByRole('button', { name: 'Menu' }).click();
    await nav.getByRole('link', { name: 'Days' }).click();
    await expect(nav).toBeHidden();
  });
});
