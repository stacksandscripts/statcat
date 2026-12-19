import { openFinancialForm, confirmFinancialEntry } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { chooseProduct, chooseSize } from './product';

/**
 * The credit ledger, end to end.
 *
 * The behaviour worth proving through the browser is the one that makes this
 * feature different from a product sale: handing goods over records a debt and
 * no revenue, and the revenue appears only when a payment does.
 */

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

// Its own far-future window, so a run never collides with a previous one.
const RUN = Date.now() % 900;
let counter = 0;
function nextDate(): string {
  counter += 1;
  return farFutureDate('credit');
}

/**
 * Puts a buyer on the list and waits for the sale form to offer them.
 *
 * A buyer is chosen now rather than typed, so the list has to have them first —
 * the same order the shop follows. The wait matters: the select is repopulated
 * by a server re-render, which is not finished the instant the button is
 * clicked.
 */
async function addBuyerNamed(page: Page, name: string): Promise<void> {
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  const add = dialog.getByRole('form', { name: 'Add a buyer' });
  await add.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(
    page.getByRole('form', { name: 'Record a credit sale' }).getByLabel('Buyer'),
  ).toContainText(name);
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

test('buyer creation is optional and cancelling preserves the credit sale draft', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  const sale = page.getByRole('form', { name: 'Record a credit sale' });
  await expect(sale.getByLabel('Buyer', { exact: true })).toHaveValue('');
  await expect(page.getByRole('form', { name: 'Add a buyer' })).toHaveCount(0);
  await sale.getByLabel('Unit price', { exact: true }).fill('12.50');

  const trigger = sale.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByLabel('Name', { exact: true }).fill('Unsaved buyer');
  await dialog.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(sale.getByLabel('Unit price', { exact: true })).toHaveValue('12.50');
  await expect(sale.getByLabel('Buyer', { exact: true })).toHaveValue('');
  await trigger.click();
  await expect(page.getByRole('dialog').getByLabel('Name', { exact: true })).toHaveValue('');
  await page
    .getByRole('dialog', { name: 'Add a buyer', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
});

test('a credit sale is a debt, and payment turns it into revenue', async ({ page }) => {
  const outDate = nextDate();
  const buyer = `Hoodbaby ${RUN}-${counter}`;

  await signIn(page);
  await page.goto('/deferred');

  await addBuyerNamed(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Date out').fill(outDate);
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await chooseProduct(form);
  await chooseSize(form, 'LB');
  await form.getByLabel('Quantity').fill('3');
  await form.getByLabel('Unit price').fill('3000.00');
  await page.getByRole('button', { name: 'Record credit sale' }).click();
  await confirmFinancialEntry(page);
  await expect(page.getByRole('status')).toBeVisible();

  // The debt exists.
  await page.goto('/deferred');
  const debts = page.getByRole('table', { name: /money still owed/i });
  const row = debts.getByRole('row', { name: new RegExp(buyer) });
  await expect(row).toContainText('$9,000.00');

  // The day the goods left records no revenue at all.
  await page.goto(`/days/${outDate}`);
  await expect(page.getByLabel('Totals for the day')).toContainText('$0.00');

  // Pay half of it.
  await page.goto('/deferred');
  await openFinancialForm(page, `Record a payment from ${buyer}`);
  const payForm = page.getByRole('form', { name: `Record a payment from ${buyer}` });
  await payForm.getByLabel(`Payment amount from ${buyer}`).fill('4500');
  await payForm.getByRole('button', { name: 'Record payment' }).click();
  await confirmFinancialEntry(page);
  await expect(page.getByRole('status')).toBeVisible();

  // Outstanding drops by exactly that much, and the debt stays open.
  await page.goto('/deferred');
  const after = page
    .getByRole('table', { name: /money still owed/i })
    .getByRole('row', { name: new RegExp(buyer) });
  await expect(after).toContainText('$4,500.00');
});

test('a payment cannot exceed what is owed', async ({ page }) => {
  const buyer = `Overpay ${RUN}-${counter + 1}`;
  await signIn(page);
  await page.goto('/deferred');

  await addBuyerNamed(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Date out').fill(nextDate());
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await chooseProduct(form);
  await chooseSize(form, 'QP');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('1000.00');
  await page.getByRole('button', { name: 'Record credit sale' }).click();
  await confirmFinancialEntry(page);
  await expect(page.getByRole('status')).toBeVisible();

  await page.goto('/deferred');
  await openFinancialForm(page, `Record a payment from ${buyer}`);
  const payForm = page.getByRole('form', { name: `Record a payment from ${buyer}` });
  await payForm.getByLabel(`Payment amount from ${buyer}`).fill('1000.01');
  await payForm.getByRole('button', { name: 'Record payment' }).click();
  await confirmFinancialEntry(page);

  // Refused by the database, reported in words rather than as a constraint.
  await expect(payForm.getByText(/more than is still owed/i)).toBeVisible();
});

test('Credit keeps one sale entry point and shows the payment date before review', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const date = nextDate();
  const buyer = `Mobile Credit ${date}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyerNamed(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const sale = page.getByRole('form', { name: 'Record a credit sale' });
  await sale.getByLabel('Date out').fill(date);
  await sale.getByLabel('Buyer').selectOption({ label: buyer });
  await chooseProduct(sale);
  await chooseSize(sale, 'QP');
  await sale.getByLabel('Unit price').fill('250.00');
  await sale.getByRole('button', { name: /^Record credit sale/ }).click();
  await confirmFinancialEntry(page);
  await expect(sale.getByRole('status')).toBeVisible();

  await page.goto('/deferred');
  await openFinancialForm(page, `Record a payment from ${buyer}`);
  const payment = page.getByRole('form', { name: `Record a payment from ${buyer}` });
  const amount = payment.getByLabel(`Payment amount from ${buyer}`);
  await expect(payment.getByText('Payment date', { exact: true })).toBeVisible();
  await expect(payment.locator('time')).toHaveAttribute(
    'datetime',
    await payment.locator('input[name="businessDate"]').inputValue(),
  );
  await expect.soft(payment.locator('label')).toHaveText('Payment amount');
  await expect(amount).toHaveValue('');
  await expect.soft(amount).not.toHaveAttribute('placeholder', '$250.00');

  await page
    .getByRole('dialog', { name: `Payment from ${buyer}`, exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page.evaluate(() => window.scrollTo(0, 0));
  const shortcuts = page.getByRole('navigation', { name: 'Credit shortcuts' });
  const takePayment = shortcuts.getByRole('link', { name: 'Take a payment' });
  await expect(takePayment).toBeInViewport();
  await takePayment.click();
  await expect(page.getByRole('region', { name: 'Open debts' })).toBeFocused();
  const newSale = page.getByRole('button', { name: 'New credit sale', exact: true });
  await expect(newSale).toHaveCount(1);
  await expect(shortcuts.getByRole('link', { name: 'Record a sale' })).toHaveCount(0);
  await newSale.click();
  await expect(page.getByRole('heading', { name: 'Record a credit sale' })).toBeFocused();
});

test('a payment typed with a decimal comma is refused in words, not in silence', async ({
  page,
}) => {
  const buyer = `Comma ${RUN}-${counter + 1}`;
  await signIn(page);
  await page.goto('/deferred');

  await addBuyerNamed(page, buyer);

  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Date out').fill(nextDate());
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await chooseProduct(form);
  await chooseSize(form, 'QP');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('100.00');
  await page.getByRole('button', { name: 'Record credit sale' }).click();
  await confirmFinancialEntry(page);
  await expect(page.getByRole('status')).toBeVisible();

  await page.goto('/deferred');
  await openFinancialForm(page, `Record a payment from ${buyer}`);
  const payForm = page.getByRole('form', { name: `Record a payment from ${buyer}` });
  await payForm.getByLabel(`Payment amount from ${buyer}`).fill('12,50');
  await payForm.getByRole('button', { name: 'Record payment' }).click();
  await confirmFinancialEntry(page);

  // The form has no place of its own for the amount's message; the form
  // message shows it (the input validation audit, 2026-12-18).
  await expect(payForm.getByRole('alert')).toContainText('Use a point before the cents');
});

test('a debt row leads with Record payment; its other actions are quiet', async ({ page }) => {
  // Every open debt carried three bordered buttons, so a page of debts was a
  // wall of buttons (UI review, 2026-12-19). The main one keeps its border.
  const buyer = `Quiet ${RUN}-${counter + 2}`;
  await signIn(page);
  await page.goto('/deferred');
  await addBuyerNamed(page, buyer);
  await openFinancialForm(page, 'Record a credit sale');
  const form = page.getByRole('form', { name: 'Record a credit sale' });
  await form.getByLabel('Date out').fill(nextDate());
  await form.getByLabel('Buyer').selectOption({ label: buyer });
  await chooseProduct(form);
  await chooseSize(form, 'QP');
  await form.getByLabel('Quantity').fill('1');
  await form.getByLabel('Unit price').fill('12.00');
  await page.getByRole('button', { name: 'Record credit sale' }).click();
  await confirmFinancialEntry(page);
  await expect(page.getByRole('status')).toBeVisible();

  await page.goto('/deferred');
  const row = page.getByRole('row').filter({ hasText: buyer });
  const border = (name: string) =>
    row
      .getByRole('button', { name, exact: true })
      .evaluate((el) => getComputedStyle(el).borderTopColor);
  expect(await border('Record payment')).not.toBe('rgba(0, 0, 0, 0)');
  expect(await border('Return')).toBe('rgba(0, 0, 0, 0)');
});
