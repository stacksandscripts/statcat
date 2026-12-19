import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { E2E_PAYEE } from './payee';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL, MEMBER_EMAIL } from './seed-users';

/**
 * Supplier bills (migration 0032): a bill is owed until it is paid, and each
 * payment is an expense on the day the money went out.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

// One worker, in order: paying a supplier settles their oldest bills, so
// another test's open bill to the same supplier must not be in reach.
test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

async function recordBill(page: Page, date: string, amount: string, number: string) {
  await page.goto('/bills');
  await openFinancialForm(page, 'Record a bill');
  const form = page.getByRole('form', { name: 'Record a bill' });
  await form.getByLabel('Dated').fill(date);
  await form.getByLabel('Due').fill(date);
  await form.getByLabel('Amount').fill(amount);
  await form.getByLabel('Bill number').fill(number);
  await form.getByLabel('Category').selectOption({ label: 'Power' });
  await form.getByLabel('Supplier').selectOption({ label: E2E_PAYEE });
  await form.getByRole('button', { name: /^Record bill/ }).click();
  await expect(form.getByRole('status')).toContainText(`Bill of $${amount} from ${E2E_PAYEE}`);
}

function rowOf(page: Page, table: RegExp, number: string) {
  return page.getByRole('table', { name: table }).getByRole('row', { name: new RegExp(number) });
}

test('a supplier is paid down across their bills, oldest first', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const number = `E2E-${date}`;
  await signIn(page, MEMBER_EMAIL);
  await recordBill(page, date, '120.00', number);

  await page.reload();
  const row = rowOf(page, /^Bills still to pay/, number);
  await expect(row).toContainText('$120.00');
  await row.getByRole('link', { name: E2E_PAYEE }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${E2E_PAYEE} · ${number}`);

  const pay = async (amount: string, last = false) => {
    await openFinancialForm(page, 'Pay the bill');
    const form = page.getByRole('form', { name: 'Pay the bill' });
    await form.getByLabel('Paid on').fill(date);
    await form.getByLabel('Amount').fill(amount);
    await form.getByRole('button', { name: /^Record payment/ }).click();
    // The last payment settles the bill, and the page has nothing left to pay.
    // "Paid ·", the bill's state: the form's own "Paid on" is in the heading
    // from the start, and would let the reload below cut the payment off.
    if (last) await expect(page.locator('main .page-head')).toContainText('Paid ·');
    else await expect(form.getByRole('status')).toContainText(`Payment of $${amount}`);
  };
  await pay('45.00');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Bill totals' })).toContainText('$75.00');

  // A second bill from the same supplier, then one payment toward both:
  // the older bill is settled first and the rest goes to the newer.
  const later = farFutureDate('expenses-and-packs');
  await recordBill(page, later, '30.00', `${number}-B`);
  await page.reload();
  await openFinancialForm(page, 'Pay a supplier');
  const toSupplier = page.getByRole('form', { name: 'Pay a supplier' });
  await toSupplier.getByLabel('Supplier').selectOption({ label: `${E2E_PAYEE} · $105.00 owed` });
  await toSupplier.getByLabel('Paid on').fill(later);
  await toSupplier.getByLabel('Amount').fill('85.00');
  await toSupplier.getByRole('button', { name: /^Record payment/ }).click();
  await expect(toSupplier.getByRole('status')).toContainText(`Paid $85.00 to ${E2E_PAYEE}`);
  await page.reload();
  await expect(rowOf(page, /^Bills still to pay/, `${number}-B`)).toContainText('$20.00');
  await expect(
    page.getByRole('table', { name: /^Bills still to pay/ }).getByRole('row', {
      name: new RegExp(`${number} `),
    }),
  ).toHaveCount(0);
  await page.goto(`/expenses?from=${date}&to=${later}&group=day`);
  await expect(page.getByLabel('Expense totals')).toContainText('$130.00');
});

test('a bill is paid off from its own page', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const number = `E2E-OWN-${date}`;
  await signIn(page, MEMBER_EMAIL);
  await recordBill(page, date, '120.00', number);
  await page.reload();
  await rowOf(page, /^Bills still to pay/, number)
    .getByRole('link')
    .click();
  const pay = async (amount: string, last = false) => {
    await openFinancialForm(page, 'Pay the bill');
    const form = page.getByRole('form', { name: 'Pay the bill' });
    await form.getByLabel('Paid on').fill(date);
    await form.getByLabel('Amount').fill(amount);
    await form.getByRole('button', { name: /^Record payment/ }).click();
    // "Paid ·", the bill's state: the form's own "Paid on" is in the heading
    // from the start, and would let the reload below cut the payment off.
    if (last) await expect(page.locator('main .page-head')).toContainText('Paid ·');
    else await expect(form.getByRole('status')).toContainText(`Payment of $${amount}`);
  };
  await pay('45.00');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Bill totals' })).toContainText('$75.00');
  // The amount starts at what is left.
  await openFinancialForm(page, 'Pay the bill');
  await expect(page.getByRole('form', { name: 'Pay the bill' }).getByLabel('Amount')).toHaveValue(
    '75.00',
  );
  await pay('75.00', true);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Bill totals' })).toContainText('$0.00');
  await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('table', { name: /^Payments of this bill/ }).getByRole('row'),
  ).toHaveCount(3);

  // Paid, it leaves the bills to pay, and each payment is an expense that day.
  await page.goto('/bills?show=paid');
  await expect(rowOf(page, /^Bills paid/, number)).toBeVisible();
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await expect(page.getByLabel('Expense totals')).toContainText('$120.00');
});

test('an administrator voids a bill entered by mistake', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const number = `E2E-VOID-${date}`;
  await signIn(page, ADMIN_EMAIL);
  await recordBill(page, date, '9.99', number);
  await page.reload();
  await rowOf(page, /^Bills still to pay/, number)
    .getByRole('link')
    .click();
  await openFinancialForm(page, 'Void the bill');
  const form = page.getByRole('form', { name: 'Void the bill' });
  await form.getByLabel('Reason').fill('Entered twice');
  await form.getByRole('button', { name: 'Void bill' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'voided' })).toContainText(
    'Entered twice',
  );
  await page.goto('/bills');
  await expect(page.getByRole('row', { name: new RegExp(number) })).toHaveCount(0);
});
