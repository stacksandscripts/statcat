import { expect, type Page } from '@playwright/test';

/** Follow the intentional opening step without changing any business assertions. */
export async function openFinancialForm(page: Page, name: string) {
  const form = page.getByRole('form', { name, exact: true, includeHidden: true });
  if (await form.isVisible()) return;
  const dialog = form.locator('xpath=ancestor::dialog[1]');
  await dialog.locator('xpath=preceding-sibling::button[1]').click();
  await expect(form).toBeVisible();
}
export async function confirmFinancialEntry(page: Page) {
  await page.getByRole('button', { name: /^Confirm and save/ }).click();
}
