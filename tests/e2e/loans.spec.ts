import { openFinancialForm, confirmFinancialEntry } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { FIRST_SHOP } from './global-setup';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';

/**
 * Cash loans, through the browser: lent from the shop's own funds by an
 * administrator, paid back with or without interest, and written off when it
 * will not be. Members neither see nor reach the page.
 *
 * The loans are dated in the credit block. Repayments and a write-off are
 * dated today, as they are at the shop, and the global setup sweeps them with
 * the far-future loans they belong to.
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

/** Borrowers are on the same list as credit buyers, which is kept on Credit. */
async function addBorrower(page: Page, name: string): Promise<void> {
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: /^Add buyer/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Record a credit sale', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
}

async function lend(
  page: Page,
  borrower: string,
  day: string,
  amount: string,
  interest = '',
): Promise<void> {
  await openFinancialForm(page, 'Lend cash');
  const form = page.getByRole('form', { name: 'Lend cash' });
  await form.getByLabel('Borrower').selectOption({ label: borrower });
  await form.getByLabel('Date lent').fill(day);
  await form.getByLabel('Amount lent').fill(amount);
  await form.getByLabel('Interest').fill(interest);
  await form.getByRole('button', { name: /^Lend cash/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toHaveText(
    `Loan of $${amount} to ${borrower} saved to ${FIRST_SHOP}.`,
  );
  await page
    .getByRole('dialog', { name: 'Lend cash', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
}

function openLoan(page: Page, borrower: string) {
  return page
    .getByRole('table', { name: /money still to come back/i })
    .getByRole('row', { name: new RegExp(borrower) });
}

test('a loan paid back with interest shows what was interest', async ({ page }) => {
  const day = farFutureDate('credit');
  const borrower = `Lender Test ${day}`;
  await signIn(page, ADMIN_EMAIL);
  await addBorrower(page, borrower);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Loans' }).click();
  await expect(page).toHaveURL('/loans');
  await lend(page, borrower, day, '500.00', '50.00');

  const row = openLoan(page, borrower);
  await expect(row).toContainText('$500.00 + $50.00 interest');
  await expect(row).toContainText('$550.00');

  await openFinancialForm(page, `Record a repayment from ${borrower}`);
  const repay = page.getByRole('form', { name: `Record a repayment from ${borrower}` });
  await repay.getByLabel(`Repayment amount from ${borrower}`).fill('530');
  await repay.getByRole('button', { name: /^Record repayment/ }).click();
  await confirmFinancialEntry(page);
  await expect(repay.getByRole('status')).toHaveText(
    `Repayment of $530.00 from ${borrower} saved to ${FIRST_SHOP}.`,
  );

  // $500 of it brought the principal back; $30 was interest.
  await page.reload();
  const repayment = page
    .getByRole('table', { name: /latest repayments/i })
    .getByRole('row', { name: new RegExp(borrower) });
  await expect(repayment).toContainText('$530.00');
  await expect(repayment).toContainText('$30.00');
  await expect(openLoan(page, borrower)).toContainText('$20.00');

  // Too much is refused, and says why.
  await openFinancialForm(page, `Record a repayment from ${borrower}`);
  const again = page.getByRole('form', { name: `Record a repayment from ${borrower}` });
  await again.getByLabel(`Repayment amount from ${borrower}`).fill('25');
  await again.getByRole('button', { name: /^Record repayment/ }).click();
  await confirmFinancialEntry(page);
  await expect(again.getByRole('alert')).toContainText('more than is still owed on this loan');
});

test('loan terms and repayment controls fit a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const day = farFutureDate('credit');
  const borrower = `Mobile Loan ${day}`;
  await signIn(page, ADMIN_EMAIL);
  await addBorrower(page, borrower);
  await page.goto('/loans');
  await lend(page, borrower, day, '500.00', '50.00');

  const row = openLoan(page, borrower);
  const terms = row.getByText('$500.00 + $50.00 interest', { exact: true });
  await expect(terms).toBeVisible();
  expect.soft(await terms.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect
    .soft(
      await row.evaluate((el) => {
        const scroller = el.closest('.table-scroll')!;
        return scroller.scrollWidth - scroller.clientWidth;
      }),
    )
    .toBeLessThanOrEqual(1);

  await openFinancialForm(page, `Record a repayment from ${borrower}`);
  const repayment = row.getByRole('form', { name: `Record a repayment from ${borrower}` });
  const amount = repayment.getByLabel(`Repayment amount from ${borrower}`);
  const submit = repayment.getByRole('button', { name: /^Record repayment/ });
  await expect(repayment.getByText('Payment date', { exact: true })).toBeVisible();
  await expect(repayment.locator('label')).toHaveText('Repayment amount');
  await expect(amount).toHaveValue('');
  await expect(amount).not.toHaveAttribute('placeholder', '$550.00');
  const input = (await amount.boundingBox())!;
  const button = (await submit.boundingBox())!;
  expect(button.y).toBeGreaterThan(input.y);
  expect(button.width).toBe(input.width);
});

test('writing off a loan books what never came back as a bad debt', async ({ page }) => {
  const day = farFutureDate('credit');
  const borrower = `Gone Away ${day}`;
  await signIn(page, ADMIN_EMAIL);
  await addBorrower(page, borrower);
  await page.goto('/loans');
  await lend(page, borrower, day, '200.00');

  await openFinancialForm(page, `Record a repayment from ${borrower}`);
  const repay = page.getByRole('form', { name: `Record a repayment from ${borrower}` });
  await repay.getByLabel(`Repayment amount from ${borrower}`).fill('50');
  await repay.getByRole('button', { name: /^Record repayment/ }).click();
  await confirmFinancialEntry(page);
  await expect(repay.getByRole('status')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('form', { name: `Write off the loan to ${borrower}` })).toBeHidden();
  await openFinancialForm(page, `Write off the loan to ${borrower}`);
  const writeOff = page.getByRole('form', { name: `Write off the loan to ${borrower}` });
  await expect(writeOff).toContainText('$150.00 of the amount lent has not come back');
  await writeOff.getByLabel(`Reason for writing off the loan to ${borrower}`).fill('Moved away');
  await writeOff.getByRole('button', { name: 'Write off' }).click();
  await confirmFinancialEntry(page);
  await expect(writeOff).toBeHidden();

  await expect(openLoan(page, borrower)).toHaveCount(0);
  const closed = page
    .getByRole('table', { name: /paid back in full or given up on/i })
    .getByRole('row', { name: new RegExp(borrower) });
  await expect(closed).toContainText('$150.00');
  await expect(closed).toContainText('Written off: Moved away');
});

test('a member neither sees nor reaches the loans', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Credit' })).toBeAttached();
  await expect(nav.getByRole('link', { name: 'Loans' })).toHaveCount(0);

  const response = await page.goto('/loans');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
});

test('a loan is corrected on its own page and comes back to Loans', async ({ page }) => {
  const day = farFutureDate('credit');
  const borrower = `Corrected Loan ${day}`;
  await signIn(page, ADMIN_EMAIL);
  await addBorrower(page, borrower);
  await page.goto('/loans');
  await lend(page, borrower, day, '100.00');

  await page.reload();
  const row = openLoan(page, borrower);
  await row.getByRole('button', { name: 'Manage loan', exact: true }).click();
  await row.getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const correct = page.getByRole('form', { name: 'Correct this entry' });
  await correct.getByLabel('Interest').fill('15.00');
  await correct.getByLabel('Reason for the correction').fill('Interest agreed later');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();

  await expect(page).toHaveURL('/loans?done=corrected&entry=cash-loan');
  await expect(page.getByRole('status').filter({ hasText: 'Cash loan corrected' })).toContainText(
    `at ${FIRST_SHOP}`,
  );
  await expect(openLoan(page, borrower)).toContainText('$100.00 + $15.00 interest');
});

test('at desktop width a loan row keeps its link and date each on one line', async ({ page }) => {
  // "Correct or void" broke mid-word in a narrow column ("Corre / ct or void"),
  // and the date split from its age, here and on Credit.
  const day = farFutureDate('credit');
  const borrower = `One Line ${day}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await addBorrower(page, borrower);
  await page.goto('/loans');
  await lend(page, borrower, day, '100.00');
  await page.reload();

  const row = openLoan(page, borrower);
  const date = row.locator('.nowrap').first();
  const dateLineHeight = await date.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect((await date.boundingBox())!.height).toBeLessThan(dateLineHeight * 1.5);
  await row.getByRole('button', { name: 'Manage loan', exact: true }).click();
  const link = row.getByRole('link', { name: 'Correct or void' });
  const linkLineHeight = await link.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect((await link.boundingBox())!.height).toBeLessThan(linkLineHeight * 1.5);
});
