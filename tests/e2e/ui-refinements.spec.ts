import { confirmFinancialEntry, openFinancialForm } from './financial-actions';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_EMAIL } from './seed-users';
import { farFutureDate } from './dates';
import { FIRST_SHOP, SECOND_SHOP } from './global-setup';
import { choosePayee } from './payee';
import { chooseProduct, chooseSize } from './product';
import { signIn as signInAs } from './sign-in';

const signIn = (page: Page, shop: string = FIRST_SHOP): Promise<void> =>
  signInAs(page, ADMIN_EMAIL, shop);

test('keyboard users can skip the navigation and reach the content', async ({ page }) => {
  await signIn(page);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
});

test('phone entry actions fill their forms', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  for (const [path, label, button] of [
    ['/deferred', 'Record a credit sale', /^Record credit sale/],
    ['/loans', 'Lend cash', /^Lend cash/],
  ] as const) {
    await page.goto(path);
    await openFinancialForm(page, label);
    const form = page.getByRole('form', { name: label, exact: true });
    const action = form.getByRole('button', { name: button });
    const outer = (await form.boundingBox())!;
    const inner = (await action.boundingBox())!;
    expect.soft(inner.width, `${path}: primary action width`).toBeGreaterThan(outer.width - 2);
  }

  // A search is one line: the field takes the room its button leaves.
  await page.goto('/search');
  const search = page.getByRole('form', { name: 'Search the books', exact: true });
  const outer = (await search.boundingBox())!;
  const field = (await search.getByRole('searchbox').boundingBox())!;
  const button = (await search.getByRole('button', { name: 'Search' }).boundingBox())!;
  expect.soft(Math.abs(button.y + button.height - (field.y + field.height))).toBeLessThanOrEqual(1);
  expect.soft(button.x).toBeGreaterThan(field.x + field.width);
  expect.soft(Math.abs(button.x + button.width - (outer.x + outer.width))).toBeLessThanOrEqual(2);
});

test('empty charts explain their state instead of drawing repeated zero axes', async ({ page }) => {
  await signIn(page, SECOND_SHOP);
  await expect
    .soft(page.getByRole('img', { name: /Revenue and expenses for each recent day/ }))
    .toHaveCount(0);
  await expect.soft(page.getByText('Nothing recorded in the last 14 days.')).toBeVisible();
  const day = farFutureDate('credit');
  await page.goto(`/expenses?from=${day}&to=${day}`);
  await expect.soft(page.getByRole('img', { name: /Expenses per period/ })).toHaveCount(0);
  await expect.soft(page.getByText('No expenses to chart in this range.')).toBeVisible();
});

test('desktop totals form balanced rows and exports remain secondary', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto('/reports');
  const stats = page
    .getByRole('region', { name: 'Totals for the selected range', exact: true })
    .locator('.stat');
  const positions = await stats.evaluateAll((cards) =>
    cards.map((el) => Math.round(el.getBoundingClientRect().top)),
  );
  expect
    .soft(positions.filter((top) => top === positions[positions.length - 1]).length)
    .toBeGreaterThan(1);
  await expect.soft(page.getByRole('button', { name: 'Download PDF' })).toHaveClass(/secondary/);
});

test('period closing uses the shared entry panel', async ({ page }) => {
  await signIn(page);
  await page.goto('/periods');
  await expect
    .soft(
      page
        .locator('.panel')
        .filter({ has: page.getByRole('heading', { name: 'Close a period', exact: true }) }),
    )
    .toBeVisible();
});

test('review steps announce themselves and return focus to the edit action', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  const day = farFutureDate('credit');
  await page.goto(`/days/${day}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByLabel('Counted total').fill('125.00');
  await form.getByRole('button', { name: /^Record revenue/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const entryLink = page.getByRole('link', { name: 'Correct or void', exact: true }).first();
  await expect(entryLink).toBeVisible();
  expect((await entryLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('link', { name: 'Correct or void', exact: true }).first().click();
  await page.getByRole('link', { name: 'Correct the figures', exact: true }).click();
  await page
    .getByRole('form', { name: 'Correct this entry' })
    .getByLabel('Counter revenue', { exact: true })
    .fill('130.00');
  await page.getByLabel('Reason for the correction').fill('UI focus check');
  await page.getByRole('button', { name: 'Review correction', exact: true }).click();
  await expect
    .soft(page.getByRole('heading', { name: 'Check this correction before saving it' }))
    .toBeFocused();
  await page.getByRole('button', { name: 'Go back and edit' }).click();
  await expect
    .soft(page.getByRole('button', { name: 'Review correction', exact: true }))
    .toBeFocused();
  await page.getByRole('link', { name: 'Void the entry', exact: true }).click();
  await page.getByLabel('Reason for voiding').fill('UI focus check');
  await page.getByRole('button', { name: 'Review void', exact: true }).click();
  await expect.soft(page.getByRole('heading', { name: 'Check before voiding' })).toBeFocused();
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect.soft(page.getByRole('button', { name: 'Review void', exact: true })).toBeFocused();
});

for (const kind of ['credit', 'loan'] as const) {
  test(`${kind} entry clearly announces a pending save and locks its date`, async ({ page }) => {
    test.setTimeout(60_000);
    await signIn(page);
    const day = farFutureDate('credit');
    const buyer = `Pending review ${kind} ${day}`;
    await page.goto('/deferred');
    await openFinancialForm(page, 'Record a credit sale');
    await page.getByRole('button', { name: 'Buyer not listed? Add a buyer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a buyer' });
    await dialog.getByLabel('Name').fill(buyer);
    await dialog.getByRole('button', { name: /^Add buyer/ }).click();
    await expect(dialog.getByRole('status')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const path = kind === 'credit' ? '/deferred' : '/loans';
    await page.goto(path);
    await openFinancialForm(page, kind === 'credit' ? 'Record a credit sale' : 'Lend cash');
    const form = page.getByRole('form', {
      name: kind === 'credit' ? 'Record a credit sale' : 'Lend cash',
    });
    await form
      .getByLabel(kind === 'credit' ? 'Buyer' : 'Borrower', { exact: true })
      .selectOption({ label: buyer });
    const date = form.getByLabel(kind === 'credit' ? 'Date out' : 'Date lent');
    await date.fill(day);
    if (kind === 'credit') {
      await chooseProduct(form);
      await chooseSize(form, 'QP');
      await form.getByLabel('Quantity').fill('1');
      await form.getByLabel('Unit price').fill('100');
    } else {
      await form.getByLabel('Amount lent').fill('100');
    }
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() === 'POST') {
        await held;
        await route.abort();
      } else await route.continue();
    });
    try {
      await form.locator('button[type="submit"]').click();
      await confirmFinancialEntry(page);
      await expect.soft(form).toHaveAttribute('aria-busy', 'true');
      await expect.soft(form.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
      await expect.soft(date).toBeDisabled();
    } finally {
      release();
    }
  });
}

test('weekly report bars stay readable in a locally scrolling chart on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const start = farFutureDate('credit');
  await page.goto(`/days/${start}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByLabel('Counted total').fill('125.00');
  await form.getByRole('button', { name: /^Record revenue/ }).click();
  await expect(
    page.getByRole('link', { name: 'Correct or void', exact: true }).first(),
  ).toBeVisible();
  const finish = new Date(Date.parse(`${start}T00:00:00Z`) + 364 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  await page.goto(`/reports?from=${start}&to=${finish}&group=week`);
  const chart = page.getByRole('region', { name: 'Scrollable revenue chart' });
  await expect(chart).toBeVisible();
  expect(await chart.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('day shortcuts focus section headings and remain usable at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.goto(`/days/${farFutureDate('daily-workflow')}`);
  const shortcuts = page.getByRole('navigation', { name: 'Day shortcuts' });

  for (const [name, heading] of [
    [/^Counter$/, 'Counter revenue'],
    [/^Expenses/, 'Expenses'],
    [/^Product sales/, 'Product sales'],
    [/^Credit payments/, 'Credit payments received'],
    [/^History$/, 'History'],
  ] as const) {
    const shortcut = shortcuts.getByRole('link', { name });
    await shortcut.scrollIntoViewIfNeeded();
    await expect(shortcut).toBeInViewport();
    expect((await shortcut.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shortcut.press('Enter');
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeFocused();
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(shortcuts).toBeVisible();
});

test('closing an entry dialog leaves focus where the person moved it next', async ({ page }) => {
  await signIn(page);
  await page.goto(`/days/${farFutureDate('daily-workflow')}`);
  await page.getByRole('button', { name: 'Record expense', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add an expense' })).toBeVisible();
  // Close, then move on at once, as a shortcut does: the dialog's close event
  // arrives a task later and must not pull focus back to its trigger.
  const focused = await page.evaluate(async () => {
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close')!.click();
    document.getElementById('day-history')!.focus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return document.activeElement?.id;
  });
  expect(focused).toBe('day-history');

  // Closed with nowhere else to go, focus still returns to the trigger.
  const trigger = page.getByRole('button', { name: 'Record expense', exact: true });
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('the date picker opens a day outside the recent-days list', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  const recorded = farFutureDate('daily-workflow');
  await page.goto(`/days/${recorded}`);
  await openFinancialForm(page, 'Add an expense');
  const expense = page.getByRole('form', { name: 'Add an expense' });
  await expense.getByLabel('Amount').fill('42.00');
  await expense.getByLabel('Category').selectOption({ label: 'Delivery' });
  await choosePayee(expense);
  await expense.getByLabel('Notes').fill('Date lookup fixture');
  await expense.getByRole('button', { name: /^Record expense/ }).click();
  await expect(page.locator('tbody tr', { hasText: 'Date lookup fixture' })).toHaveCount(1);

  await page.goto('/');
  const picker = page.getByRole('form', { name: 'Find a day' });
  await picker.getByLabel('Go to date').fill(recorded);
  await expect(page).toHaveURL('/');
  await picker.getByRole('button', { name: 'Open day', exact: true }).click();
  await expect(page).toHaveURL(`/days/${recorded}`);
  await expect(page.getByRole('table', { name: /^Expenses recorded for / })).toContainText(
    'Date lookup fixture',
  );
  await expect(picker.getByLabel('Go to date')).toHaveValue(recorded);

  const historical = '2000-01-15';
  await picker.getByLabel('Go to date').fill(historical);
  await picker.getByRole('button', { name: 'Open day', exact: true }).click();
  await expect(page).toHaveURL(`/days/${historical}`);
  // The title reads "15 January 2000" and carries the calendar date it names.
  await expect(
    page.getByRole('heading', { level: 1 }).locator(`time[datetime="${historical}"]`),
  ).toHaveText('15 January 2000');
});

test('the analysis pages say where they sit and name days in words', async ({ page }) => {
  await signIn(page);
  for (const path of ['/reports', '/expenses', '/search', '/corrections']) {
    await page.goto(path);
    await expect.soft(page.locator('main .page-eyebrow'), path).toHaveText('Analysis');
  }
  // A range reads as a span of days, never as two ISO dates.
  await page.goto('/expenses?from=2000-01-03&to=2000-01-16');
  const head = page.locator('main .page-head').first();
  await expect(head).toContainText('3 Jan – 16 Jan 2000');
  await expect(head).not.toContainText('2000-01-03');
});

test('the trade pages say where they sit', async ({ page }) => {
  await signIn(page);
  for (const path of ['/stock', '/deliveries', '/deferred', '/invoices', '/bills', '/loans']) {
    await page.goto(path);
    await expect.soft(page.locator('main .page-eyebrow'), path).toHaveText('Trade');
  }
});

test('the admin pages say where they sit', async ({ page }) => {
  await signIn(page);
  for (const path of ['/periods', '/import', '/users', '/reference']) {
    await page.goto(path);
    await expect.soft(page.locator('main .page-eyebrow'), path).toHaveText('Admin');
  }
});

test('the menu is in sections, and Admin stays folded until it is wanted', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const nav = page.getByRole('navigation', { name: 'Main' });
  const periods = nav.getByRole('link', { name: 'Periods', exact: true });
  const admin = nav.locator('summary', { hasText: 'Admin' });

  // Folded, the whole menu fits a laptop screen: the account is in view.
  await expect(nav.getByRole('link', { name: 'Stock', exact: true })).toBeVisible();
  await expect(periods).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeInViewport({ ratio: 1 });

  // It opens on request, by keyboard as by mouse.
  await admin.focus();
  await page.keyboard.press('Enter');
  await expect(periods).toBeVisible();

  // On an admin page it is open without being asked, with the page marked.
  await page.goto('/reference');
  await expect(nav.getByRole('link', { name: 'Lists', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(periods).toBeVisible();
});

test("on a phone a section's name is a line above its links, not a cell among them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByRole('button', { name: 'Menu' }).click();
  const nav = page.getByRole('navigation', { name: 'Main' });
  const navBox = (await nav.boundingBox())!;
  for (const name of ['Daily', 'Trade', 'Analysis']) {
    const box = (await nav.locator('.rail-section', { hasText: name }).boundingBox())!;
    expect.soft(box.width, name).toBeGreaterThan(navBox.width - 2);
  }
});
