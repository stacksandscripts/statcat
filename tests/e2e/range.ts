import { expect, type Locator, type Page } from '@playwright/test';

/** The range picker (components/range-picker.tsx), the same on every page. */
export const rangePicker = (page: Page): Locator => page.getByRole('group', { name: 'Date range' });

/** The picker's button: the range in words, which opens the panel. */
export const rangeButton = (page: Page): Locator => rangePicker(page).locator('summary');

/**
 * Opens the picker's panel, where the quick ranges and the exact dates are.
 * They are not on the page until it is open, so a spec that chooses a range
 * or reads the dates calls this first.
 */
export async function openRange(page: Page): Promise<Locator> {
  const picker = rangePicker(page);
  const ranges = picker.getByRole('navigation', { name: 'Quick ranges' });
  if (!(await ranges.isVisible())) await rangeButton(page).click();
  await expect(ranges).toBeVisible();
  return picker;
}
