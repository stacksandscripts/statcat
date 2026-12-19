import type { Page } from '@playwright/test';
import { FIRST_SHOP } from './global-setup';

/**
 * Answers "Which shop are you at?" on the sign-in shop step or the change-shop
 * form. There is no default, so every sign-in in the suite says where it is.
 */
export async function chooseShop(page: Page, name: string = FIRST_SHOP): Promise<void> {
  await page.getByRole('radio', { name, exact: true }).check();
}

/** Moves the session to another shop the only way there is: the change-shop page. */
export async function changeShop(page: Page, name: string, password: string): Promise<void> {
  await page.goto('/shop');
  await chooseShop(page, name);
  await page.getByLabel('Your password').fill(password);
  await page.getByRole('button', { name: 'Change shop' }).click();
  await page.waitForURL('/');
}

/**
 * Finishes a sign-in whose password was just sent: says which shop it is at,
 * on the step after the password, when the account is asked (it works at more
 * than one shop). An account with one shop goes straight on. Call it after
 * the password, or after the code when the account signs in with two steps.
 */
export async function signInShop(page: Page, name: string = FIRST_SHOP): Promise<void> {
  // The step itself, or somewhere past it: the step's own page may pass the
  // session straight on (a password to change first, say), so its address
  // alone is not proof it will be asked.
  const ignore = () => undefined;
  await Promise.race([
    page.getByRole('heading', { name: 'Choose your shop' }).waitFor().catch(ignore),
    page
      .waitForURL((url) => !['/login', '/login/two-step', '/login/shop'].includes(url.pathname))
      .catch(ignore),
  ]);
  if (new URL(page.url()).pathname !== '/login/shop') return;
  await chooseShop(page, name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => url.pathname !== '/login/shop');
}
