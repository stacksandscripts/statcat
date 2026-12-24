import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { farFutureDate } from './dates';
import { openFinancialForm } from './financial-actions';
import { choosePayee } from './payee';
import { OWNER_EMAIL } from './seed-users';
import { signIn } from './sign-in';

/**
 * What a page can do, on a phone.
 *
 * Every action used to show at once: three outlined buttons across a section's
 * heading, and under each row of a table two more, one a button and one an
 * underlined link. Now each heading has one solid button, the less common ways
 * to do the same are a tap away in a sheet, and a row opens to its details and
 * what can be done with it. Every name and figure is invented.
 */

const PHONE = { width: 390, height: 844 };

/** The card under a heading. */
const panel = (page: Page, title: string): Locator =>
  page.locator('.table-wrap', { has: page.getByRole('heading', { name: title, exact: true }) });

/**
 * The buttons in sight within a heading, by how they are drawn: solid, in the
 * app's action colour; soft, on the quiet fill; or anything else.
 */
function buttonLooks(head: Locator): Promise<{ solid: string[]; soft: string[]; other: string[] }> {
  return head.evaluate((el) => {
    const probe = document.createElement('i');
    el.append(probe);
    const fill = (token: string) => {
      probe.style.background = `var(${token})`;
      return getComputedStyle(probe).backgroundColor;
    };
    const [solid, soft] = [fill('--action'), fill('--soft')];
    probe.remove();
    const looks = { solid: [] as string[], soft: [] as string[], other: [] as string[] };
    for (const control of el.querySelectorAll<HTMLElement>('button, a.button')) {
      if (control.closest('dialog') || !control.checkVisibility()) continue;
      const is = getComputedStyle(control).backgroundColor;
      const look = is === solid ? 'solid' : is === soft ? 'soft' : 'other';
      looks[look].push(control.getAttribute('aria-label') ?? control.textContent!.trim());
    }
    return looks;
  });
}

/** Records one expense with a note on the page's day, and leaves the dialog. */
async function recordExpense(page: Page, note: string): Promise<Locator> {
  await openFinancialForm(page, 'Add an expense');
  const form = page.getByRole('form', { name: 'Add an expense' });
  await form.getByLabel('Category').selectOption({ label: 'Delivery' });
  await choosePayee(form);
  await form.getByLabel('Amount').fill('42.00');
  await form.getByLabel('Notes').fill(note);
  await form.getByRole('button', { name: /^Record expense/ }).click();
  await expect(form.getByRole('status')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add an expense' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  const row = page.locator('tbody tr', { hasText: note });
  await expect(row).toHaveCount(1);
  return row;
}

test('a section offers one main button, and its other ways in a sheet', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page, OWNER_EMAIL);
  await page.goto(`/days/${farFutureDate('daily-workflow')}`);

  const sales = panel(page, 'Product sales');
  const more = sales.getByRole('button', { name: 'More ways to record a sale' });
  await expect(more).toBeVisible();
  expect(await buttonLooks(sales.locator('.panel-head'))).toEqual({
    solid: ['Record sale', 'More ways to record a sale'],
    soft: [],
    other: [],
  });
  await expect(sales.getByRole('button', { name: 'Other sale', exact: true })).toBeHidden();

  // The sheet opens the same dialog the desk's button does, and closing that
  // one leaves the keyboard where it began.
  await more.click();
  const sheet = page.getByRole('dialog', { name: 'Record a sale another way' });
  await sheet.getByRole('link', { name: /^Other sale/ }).click();
  await expect(sheet).toBeHidden();
  const other = page.getByRole('dialog', { name: 'Add a sale without stock' });
  await expect(other).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(other).toBeHidden();
  await expect(more).toBeFocused();

  // Tapping beside the sheet puts it away.
  await more.click();
  await expect(sheet).toBeVisible();
  await page.mouse.click(PHONE.width / 2, 40);
  await expect(sheet).toBeHidden();
});

test('a recorded entry opens to its details and what can be done with it', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page, OWNER_EMAIL);
  await page.goto(`/days/${farFutureDate('daily-workflow')}`);
  const note = `Van hire ${randomUUID().slice(0, 6)}`;
  const row = await recordExpense(page, note);
  const correct = row.getByRole('link', { name: 'Correct or void' });

  await expect(row).toContainText('$42.00');
  await expect(row.getByText(note)).toBeHidden();
  await expect(correct).toBeHidden();

  // A tap anywhere on the row opens it, and another closes it.
  const box = (await row.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 12);
  await expect(row.getByText(note)).toBeVisible();
  await expect(correct).toBeVisible();
  const again = (await row.boundingBox())!;
  await page.mouse.click(again.x + again.width / 2, again.y + 12);
  await expect(correct).toBeHidden();

  // The same by keyboard, under a name that says which entry it is.
  const fold = row.getByRole('checkbox', { name: /^Details of Delivery/ });
  await fold.focus();
  await page.keyboard.press('Space');
  await expect(correct).toBeVisible();
  expect((await correct.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await correct.click();
  await expect(page.getByRole('heading', { name: 'Correct or void the expense' })).toBeVisible();
});

test('at a desk a row shows everything, with nothing to open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  await page.goto(`/days/${farFutureDate('daily-workflow')}`);
  const note = `Van hire ${randomUUID().slice(0, 6)}`;
  const row = await recordExpense(page, note);
  await expect(row.getByText(note)).toBeVisible();
  await expect(row.getByRole('link', { name: 'Correct or void' })).toBeVisible();
  await expect(row.getByRole('checkbox')).toBeHidden();
  const sales = panel(page, 'Product sales');
  await expect(sales.getByRole('button', { name: 'Other sale', exact: true })).toBeVisible();
  await expect(sales.getByRole('button', { name: 'More ways to record a sale' })).toBeHidden();
});

test('a row with a page of its own opens it wherever it is tapped', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page, OWNER_EMAIL);
  await page.goto('/users');
  const row = panel(page, 'Who has access').locator('tbody tr').first();
  const box = (await row.boundingBox())!;
  // Clear of the name, the state and the link itself.
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height - 8);
  await expect(page).toHaveURL(/\/users\?account=/);
});

const PAGES = [
  '/',
  '/stock',
  '/invoices',
  '/bills',
  '/deferred',
  '/loans',
  '/money-in',
  '/expenses',
  '/pay',
  '/users',
  '/reference',
  '/periods',
  '/backups',
  '/ai',
] as const;

for (const width of [320, 390]) {
  test(`at ${width}px each heading has one main button at most, and no page runs off the side`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, OWNER_EMAIL);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${path} is no wider than the phone`,
      ).toBeLessThanOrEqual(width);
      for (const head of await page.locator('.page-head, .panel-head').all()) {
        const looks = await buttonLooks(head);
        const main = looks.solid.filter((name) => !name.startsWith('More '));
        expect(main.length, `${path}: ${main.join(', ')}`).toBeLessThanOrEqual(1);
        expect(looks.other, `${path}: neither the main button nor a soft one`).toEqual([]);
      }
    }
  });
}
