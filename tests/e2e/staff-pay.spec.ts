import { openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { farFutureDate } from './dates';
import { changeShop, signInShop } from './shop-choice';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';

/**
 * Salary names who it paid, chosen from the staff list (migration 0032), and
 * who was paid what is the owner's alone to see or change.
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

async function addStaff(page: Page, name: string): Promise<void> {
  await page.goto('/reference?kind=staff');
  await openFinancialForm(page, 'Add a staff member');
  const form = page.getByRole('form', { name: 'Add a staff member' });
  await form.getByLabel('Name').fill(name);
  await form.getByRole('button', { name: 'Add staff member' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added.' })).toBeVisible();
}

async function recordSalary(page: Page, date: string, amount: string, to: string): Promise<void> {
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  await form.getByLabel('Date').fill(date);
  await form.getByLabel('Amount').fill(amount);
  await form.getByLabel('Category').selectOption({ label: 'Salary' });
  await form.getByLabel('Paid to').selectOption({ label: to });
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toContainText(`Expense of $${amount} (Salary)`);
}

function salaryRow(page: Page) {
  return page
    .getByRole('table', { name: /^Expenses recorded for / })
    .getByRole('row', { name: /Salary/ });
}

test('a member chooses who a salary paid, and sees no pay afterwards', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Pay Test ${date}`;
  await signIn(page, MEMBER_EMAIL);
  await addStaff(page, person);

  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  // Salary asks which person it paid, and then it must be answered. Any
  // other category asks for a payee instead (migration 0033), never a person.
  await expect(form.getByLabel('Paid to')).toHaveCount(0);
  await form.getByLabel('Category').selectOption({ label: 'Salary' });
  await expect(form.getByLabel('Paid to')).toHaveAttribute('required', '');
  await expect(form.getByLabel('Paid to').getByRole('option', { name: person })).toHaveCount(1);
  await form.getByLabel('Category').selectOption({ label: 'Power' });
  await expect(form.getByLabel('Paid to').getByRole('option', { name: person })).toHaveCount(0);

  await recordSalary(page, date, '400.00', person);
  // The form is cleared for the next entry, and the person's field with it.
  await expect(form.getByLabel('Paid to')).toHaveCount(0);

  await page.reload();
  await expect(page.getByLabel('Expense totals')).toContainText('$400.00');
  await expect(page.getByRole('heading', { name: 'Pay by person' })).toHaveCount(0);
  await expect(
    page
      .getByRole('table', { name: /Individual expense entries/ })
      .getByRole('row', { name: /Salary/ }),
  ).not.toContainText(person);
});

test('the owner sees pay by person, and corrects who a salary paid', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const first = `Owner Pay A ${date}`;
  const second = `Owner Pay B ${date}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, first);
  await addStaff(page, second);
  await recordSalary(page, date, '250.00', first);

  await page.reload();
  const pay = page.getByRole('table', { name: /Salary paid to each person/ });
  await expect(pay.getByRole('row', { name: new RegExp(first) })).toContainText('$250.00');
  await expect(
    page
      .getByRole('table', { name: /Individual expense entries/ })
      .getByRole('row', { name: /Salary/ }),
  ).toContainText(first);

  await page.goto(`/days/${date}`);
  await expect(salaryRow(page)).toContainText(first);
  await salaryRow(page).getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();
  const correct = page.getByRole('form', { name: 'Correct this entry' });
  await correct.getByLabel('Paid to (salary only)').selectOption({ label: second });
  await correct.getByLabel('Reason for the correction').fill('Paid the other person');
  await page.getByRole('button', { name: 'Review correction' }).click();
  await page.getByRole('button', { name: /^Confirm correction at / }).click();

  await expect(page).toHaveURL(`/days/${date}?done=corrected&entry=expense`);
  await expect(salaryRow(page)).toContainText(second);
});

test('at desktop width the notes keep the full row once Paid to appears', async ({ page }) => {
  // "Paid to" pushes the notes onto a row of their own, where they sat in its
  // narrowest column.
  const date = farFutureDate('expenses-and-packs');
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, MEMBER_EMAIL);
  await page.goto(`/days/${date}`);
  await openFinancialForm(page, 'Add an expense');
  const form = page.getByRole('form', { name: 'Add an expense' });
  await form.getByLabel('Category').selectOption({ label: 'Salary' });
  await expect(form.getByText('Paid to')).toBeVisible();

  const notes = (await form.getByLabel('Notes').boundingBox())!;
  const amount = (await form.getByLabel('Amount').boundingBox())!;
  const category = (await form.getByLabel('Category').boundingBox())!;
  expect(notes.width).toBeGreaterThan(amount.width + category.width);
});

test('an administrator is not offered a salary expense to correct', async ({ browser }) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Admin Pay ${date}`;
  const alternate = `Another Staff Member ${date}`;

  const member = await browser.newPage();
  await signIn(member, MEMBER_EMAIL);
  await addStaff(member, person);
  await addStaff(member, alternate);
  await recordSalary(member, date, '90.00', person);
  await member.close();

  const page = await browser.newPage();
  await signIn(page, ADMIN_EMAIL);
  await page.goto(`/days/${date}`);
  await expect(salaryRow(page)).toContainText('$90.00');
  await expect(salaryRow(page)).not.toContainText(person);
  await expect(salaryRow(page).getByRole('link', { name: 'Correct or void' })).toHaveCount(0);
  await page.goto('/reference?kind=staff');
  await expect(page.getByRole('columnheader', { name: 'Used by' })).toBeHidden();
  await page.getByRole('link', { name: alternate, exact: true }).click();
  await page.getByText('Merge with another staff member', { exact: true }).click();
  const merge = page.getByRole('form', { name: `Merge ${alternate} into another` });
  await expect(merge.getByRole('option', { name: person, exact: true })).toBeAttached();
  await page.close();
});

test('the quick salary form keeps Category and Paid to together until phone width', async ({
  page,
}) => {
  const date = farFutureDate('expenses-and-packs');
  await signIn(page, MEMBER_EMAIL);
  await addStaff(page, `Layout Test ${date}`);
  await page.goto(`/expenses?from=${date}&to=${date}&group=day`);

  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  const form = page.getByRole('form', { name: 'Record an expense' });
  const category = form.getByLabel('Category');
  const recipient = form.getByLabel('Paid to');
  await category.selectOption({ label: 'Salary' });

  for (const width of [1280, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const categoryBox = (await category.boundingBox())!;
    const recipientBox = (await recipient.boundingBox())!;

    if (width >= 800) {
      expect(recipientBox.y).toBe(categoryBox.y);
      expect(recipientBox.x).toBeGreaterThan(categoryBox.x);
    } else {
      expect(recipientBox.y).toBeGreaterThan(categoryBox.y);
      expect(recipientBox.x).toBe(categoryBox.x);
      expect(recipientBox.width).toBe(categoryBox.width);
      expect(recipientBox.height).toBeGreaterThanOrEqual(44);
    }
    expect(recipientBox.x + recipientBox.width).toBeLessThanOrEqual(width);
  }
});

test('the Staff tab fills its phone row and shows which list is open', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/reference');
  const lists = page.getByRole('navigation', { name: 'Which list' });
  const staff = lists.getByRole('link', { name: 'Staff', exact: true });
  // Staff shares its row with Payees, the other list of who is paid
  // (migration 0033), and the two fill it between them.
  const payees = lists.getByRole('link', { name: 'Payees', exact: true });
  const listsBox = (await lists.boundingBox())!;
  const staffBox = (await staff.boundingBox())!;
  const payeesBox = (await payees.boundingBox())!;

  expect(staffBox.y).toBe(payeesBox.y);
  expect(staffBox.height).toBeGreaterThanOrEqual(44);
  expect(staffBox.x - listsBox.x).toBeLessThanOrEqual(4);
  expect(listsBox.x + listsBox.width - payeesBox.x - payeesBox.width).toBeLessThanOrEqual(4);
  await staff.click();
  await expect(staff).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Staff', exact: true })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(staff).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('the salary correction gives the recipient room at tablet and phone widths', async ({
  page,
}) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Alexandra Example-Sample Williams ${date}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, person);
  await recordSalary(page, date, '210.00', person);
  await page.goto(`/days/${date}`);
  await salaryRow(page).getByRole('link', { name: 'Correct or void' }).click();
  await page.getByRole('link', { name: 'Correct the figures' }).click();

  const form = page.getByRole('form', { name: 'Correct this entry' });
  const recipient = form.getByLabel('Paid to (salary only)');
  await expect(form.getByLabel('Paid to (other expenses)')).toHaveCount(0);
  await expect(form.locator('input[name="payeeId"]')).toHaveValue('');
  const amount = form.getByLabel('Amount');
  await page.setViewportSize({ width: 800, height: 1000 });
  const wideRecipient = (await recipient.boundingBox())!;
  const wideAmount = (await amount.boundingBox())!;
  expect(wideRecipient.y).toBe(wideAmount.y);
  expect(wideRecipient.width).toBeGreaterThan(wideAmount.width);

  await page.setViewportSize({ width: 390, height: 844 });
  const narrowRecipient = (await recipient.boundingBox())!;
  const narrowAmount = (await amount.boundingBox())!;
  expect(narrowRecipient.y).toBeGreaterThan(narrowAmount.y);
  expect(narrowRecipient.width).toBe(narrowAmount.width);
  expect(narrowRecipient.height).toBeGreaterThanOrEqual(44);
});

test('the owner sets a pay profile and sees one person’s pay from both shops', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Pay Page ${date} ${Date.now().toString(36)}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, person);
  await recordSalary(page, date, '250.00', person);

  // The Pay page adds up every shop, for the owner.
  await page.goto('/expenses');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pay' }).click();
  await expect(page.getByRole('heading', { name: 'Pay', level: 1 })).toBeVisible();
  await page.goto(`/pay?from=${date}&to=${date}`);
  const people = page.getByRole('table', { name: /Everyone the business pays/ });
  await expect(people.getByRole('row', { name: new RegExp(person) })).toContainText('$250.00');
  await people.getByRole('link', { name: person }).click();

  // Added from the first shop's list, the person works there only, until
  // the owner says otherwise.
  const profile = page.getByRole('form', { name: `Pay profile for ${person}` });
  await expect(profile.getByRole('checkbox', { name: FIRST_SHOP })).toBeChecked();
  await expect(profile.getByRole('checkbox', { name: SECOND_SHOP })).not.toBeChecked();
  await profile.getByLabel('Amount each time').fill('250.00');
  await profile.getByLabel('Paid', { exact: true }).selectOption({ label: 'Weekly' });
  await profile.getByRole('checkbox', { name: SECOND_SHOP }).check();
  await profile.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  // The form shows what was saved: a list that went back to "Not set" here
  // would be saved as that by the next change to the profile.
  await expect(profile.getByLabel('Paid', { exact: true }).locator('option:checked')).toHaveText(
    'Weekly',
  );

  // Now offered at the second shop, and paid from there too.
  await changeShop(page, SECOND_SHOP, PASSWORD);
  await recordSalary(page, date, '100.00', person);

  await page.goto(`/pay?from=${date}&to=${date}`);
  const row = page
    .getByRole('table', { name: /Everyone the business pays/ })
    .getByRole('row', { name: new RegExp(person) });
  await expect(row).toContainText('$350.00');
  await expect(row).toContainText('Weekly');
  await row.getByRole('link', { name: person }).click();
  await expect(page.getByLabel('Pay totals')).toContainText('$350.00');
  const byShop = page.getByRole('table', { name: /from each shop/ });
  await expect(byShop.getByRole('row', { name: new RegExp(FIRST_SHOP) })).toContainText('$250.00');
  await expect(byShop.getByRole('row', { name: new RegExp(SECOND_SHOP) })).toContainText('$100.00');
  // A correction is made in the shop that recorded the payment.
  const payments = page.getByRole('table', { name: /Pay recorded for/ });
  await expect(payments.getByRole('row', { name: /\$250\.00/ })).toContainText(
    `Correct at ${FIRST_SHOP}`,
  );
  await expect(
    payments.getByRole('row', { name: /\$100\.00/ }).getByRole('link', { name: 'Correct or void' }),
  ).toBeVisible();
});

test('an administrator has no Pay page', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link', { name: 'Expenses' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Pay', exact: true })).toHaveCount(0);
  expect((await page.goto('/pay'))?.status()).toBe(403);
});

test('the owner sees who is due, records their pay from the Pay page and prints a summary', async ({
  page,
}) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Due List ${date} ${Date.now().toString(36)}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, person);

  // No usual pay yet: nothing is expected of them.
  await page.goto('/pay');
  const due = page.getByRole('table', { name: /Who is to be paid next/ });
  await expect(due.getByRole('row', { name: new RegExp(person) })).toHaveCount(0);

  await page
    .getByRole('table', { name: /Everyone the business pays/ })
    .getByRole('link', { name: person })
    .click();
  const profile = page.getByRole('form', { name: `Pay profile for ${person}` });
  await profile.getByLabel('Amount each time').fill('410.00');
  await profile.getByLabel('Paid', { exact: true }).selectOption({ label: 'Weekly' });
  await profile.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  // Never paid, so the week that ends today is due today.
  await page.goto('/pay');
  const row = due.getByRole('row', { name: new RegExp(person) });
  await expect(row).toContainText('Due today');
  await expect(row).toContainText('$410.00');
  await row.getByRole('link', { name: `Record pay for ${person}` }).click();

  // The form opens filled in with the usual amount and the days due.
  const form = page.getByRole('form', { name: `Record pay for ${person}` });
  await expect(form.getByLabel('Amount')).toHaveValue('410.00');
  await expect(form.getByLabel('Kind of pay')).toHaveValue('regular');
  await expect(form.getByLabel('First day')).not.toHaveValue('');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('status')).toContainText('Pay of $410.00 (Salary)');

  // It is an expense like any other, and the next week is now what is due.
  // Without the fragment that opens the form.
  await page.goto(page.url().split('#')[0]!);
  const payments = page.getByRole('table', { name: /Pay recorded for/ });
  const payment = payments.getByRole('row', { name: /\$410\.00/ }).first();
  await expect(payment).toContainText('Regular pay');
  await expect(payment.getByRole('link', { name: 'Correct or void' })).toBeVisible();
  await expect(page.getByLabel('Pay totals')).toContainText('Due in 7 days');
  await page.goto('/pay');
  await expect(due.getByRole('row', { name: new RegExp(person) })).toContainText('Due in 7 days');

  // A bonus is for no days, and moves nothing on.
  await page.goto(`/pay`);
  await due.getByRole('link', { name: `Record pay for ${person}` }).click();
  await form.getByLabel('Kind of pay').selectOption({ label: 'Bonus' });
  await expect(form.getByLabel('First day')).toHaveCount(0);
  await form.getByLabel('Amount').fill('60.00');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('status')).toContainText('Pay of $60.00 (Salary)');
  // Without the fragment that opens the form.
  await page.goto(page.url().split('#')[0]!);
  await expect(payments.getByRole('row', { name: /\$60\.00/ })).toContainText('Bonus');
  await expect(page.getByLabel('Pay totals')).toContainText('Due in 7 days');

  // The summary is a PDF, for the owner.
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Pay summary (PDF)' }).click();
  expect((await download).suggestedFilename()).toMatch(/-pay-\d+-\d{4}-\d{2}-\d{2}\.pdf$/);
});

test('the owner gives an advance and takes it off later pay', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Advance ${date} ${Date.now().toString(36)}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, person);
  await page.goto('/pay');
  await page
    .getByRole('table', { name: /Everyone the business pays/ })
    .getByRole('link', { name: person })
    .click();
  await page.waitForURL(/\/pay\/\d+/);
  const personPage = page.url().split('?')[0]!;

  const form = page.getByRole('form', { name: `Record pay for ${person}` });
  const totals = page.getByLabel('Pay totals');
  const open = async () => {
    await page.goto(`${personPage}#record-pay`);
    await expect(form).toBeVisible();
  };

  // Nothing owed, so there is nothing to take off.
  await open();
  await expect(form.getByLabel('Taken off for advances')).toHaveCount(0);
  await form.getByLabel('Kind of pay').selectOption({ label: 'Advance' });
  await expect(form.getByLabel('First day')).toHaveCount(0);
  await form.getByLabel('Amount').fill('100.00');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('status')).toContainText('Pay of $100.00 (Salary)');

  await page.goto(personPage);
  await expect(totals).toContainText('Advances owed');
  await expect(totals).toContainText('$100.00');

  // More than is owed is refused, by the database.
  await open();
  await form.getByLabel('Amount').fill('300.00');
  await form.getByLabel('Taken off for advances').fill('150.00');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('alert')).toContainText('owes in advances');

  // Paid 310 after the 100 came off: the advance is settled.
  await form.getByLabel('Amount').fill('310.00');
  await form.getByLabel('Taken off for advances').fill('100.00');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('status')).toContainText('Pay of $310.00 (Salary)');

  await page.goto(personPage);
  const payments = page.getByRole('table', { name: /Pay recorded for/ });
  await expect(payments.getByRole('row', { name: /\$310\.00/ })).toContainText(
    '$100.00 advance taken off',
  );
  await expect(payments.getByRole('cell', { name: 'Advance', exact: true })).toBeVisible();
  await expect(totals).not.toContainText('Advances owed');
  await expect(totals).toContainText('$410.00');
});

test('the owner pays a day worker by the days worked', async ({ page }) => {
  const date = farFutureDate('expenses-and-packs');
  const person = `Day Rate ${date} ${Date.now().toString(36)}`;
  await signIn(page, OWNER_EMAIL);
  await addStaff(page, person);
  await page.goto('/pay');
  await page
    .getByRole('table', { name: /Everyone the business pays/ })
    .getByRole('link', { name: person })
    .click();
  await page.waitForURL(/\/pay\/\d+/);
  const personPage = page.url().split('?')[0]!;

  // A rate, not an amount, and paid each day.
  const profile = page.getByRole('form', { name: `Pay profile for ${person}` });
  await expect(profile.getByLabel('Worked out as')).toHaveValue('fixed');
  await profile.getByLabel('Worked out as').selectOption({ label: 'By the day' });
  await profile.getByLabel('Rate per day').fill('80.00');
  await profile.getByLabel('Paid', { exact: true }).selectOption({ label: 'Daily' });
  await profile.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  // Due today, at a rate: what it comes to depends on the days.
  await page.goto('/pay');
  const row = page
    .getByRole('table', { name: /Who is to be paid next/ })
    .getByRole('row', { name: new RegExp(person) });
  await expect(row).toContainText('Due today');
  await expect(row).toContainText('$80.00 per day');
  await row.getByRole('link', { name: `Record pay for ${person}` }).click();

  // One day due, so one day's pay; three days worked fills in three days' pay.
  const form = page.getByRole('form', { name: `Record pay for ${person}` });
  await expect(form.getByLabel('Days worked')).toHaveValue('1');
  await expect(form.getByLabel('Amount')).toHaveValue('80.00');
  await form.getByLabel('Days worked').fill('3');
  await expect(form.getByLabel('Amount')).toHaveValue('240.00');
  // A bonus is not for days worked.
  await form.getByLabel('Kind of pay').selectOption({ label: 'Bonus' });
  await expect(form.getByLabel('Days worked')).toHaveCount(0);
  await form.getByLabel('Kind of pay').selectOption({ label: 'Regular pay' });
  await form.getByLabel('Days worked').fill('3');
  await form.getByRole('button', { name: /^Record pay/ }).click();
  await expect(form.getByRole('status')).toContainText('Pay of $240.00 (Salary)');

  await page.goto(personPage);
  await expect(
    page
      .getByRole('table', { name: /Pay recorded for/ })
      .getByRole('row', { name: /\$240\.00/ })
      .first(),
  ).toContainText('3 days at $80.00');
  const totals = page.getByLabel('Pay totals');
  await expect(totals).toContainText('Rate per day');
  await expect(totals).toContainText('Due in 1 day');
});
