import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Opens a table row's details where a phone folds them away (`RowFold` in
 * components/data-table.tsx). At a desk everything shows and there is nothing
 * to open, so a spec can call it at any width.
 */
export async function openRow(row: Locator) {
  const fold = row.locator('.row-fold');
  if (!(await fold.isVisible())) return;
  const box = fold.getByRole('checkbox');
  if (!(await box.isChecked())) await box.press('Space');
  await expect(box).toBeChecked();
}

/** Follow the intentional opening step without changing any business assertions. */
export async function openFinancialForm(page: Page, name: string) {
  const form = page.getByRole('form', { name, exact: true, includeHidden: true });
  if (await form.isVisible()) return;
  const dialog = form.locator('xpath=ancestor::dialog[1]');
  const row = dialog.locator('xpath=ancestor::tr[1]');
  if ((await row.count()) > 0) await openRow(row);
  await dialog.locator('xpath=preceding-sibling::button[1]').click();
  await expect(form).toBeVisible();
}
export async function confirmFinancialEntry(page: Page) {
  await page.getByRole('button', { name: /^Confirm and save/ }).click();
}
