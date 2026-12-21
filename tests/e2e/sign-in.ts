import type { Page } from '@playwright/test';
import { signInShop } from './shop-choice';

/**
 * Signs one of the suite's seeded accounts in, as far as the home page.
 *
 * Every spec once carried its own copy of these lines, and the copies had
 * drifted in how they waited for the page after. This is the one copy; a spec
 * that always signs the same account in wraps it in a line of its own.
 *
 * The password is the one the global setup generated for this run. `shop`
 * answers "Which shop are you at?" for an account that is asked; left out, it
 * is the first shop. A sign-in that is not meant to reach the home page (a
 * wrong password, a password to change first, an account of the test's own)
 * stays in its spec.
 */
export async function signIn(page: Page, email: string, shop?: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signInShop(page, shop);
  await page.waitForURL('/');
}
