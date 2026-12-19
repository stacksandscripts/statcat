import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { E2E_PAYEE } from './payee';

/**
 * Every expense other than salary names who it was paid to, chosen from the
 * payees tagged for its category (migration 0033). Unlike salary, anyone who
 * sees expenses sees who they paid.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

async function addPayee(page: Page, name: string, categories: string[]): Promise<void> {
  await page.goto('/reference?kind=payee');
  await openFinancialForm(page, 'Add a payee');
  const form = page.getByRole('form', { name: 'Add a payee' });
  await form.getByLabel('Name').fill(name);
  for (const category of categories) await form.getByLabel(category, { exact: true }).check();
  await form.getByRole('button', { name: 'Add payee' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added.' })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add payee', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
}

test('a member records who an expense paid, from the payees for its category', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const landlord = `Landlord ${date}`;
  await signIn(page, MEMBER_EMAIL);
  await addPayee(page, landlord, ['Premises']);
  await expect(
    page
      .getByRole('table', { name: /Every payee/ })
      .getByRole('row', { name: new RegExp(landlord) }),
  ).toContainText('Premises');

  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  const paidTo = form.getByLabel('Paid to');
  // Offered only under the categories it is paid under.
  await form.getByLabel('Category').selectOption({ label: 'Supplies' });
  await expect(paidTo.getByRole('option', { name: landlord })).toHaveCount(0);
  await expect(paidTo.getByRole('option', { name: E2E_PAYEE })).toHaveCount(1);
  await form.getByLabel('Category').selectOption({ label: 'Premises' });
  await expect(paidTo).toHaveAttribute('required', '');

  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill('900.00');
  await paidTo.selectOption({ label: landlord });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toContainText('Expense of $900.00 (Premises)');

  await page.reload();
  await expect(
    page
      .getByRole('table', { name: /Individual expense entries/ })
      .getByRole('row', { name: /Premises/ }),
  ).toContainText(landlord);
  await expect(
    page
      .getByRole('table', { name: /paid to each payee/ })
      .getByRole('row', { name: new RegExp(landlord) }),
  ).toContainText('$900.00');

  await page.goto(`/days/${date}`);
  await expect(
    page
      .getByRole('table', { name: /^Expenses recorded for / })
      .getByRole('row', { name: /Premises/ }),
  ).toContainText(landlord);
});

test('a payee’s categories can be changed on its list', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const driver = `Driver ${date}`;
  await signIn(page, MEMBER_EMAIL);
  await addPayee(page, driver, ['Fuel']);

  await page.getByRole('link', { name: driver, exact: true }).click();
  const tags = page.getByRole('form', { name: `Categories for ${driver}` });
  await tags.getByLabel('Delivery', { exact: true }).check();
  await tags.getByRole('button', { name: 'Save categories' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to list' }).click();
  await expect(page).toHaveURL('/reference?kind=payee');
  await page.reload();
  const listed = page
    .getByRole('table', { name: /Every payee/ })
    .getByRole('row', { name: new RegExp(driver) });
  // In the categories' own order, which the list lets anyone change.
  await expect(listed).toContainText('Fuel');
  await expect(listed).toContainText('Delivery');
});

test('an administrator corrects who an expense paid', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const farm = `Farm ${date}`;
  await signIn(page, ADMIN_EMAIL);
  await addPayee(page, farm, ['Supplies']);

  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  const form = page.getByRole('form', { name: 'Add an expense' });
  await form.getByLabel('Amount').fill('75.00');
  await form.getByLabel('Category').selectOption({ label: 'Supplies' });
  await form.getByLabel('Paid to').selectOption({ label: E2E_PAYEE });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  const row = page
    .getByRole('table', { name: /^Expenses recorded for / })
    .getByRole('row', { name: /Supplies/ });
  await expect(row).toContainText(E2E_PAYEE);

  await row.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const correct = page.getByRole('form', { name: 'Correct this entry' });
  await correct
    .getByLabel('Paid to (other expenses)')
    .selectOption({ label: `${farm} (Supplies)` });
  await correct.getByLabel('Reason for the correction').fill('Paid the farm');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();

  await expect(page).toHaveURL(`/days/${date}?done=corrected&entry=expense`);
  await expect(row).toContainText(farm);
});

test('expense corrections show only the recipient for the selected category', async ({ page }) => {
  // The owner's correction has who a salary paid and who anything else paid.
  // In the three-column layout the second sat alone in its narrowest column.
  const date = farFutureDate('expenses-and-packs');
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  const form = page.getByRole('form', { name: 'Add an expense' });
  await form.getByLabel('Amount').fill('12.00');
  await form.getByLabel('Category').selectOption({ label: 'Packaging' });
  await form.getByLabel('Paid to').selectOption({ label: E2E_PAYEE });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  const row = page
    .getByRole('table', { name: /^Expenses recorded for / })
    .getByRole('row', { name: /Packaging/ });
  await row.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();

  const correct = page.getByRole('form', { name: 'Correct this entry' });
  await expect(correct.getByLabel('Paid to (salary only)')).toHaveCount(0);
  await expect(correct.getByLabel('Paid to (other expenses)')).toBeVisible();
  await correct.getByLabel('Category').selectOption({ label: 'Salary' });
  await expect(correct.getByLabel('Paid to (salary only)')).toBeVisible();
  await expect(correct.getByLabel('Paid to (other expenses)')).toHaveCount(0);
  await expect(correct.locator('input[name="payeeId"]')).toHaveValue('');
  await correct.getByLabel('Category').selectOption({ label: 'Packaging' });
  await expect(correct.getByLabel('Paid to (salary only)')).toHaveCount(0);
  await expect(correct.getByLabel('Paid to (other expenses)')).toBeVisible();
});

test('expense notes use a full row above the save action', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, MEMBER_EMAIL);
  const date = farFutureDate('expenses-and-packs');
  await page.goto(`/expenses?from=${date}&to=${date}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Amount').fill('125.00');
  await form.getByLabel('Notes').fill('Keep this draft while choosing the payee');
  const notes = (await form.getByLabel('Notes').boundingBox())!;
  const outer = (await form.boundingBox())!;
  expect(notes.width).toBeGreaterThan(outer.width - 2);
  const save = (await form.getByRole('button', { name: /^Record expense/ }).boundingBox())!;
  expect(save.y).toBeGreaterThan(notes.y + notes.height);

  for (const width of [800, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const input = (await form.getByLabel('Category').boundingBox())!;
    expect(input.height).toBeGreaterThanOrEqual(44);
    expect(input.x + input.width).toBeLessThanOrEqual(width);
  }
  await page.getByRole('dialog', { name: 'Record an expense' }).press('Escape');
  const shortcut = page.getByRole('button', { name: 'Record expense', exact: true });
  await expect(shortcut).toBeInViewport();
  await shortcut.click();
  await expect(page.getByRole('heading', { name: 'Record an expense', exact: true })).toBeFocused();
  await expect(form.getByLabel('Notes')).toHaveValue('Keep this draft while choosing the payee');
});

test('tablet expense entries show a long payee name whole, on its own line', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const payee = `North Coast Property Management ${date}`;
  await signIn(page, MEMBER_EMAIL);
  await addPayee(page, payee, ['Premises']);
  await page.goto(`/expenses?from=${date}&to=${date}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill('350.00');
  await form.getByLabel('Category').selectOption({ label: 'Premises' });
  await form.getByLabel('Paid to').selectOption({ label: payee });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toBeVisible();
  await page.reload();
  await page.setViewportSize({ width: 800, height: 1000 });
  const row = page
    .getByRole('table', { name: /Individual expense entries/ })
    .getByRole('row', { name: new RegExp(payee) });
  const recipient = row.getByText(payee, { exact: true });
  const amount = row.getByText('$350.00', { exact: true });
  // The row is a slip at this width: the amount opposite the entry's name, and
  // the payee whole on the quiet line under them, inside the row.
  const rowBox = (await row.boundingBox())!;
  const recipientBox = (await recipient.boundingBox())!;
  expect((await amount.boundingBox())!.y).toBeLessThan(recipientBox.y);
  expect(recipientBox.x).toBeGreaterThanOrEqual(rowBox.x);
  expect(recipientBox.x + recipientBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
  expect(await recipient.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
