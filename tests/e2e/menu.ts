import type { Page } from '@playwright/test';

/**
 * Opens the menu's Admin section, which stays folded until it is wanted or
 * the page open is one of its own (components/rail-group.tsx).
 */
export async function openAdminMenu(page: Page): Promise<void> {
  const group = page.getByRole('navigation', { name: 'Main' }).locator('details.rail-group');
  if ((await group.getAttribute('open')) === null) await group.locator('summary').click();
}
