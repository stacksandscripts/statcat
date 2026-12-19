import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { E2E_PRODUCT_LABEL } from './product';

/**
 * Invoices (migration 0008): several lines of one sale under one number,
 * paid now or on credit, with a PDF to print or send. Days are borrowed from
 * the credit block (dates.ts); every name and figure is invented.
 */

const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.waitForURL('/');
}

/** Fills one line of the invoice with the test product. */
async function fillLine(
  line: Locator,
  goods: { size: string; quantity: string; price: string } | { weight: string; perKg: string },
): Promise<void> {
  const product = line.getByLabel('Product', { exact: true });
  const value = await product
    .locator('option', { hasText: E2E_PRODUCT_LABEL })
    .first()
    .getAttribute('value');
  await product.selectOption(value!);
  const size = line.getByLabel('Sold as', { exact: true });
  if ('size' in goods) {
    const option = await size
      .locator('option', { hasText: new RegExp(`^${goods.size} \\(`) })
      .first()
      .getAttribute('value');
    await size.selectOption(option!);
    await line.getByLabel('Quantity').fill(goods.quantity);
    await line.getByLabel('Unit price').fill(goods.price);
  } else {
    await size.selectOption('weight');
    await line.getByLabel(/^Weight/).fill(goods.weight);
    await line.getByLabel(/^Price per/).fill(goods.perKg);
  }
}

test('an invoice of several lines is recorded under one number, and prints', async ({ page }) => {
  const date = farFutureDate('credit');
  const note = `Invented order ${randomUUID().slice(0, 8)}`;
  await signIn(page);

  await page.getByRole('link', { name: 'Invoices', exact: true }).first().click();
  await page.waitForURL('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Date').fill(date);
  await fillLine(form.getByRole('group', { name: 'Line 1' }), {
    size: 'QP',
    quantity: '2',
    price: '15.00',
  });
  await form.getByRole('button', { name: 'Add a line' }).click();
  await form.getByRole('button', { name: 'Add a line' }).click();
  // A line added by mistake is taken away again.
  await form.getByRole('button', { name: 'Remove line 3' }).click();
  await expect(form.getByRole('group', { name: 'Line 3' })).toHaveCount(0);
  // 2 g at $8.99 per g is $17.98.
  await fillLine(form.getByRole('group', { name: 'Line 2' }), { weight: '2', perKg: '8.99' });
  await expect(form.getByText(/Comes to \$17\.98/)).toBeVisible();
  await form.getByLabel('Notes').fill(note);
  await form.getByRole('button', { name: /^Issue invoice/ }).click();

  // The review names every line's fields by their line.
  const review = page.getByRole('dialog', { name: 'Record an invoice' });
  await expect(review.getByText('Line 2 · Weight (g)')).toBeVisible();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toContainText('Invoice of 2 lines');
  const open = form.getByRole('link', { name: /^Open invoice / });
  const number = (await open.textContent())!.replace('Open invoice ', '');
  await open.click();

  await expect(page.getByRole('heading', { name: `Invoice ${number}` })).toBeVisible();
  const lines = page.getByRole('table', { name: `The lines of invoice ${number}` });
  await expect(lines.getByRole('row')).toHaveCount(4); // header, two lines, total
  await expect(lines).toContainText(`QP ${E2E_PRODUCT_LABEL}`);
  await expect(lines).toContainText('$15.00');
  await expect(lines).toContainText('$30.00');
  await expect(lines).toContainText('$8.99 per g');
  await expect(lines).toContainText('$47.98');
  await expect(page.getByText(note)).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toMatch(new RegExp(`-invoice-${number}\\.pdf$`));

  // On the day, each line is a product sale that says which invoice it is on.
  await page.goto(`/days/${date}`);
  const sales = page.getByRole('table', { name: /^Product sales recorded for / });
  await expect(sales.getByRole('link', { name: number })).toHaveCount(2);

  // Listed, newest first, with its total.
  await page.goto('/invoices');
  await expect(page.getByRole('row', { name: new RegExp(number) })).toContainText('$47.98');
});

test('a credit invoice names its buyer and is paid off over its lines', async ({ page }) => {
  const date = farFutureDate('credit');
  const buyer = `Invented Diner ${randomUUID().slice(0, 8)}`;
  await signIn(page);

  // The buyer is put on the list from the credit page, as for a credit sale.
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByRole('form', { name: 'Add a buyer' }).getByLabel('Name').fill(buyer);
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');

  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Sale', { exact: true }).selectOption('credit');
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Buyer', { exact: true }).selectOption({ label: buyer });
  await form.getByLabel('Payment due').fill(date);
  // A line's product fills the line, as the fields under it do.
  const productField = (await form
    .getByRole('group', { name: 'Line 1' })
    .getByLabel('Product', { exact: true })
    .evaluate((select) => ({
      select: select.getBoundingClientRect().width,
      line: select.closest('.fields')!.getBoundingClientRect().width,
    })))!;
  expect(productField.select).toBeGreaterThan(productField.line * 0.95);
  await fillLine(form.getByRole('group', { name: 'Line 1' }), {
    size: 'QP',
    quantity: '1',
    price: '10.00',
  });
  await form.getByRole('button', { name: 'Add a line' }).click();
  await fillLine(form.getByRole('group', { name: 'Line 2' }), {
    size: 'HP',
    quantity: '1',
    price: '18.00',
  });
  await form.getByRole('button', { name: /^Issue invoice/ }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toContainText(`Invoice of 2 lines to ${buyer}`);
  await form.getByRole('link', { name: /^Open invoice / }).click();

  const totals = page.getByRole('region', { name: 'Invoice totals' });
  await expect(totals).toContainText('$28.00');
  // Bill to carries the invoice's terms beside the buyer, not five short
  // lines at the left of an empty card.
  const terms = page.locator('.bill-to-terms');
  await expect(terms).toContainText('Terms');
  await expect(terms).toContainText('Dated');
  await expect(terms).toContainText('Due');
  // Part now, the rest later: each pays the oldest line first.
  for (const amount of ['10.00', '18.00']) {
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    const pay = page.getByRole('form', { name: 'Record a payment' });
    await pay.getByLabel('Payment date').fill(date);
    await pay.getByLabel('Payment amount').fill(amount);
    await pay.getByRole('button', { name: /^Record payment/ }).click();
    await confirmFinancialEntry(page);
    if (amount === '10.00') {
      await expect(pay.getByRole('status')).toContainText('Payment of $10.00');
      await expect(page.getByRole('region', { name: 'Invoice totals' })).toContainText(
        /Outstanding\s*\$18\.00/,
      );
      await page.keyboard.press('Escape');
    }
  }
  // Paid in full, the form goes with the debt.
  await expect(page.getByRole('region', { name: 'Invoice totals' })).toContainText(
    /Outstanding\s*\$0\.00/,
  );
  await page.reload();
  const payments = page.getByRole('table', { name: /^Payments received against invoice/ });
  await expect(payments).toContainText('$10.00');
  await expect(payments).toContainText('$18.00');
  // Dated as every other date in the app reads, not as 2026-12-15.
  await expect(payments).not.toContainText(/\d{4}-\d{2}-\d{2}/);
  await expect(page.getByRole('region', { name: 'Invoice totals' })).toContainText(
    /Outstanding\s*\$0\.00/,
  );
  // Paid in full: nothing left to take.
  await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toHaveCount(0);
});

test('a draft to a company is changed, issued with its billing details, and marked sent', async ({
  page,
}) => {
  const date = farFutureDate('credit');
  const buyer = `Invented Wholesale ${randomUUID().slice(0, 8)}`;
  await signIn(page);

  // The buyer, with the details an invoice to a company prints.
  await page.goto('/deferred');
  await openFinancialForm(page, 'Record a credit sale');
  await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
  await dialog.getByRole('form', { name: 'Add a buyer' }).getByLabel('Name').fill(buyer);
  await page.getByRole('button', { name: 'Add buyer' }).click();
  await expect(dialog.getByRole('status')).toContainText('Buyer added at');

  await page.goto(`/reference?kind=buyer&q=${encodeURIComponent(buyer)}`);
  await page.getByRole('link', { name: buyer }).click();
  const billing = page.getByRole('form', { name: `Billing details for ${buyer}` });
  await billing.getByLabel('Contact person').fill('Pat Example');
  await billing.getByLabel('Billing address').fill('9 Invented Avenue\nSample City');
  await billing.getByLabel('Days to pay').fill('30');
  await billing.getByRole('button', { name: 'Save billing details' }).click();
  await expect(page.getByRole('status')).toContainText('Billing details saved');

  // Saved as a draft: the buyer's 30 days fill the terms in.
  await page.goto('/invoices');
  await openFinancialForm(page, 'Record an invoice');
  const form = page.getByRole('form', { name: 'Record an invoice' });
  await form.getByLabel('Sale', { exact: true }).selectOption('credit');
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Buyer', { exact: true }).selectOption({ label: buyer });
  await expect(form.getByLabel('Payment terms')).toHaveValue('30');
  await form.getByLabel(/^Buyer’s reference/).fill('PO-INVENTED-1');
  await fillLine(form.getByRole('group', { name: 'Line 1' }), {
    size: 'QP',
    quantity: '1',
    price: '20.00',
  });
  await form.getByRole('button', { name: 'Save as draft' }).click();
  await confirmFinancialEntry(page);
  await expect(form.getByRole('status')).toContainText(`Draft invoice of 1 line to ${buyer}`);
  await form.getByRole('link', { name: 'Open the draft' }).click();

  await expect(page.getByRole('heading', { name: /^Draft invoice/ })).toBeVisible();
  await expect(page.getByText('A draft: it has no number')).toBeVisible();

  // Changed before it goes out.
  const draft = page.getByRole('form', { name: 'Edit the draft invoice' });
  await expect(draft.getByLabel(/^Buyer’s reference/)).toHaveValue('PO-INVENTED-1');
  await draft.getByRole('group', { name: 'Line 1' }).getByLabel('Quantity').fill('2');
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await confirmFinancialEntry(page);
  await expect(draft.getByRole('status')).toContainText('Draft invoice of 1 line');

  // Issued: it takes its number and prints the buyer's details.
  await page.reload();
  await openFinancialForm(page, 'Issue the invoice');
  const issue = page.getByRole('form', { name: 'Issue the invoice' });
  await issue.getByLabel('Invoice date').fill(date);
  await issue.getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByRole('heading', { name: /^Invoice .+ Not sent/ })).toBeVisible();
  const heading = (await page.getByRole('heading', { level: 1 }).textContent())!;
  const number = heading.replace(/^Invoice (\S+).*$/, '$1');
  await expect(page.getByRole('region', { name: 'Bill to' })).toContainText('Attn: Pat Example');
  await expect(page.getByRole('region', { name: 'Invoice totals' })).toContainText('$40.00');
  await expect(page.getByText('their ref. PO-INVENTED-1')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Bill to' })).toContainText('Net 30');

  // Sent by the shop, then recorded here.
  await openFinancialForm(page, 'Mark as sent');
  const sent = page.getByRole('form', { name: 'Mark as sent' });
  await sent.getByLabel('Date sent').fill(date);
  await sent.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(sent.getByRole('status')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: /^Invoice .+ Sent/ })).toBeVisible();

  // Found by its status and its buyer.
  await page.goto('/invoices');
  const filters = page.getByRole('form', { name: 'Filter invoices' });
  await filters.getByLabel('Status').selectOption('sent');
  await filters.getByLabel('Buyer').selectOption({ label: buyer });
  await filters.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByRole('row', { name: new RegExp(number) })).toContainText('Sent');
});
