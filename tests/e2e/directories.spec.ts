import { expect, test, type Page } from '@playwright/test';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

test('Lists searches the active list and returns from a record to the same results', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, MEMBER_EMAIL);
  await page.goto('/reference?kind=category');
  const search = page.getByRole('form', { name: 'Search list' });
  await search.getByRole('searchbox').fill('premises');
  await search.getByRole('button', { name: 'Search', exact: true }).click();

  const results = page.getByRole('table', { name: /expense category/ });
  await expect(results.getByRole('link', { name: 'Premises', exact: true })).toBeVisible();
  await expect(results.getByText('Packaging', { exact: true })).toHaveCount(0);
  await results.getByRole('link', { name: 'Premises', exact: true }).click();
  const record = page.getByRole('region', { name: 'Premises', exact: true });
  await expect(record.getByRole('form', { name: 'Rename Premises' })).toBeVisible();
  await expect(record.getByRole('form', { name: 'Move Premises' })).toBeVisible();
  await expect(record.getByRole('form', { name: /Merge Premises/ })).toHaveCount(0);
  await expect(results).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await record.getByRole('link', { name: 'Back to list' }).click();
  await expect(search.getByRole('searchbox')).toHaveValue('premises');
  expect(new URL(page.url()).searchParams.get('kind')).toBe('category');
  await expect(results.getByRole('link', { name: 'Premises', exact: true })).toBeVisible();

  const add = page.getByRole('button', { name: 'Add expense category', exact: true });
  await expect(page.getByRole('form', { name: 'Add an expense category' })).toBeHidden();
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add expense category', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name').fill('Draft category');
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await add.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('Draft category');
});

test('Accounts opens one matching account with sessions and role-appropriate actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/users');
  const search = page.getByRole('form', { name: 'Search accounts' });
  await search.getByRole('searchbox').fill(MEMBER_EMAIL);
  await search.getByRole('button', { name: 'Search', exact: true }).click();

  const accounts = page.getByRole('table', { name: /Every account/ });
  await expect(accounts.getByText(OWNER_EMAIL, { exact: true })).toHaveCount(0);
  await accounts.getByRole('link', { name: new RegExp(MEMBER_EMAIL) }).click();
  const detail = page.getByRole('region', { name: 'Account details' });
  await expect(detail.getByText(MEMBER_EMAIL, { exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Suspend access' })).toBeVisible();
  await expect(detail.getByRole('form', { name: 'Change role' })).toHaveCount(0);
  await expect(accounts).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await detail.getByRole('link', { name: 'Back to accounts' }).click();
  await expect(search.getByRole('searchbox')).toHaveValue(MEMBER_EMAIL);
  await expect(accounts.getByRole('link', { name: new RegExp(MEMBER_EMAIL) })).toBeVisible();
});

test('retiring a name from a list asks first, and backing away changes nothing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/reference?kind=category');
  const name = `Sundries ${Date.now()}`;
  await page.getByRole('button', { name: 'Add expense category', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add expense category', exact: true });
  await add.getByLabel('Name').fill(name);
  await add.getByRole('button', { name: 'Add expense category' }).click();
  await expect(add.getByRole('status')).toBeVisible();
  await add.getByRole('button', { name: 'Close' }).click();

  await page
    .getByRole('table', { name: /expense category/ })
    .getByRole('link', { name, exact: true })
    .click();
  const record = page.getByRole('region', { name, exact: true });
  await record.getByRole('button', { name: 'Retire', exact: true }).click();

  // The button on the page only asks, naming what is about to be retired.
  const ask = page.getByRole('dialog', { name: `Retire ${name}?` });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Keep in use' })).toBeFocused();
  await ask.getByRole('button', { name: 'Keep in use' }).click();
  await expect(ask).toBeHidden();
  await expect(record.getByRole('button', { name: 'Reactivate' })).toHaveCount(0);

  await record.getByRole('button', { name: 'Retire', exact: true }).click();
  await ask.getByRole('button', { name: `Retire ${name}` }).click();
  await expect(record.getByRole('button', { name: 'Reactivate' })).toBeVisible();
});

test('a record’s actions sit beside what they change, and adding an account ends with its button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  await page.goto('/users');

  // The button that creates the account is under the fields, not among them.
  await page.getByRole('button', { name: 'Add account' }).click();
  const add = page.getByRole('dialog', { name: 'Add an account' });
  const role = (await add.getByLabel('Role').boundingBox())!;
  const create = (await add.getByRole('button', { name: 'Create and get a link' }).boundingBox())!;
  expect(create.y).toBeGreaterThanOrEqual(role.y + role.height);
  // And it lines up with them, edge to edge.
  expect(Math.abs(create.x - role.x)).toBeLessThan(1);
  expect(Math.abs(create.width - role.width)).toBeLessThan(1);
  await add.getByRole('button', { name: 'Close' }).click();

  await page
    .getByRole('table', { name: /Every account/ })
    .getByRole('link', { name: new RegExp(MEMBER_EMAIL) })
    .click();
  const detail = page.getByRole('region', { name: 'Account details' });
  // Each action starts on the same line down the page as its neighbours,
  // instead of floating at the far right edge.
  const edges = await Promise.all(
    ['Suspend access', 'Issue a new link'].map(async (label) => {
      const box = (await detail.getByRole('button', { name: label }).boundingBox())!;
      return box.x;
    }),
  );
  const select = (await detail.getByLabel('Role', { exact: true }).boundingBox())!;
  expect(Math.abs(edges[0]! - edges[1]!)).toBeLessThan(1);
  expect(Math.abs(edges[0]! - select.x)).toBeLessThan(1);
  const panel = (await detail.boundingBox())!;
  expect(edges[0]!).toBeLessThan(panel.x + panel.width / 2);
});

test('on a short screen the menu brings the open admin page into view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/reference');
  await expect(
    page.getByRole('navigation').getByRole('link', { name: 'Lists', exact: true }),
  ).toBeInViewport({ ratio: 1 });
});

test('merging two names asks first, naming both, and only once one is chosen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, OWNER_EMAIL);
  await page.goto('/reference?kind=category');
  const stamp = Date.now();
  const [typo, kept] = [`Statonery ${stamp}`, `Stationery ${stamp}`];
  for (const name of [typo, kept]) {
    await page.getByRole('button', { name: 'Add expense category', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add expense category', exact: true });
    await add.getByLabel('Name').fill(name);
    await add.getByRole('button', { name: 'Add expense category' }).click();
    await expect(add.getByRole('status')).toBeVisible();
    await add.getByRole('button', { name: 'Close' }).click();
    await page.reload();
  }
  await page
    .getByRole('table', { name: /expense category/ })
    .getByRole('link', { name: typo, exact: true })
    .click();
  const record = page.getByRole('region', { name: typo, exact: true });
  await record.getByText('Merge with another expense category').click();

  // With nothing chosen there is nothing to ask about.
  await record.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const into = record.getByLabel('Merge into');
  const value = await into.locator('option', { hasText: kept }).getAttribute('value');
  await into.selectOption(value!);
  await record.getByRole('button', { name: 'Merge', exact: true }).click();
  const ask = page.getByRole('dialog', { name: `Merge ${typo} into ${kept}?` });
  await expect(ask.getByRole('button', { name: 'Keep them separate' })).toBeFocused();
  await ask.getByRole('button', { name: 'Keep them separate' }).click();
  await expect(record.getByRole('button', { name: 'Reactivate' })).toHaveCount(0);

  await record.getByRole('button', { name: 'Merge', exact: true }).click();
  await ask.getByRole('button', { name: `Merge into ${kept}` }).click();
  await expect(ask).toBeHidden();
});
