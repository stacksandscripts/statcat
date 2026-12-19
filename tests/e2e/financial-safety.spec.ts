import { expect, test, type Page } from '@playwright/test';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';
import { farFutureDate } from './dates';

async function signIn(page: Page, email = ADMIN_EMAIL) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

test('new loans require opening, reviewing, and explicitly confirming the entry', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/loans');
  await expect(page.getByRole('form', { name: 'Lend cash', exact: true })).toHaveCount(0);
  const trigger = page.getByRole('button', { name: 'New loan', exact: true });
  await trigger.click();
  const entry = page.getByRole('dialog', { name: 'Lend cash', exact: true });
  await entry.getByLabel('Amount lent').fill('125.00');
  await entry.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(entry.getByLabel('Amount lent')).toHaveValue('125.00');
  await entry.getByRole('button', { name: 'Close', exact: true }).click();

  const buyer = `Review Borrower ${farFutureDate('credit')}`;
  await page.goto('/deferred');
  await page.getByRole('button', { name: 'New credit sale', exact: true }).click();
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add a buyer', exact: true });
  await add.getByLabel('Name').fill(buyer);
  await add.getByRole('button', { name: /^Add buyer/ }).click();
  await expect(add.getByRole('status')).toBeVisible();
  await page.goto('/loans');
  await trigger.click();
  const form = entry.getByRole('form', { name: 'Lend cash', exact: true });
  await form.getByLabel('Borrower').selectOption({ label: buyer });
  await form.getByLabel('Date lent').fill(farFutureDate('credit'));
  await form.getByLabel('Amount lent').fill('125.00');
  let saves = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/loans') saves++;
  });
  await form.getByRole('button', { name: /^Lend cash/ }).click();
  const review = page.locator('dialog.financial-review[open]');
  await expect(review).toBeVisible();
  await expect(review).toContainText(buyer);
  await expect(review).toContainText('$125.00');
  expect(saves).toBe(0);
  await review.getByRole('button', { name: 'Go back and edit', exact: true }).click();
  await expect(form.getByRole('button', { name: /^Lend cash/ })).toBeFocused();
  await expect(form.getByLabel('Amount lent')).toHaveValue('125.00');
  await form.getByLabel('Amount lent').fill('150.00');
  await form.getByRole('button', { name: /^Lend cash/ }).click();
  await expect(review).toContainText('$150.00');
  await review.getByRole('button', { name: /^Confirm and save/ }).click();
  await expect(form.getByRole('status')).toContainText('Loan of $150.00');
  expect(saves).toBe(1);
  await entry.getByRole('button', { name: 'Close', exact: true }).click();
  const row = page
    .getByRole('table', { name: /money still to come back/ })
    .getByRole('row', { name: new RegExp(buyer) });
  await expect(row.getByRole('textbox')).toHaveCount(0);
  await row.getByRole('button', { name: 'Record repayment', exact: true }).click();
  const repayment = page.getByRole('form', {
    name: `Record a repayment from ${buyer}`,
    exact: true,
  });
  await repayment.getByLabel(`Repayment amount from ${buyer}`).fill('20.00');
  await repayment.getByRole('button', { name: /^Record repayment/ }).click();
  await expect(review).toContainText('$20.00');
  expect(saves).toBe(1);
  await review.press('Escape');
  await expect(repayment.getByLabel(`Repayment amount from ${buyer}`)).toHaveValue('20.00');
});

test('credit is read-only until a member deliberately opens an entry', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/deferred');
  await expect(page.getByRole('form', { name: 'Record a credit sale', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'New credit sale', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record a credit sale', exact: true });
  await dialog.getByLabel('Unit price', { exact: true }).fill('12.50');
  await dialog.press('Escape');
  await expect(page.getByRole('button', { name: 'New credit sale', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'New credit sale', exact: true }).click();
  await expect(dialog.getByLabel('Unit price', { exact: true })).toHaveValue('12.50');
});
