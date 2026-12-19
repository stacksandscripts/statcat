import { expect, test, type Page } from '@playwright/test';
import { openAdminMenu } from './menu';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { E2E_PAYEE } from './payee';

/**
 * Importing a CSV file (Phase 5), as an administrator would: start from the
 * template, see every problem in a bad file with nothing saved, then import a
 * clean one and find its days recorded.
 *
 * Dated in 2197, after every spec's block (far-future.ts) and before
 * mobile.spec.ts's 2199, with a run of days per worker so a parallel worker or
 * a retry never lands on a day another wrote. The global setup sweeps them.
 */

const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

function importDay(n: number): string {
  const day = test.info().workerIndex * 10 + n;
  return new Date(Date.UTC(2197, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

async function checkFile(page: Page, kind: string, csv: string): Promise<void> {
  await page.getByLabel('The file holds').selectOption({ label: kind });
  await page.getByLabel('CSV file').setInputFiles({
    name: 'invented.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
}

test('an administrator imports days of revenue after fixing the problems the check found', async ({
  page,
}) => {
  const [first, second] = [importDay(1), importDay(2)];
  await signIn(page, ADMIN_EMAIL);
  await openAdminMenu(page);
  await page.getByRole('link', { name: 'Import' }).first().click();
  await expect(page.getByRole('heading', { name: 'Import', level: 1 })).toBeVisible();

  // The template is the heading row for this shop, and nothing else.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Daily revenue template' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('north-daily-revenue-template.csv');
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString('utf8')).toBe('\uFEFFDate,Amount,Notes\r\n');

  // A bad file: every problem listed by row, and nothing saved.
  await checkFile(page, 'Daily revenue', `Date,Amount,Notes\n${first},100,\n31/12/2197,abc,`);
  await expect(page.getByRole('heading', { name: '2 problems in invented.csv' })).toBeVisible();
  await expect(page.getByText('Date: "31/12/2197" is not a date in YYYY-MM-DD form')).toBeVisible();
  await expect(page.getByText('Amount: Enter a valid amount.')).toBeVisible();
  await expect(page.getByText('Nothing was saved.')).toBeVisible();

  // The fixed file: a preview, then the import.
  await checkFile(page, 'Daily revenue', `Date,Amount,Notes\n${first},100,\n${second},250.50,busy`);
  await expect(page.getByRole('heading', { name: 'Ready to import' })).toBeVisible();
  await expect(page.getByText(`invented.csv has 2 days, from ${first} to ${second}`)).toBeVisible();
  await page.getByRole('button', { name: /^Import 2 days/ }).click();
  await expect(page.getByRole('status')).toContainText('Imported 2 days');

  await page.goto(`/days/${second}`);
  await expect(page.getByText('$250.50').first()).toBeVisible();

  // The same days again are refused, row by row.
  await page.goto('/import');
  await checkFile(page, 'Daily revenue', `Date,Amount\n${first},1`);
  await expect(
    page.getByText(`Date: ${first} already has counter revenue recorded.`),
  ).toBeVisible();
});

test('an expenses file names payees as they are on the Lists page', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/import');
  await checkFile(
    page,
    'Expenses',
    `Date,Category,Paid to,Amount\n${importDay(3)},Delivery,Someone Unlisted,12\n${importDay(3)},Delivery,${E2E_PAYEE},12`,
  );
  await expect(
    page.getByText(
      'Paid to: there is no payee called "Someone Unlisted". Add them on the Lists page first.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ready to import' })).toHaveCount(0);
});

test('a member has no Import page', async ({ page }) => {
  await signIn(page, MEMBER_EMAIL);
  await expect(page.getByRole('link', { name: 'Import' })).toHaveCount(0);
  const response = await page.goto('/import');
  expect(response?.status()).toBe(403);
  const template = await page.goto('/api/import/template?kind=revenue');
  expect(template?.status()).toBe(403);
});
