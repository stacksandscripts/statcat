import { openFinancialForm } from './financial-actions';
import { pdfText } from '../unit/pdf-text';
import { expect, test, type Page } from '@playwright/test';
import { formatDay } from '../../lib/reporting/days';
import { farFutureDate } from './dates';
import { signInShop } from './shop-choice';
import { ADMIN_EMAIL } from './seed-users';
import { choosePayee } from './payee';
import { chooseProduct, chooseSize, E2E_PRODUCT } from './product';
import { openRange, rangeButton } from './range';

/**
 * The reporting dashboard as a member uses it.
 *
 * The figures asserted here come from entries these tests create on their own
 * far-future dates, so the assertions do not depend on whatever else is in the
 * database.
 */

const MEMBER_EMAIL = process.env.E2E_MEMBER_EMAIL ?? 'e2e-member@authtest.local';
const PASSWORD = process.env.E2E_PASSWORD!; // generated per run by global-setup.ts

/** A day of this spec's own; see dates.ts. */
const nextDate = () => farFutureDate('reports');

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(MEMBER_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

async function recordDay(page: Page, date: string): Promise<void> {
  await page.goto(`/days/${date}`);
  await page
    .getByRole('form', { name: 'Record counter revenue' })
    .getByLabel('Counted total')
    .fill('200.00');
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  await openFinancialForm(page, 'Add a product sale');
  await chooseProduct(page.getByRole('form', { name: 'Add a product sale' }));
  await chooseSize(page.getByRole('form', { name: 'Add a product sale' }), 'QP');
  await page.getByRole('form', { name: 'Add a product sale' }).getByLabel('Quantity').fill('2');
  await page
    .getByRole('form', { name: 'Add a product sale' })
    .getByLabel('Unit price')
    .fill('25.00');
  await page.getByRole('button', { name: /^Record sale at / }).click();
  await expect(page.getByRole('cell', { name: E2E_PRODUCT.variety })).toBeVisible();

  await expect(
    page.getByRole('form', { name: 'Add a product sale' }).getByRole('status'),
  ).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add a product sale' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await openFinancialForm(page, 'Add an expense');
  await page.getByRole('form', { name: 'Add an expense' }).getByLabel('Amount').fill('50.00');
  await page
    .getByRole('form', { name: 'Add an expense' })
    .getByLabel('Category')
    .selectOption({ label: 'Premises' });
  await choosePayee(page.getByRole('form', { name: 'Add an expense' }));
  await page.getByRole('button', { name: /^Record expense at / }).click();
  await expect(page.getByRole('cell', { name: 'Premises' })).toBeVisible();
}

test('the report totals match what was entered', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);

  await page.goto(`/reports?from=${date}&to=${date}&group=day`);

  // Counter 200.00 + bulk 2 x 25.00 = 50.00, so revenue 250.00; net 200.00.
  const totals = page.getByLabel('Totals for the selected range');
  await expect(totals).toContainText('$250.00');
  await expect(totals).toContainText('$200.00');
  await expect(totals).toContainText('$50.00');
});

test('the day averages leave product sales out', async ({ page }) => {
  // A product sale comes in at another price point, so it skewed the average
  // and the best day. The counter took 200.00 of the day's 250.00.
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);
  await page.goto(`/reports?from=${date}&to=${date}&group=day`);

  const breakdown = page.getByLabel('Breakdown for the selected range');
  await expect(breakdown).toContainText('1 with counter sales');
  await expect(breakdown).toContainText('$200.00');
  await expect(breakdown).not.toContainText('$250.00');
});

test('every chart has a table carrying the same figures', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);
  await page.goto(`/reports?from=${date}&to=${date}&group=day`);

  await expect(page.getByRole('img', { name: /Revenue by period/ })).toBeVisible();
  const table = page.getByRole('table').first();
  await expect(table).toContainText(formatDay(date));
  await expect(table).toContainText('$250.00');
});

test('grouping by week names the period by its dates, across New Year', async ({ page }) => {
  await signIn(page);
  // 2027-01-01 falls in the ISO week running Mon 28 Dec 2026 to Sun 3 Jan 2027.
  await page.goto('/reports?from=2027-01-01&to=2027-01-01&group=week');
  await expect(page.getByRole('table').first()).toContainText('28 Dec 2026 – 3 Jan 2027');
});

test('a closed day shows its weekday and that it was closed, and why on its own page', async ({
  page,
}) => {
  const closed = nextDate();
  await signIn(page);
  await page.goto(`/days/${closed}`);
  const form = page.getByRole('form', { name: 'Record counter revenue' });
  await form.getByLabel('Counted total').fill('0.00');
  await form.getByLabel('Notes').fill('Closed for a family event');
  await page.getByRole('button', { name: 'Record revenue' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  await page.goto(`/reports?from=${closed}&to=${closed}&group=day`);
  const row = page
    .getByRole('table')
    .first()
    .getByRole('row', { name: new RegExp(formatDay(closed)) });
  await expect(row).toContainText('Closed');
  // The note itself is the day's, shown on its page rather than down the report.
  await expect(row).not.toContainText('Closed for a family event');
  await row.getByRole('link').click();
  await expect(page.getByLabel('Recorded counter revenue')).toContainText(
    'Closed for a family event',
  );
});

test('a period clipped by the range is marked partial', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports?from=2027-01-01&to=2027-01-01&group=week');
  // The week began on 2026-12-28, before the range, so the figure is incomplete.
  await expect(page.getByRole('table').first()).toContainText('partial');
});

test('a reversed range is corrected and explained rather than returning nothing', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/reports?from=2026-03-31&to=2026-03-01&group=day');
  await expect(page.getByRole('status')).toContainText('wrong way round');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reports');
});

test('last week and all time are offered as quick ranges', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports');

  await openRange(page);
  await page.getByRole('link', { name: /^Last week/ }).click();
  await expect(page).toHaveURL(/group=day/);
  // Monday to Sunday, whatever day the test runs.
  await expect(page.getByLabel('From', { exact: true })).toHaveValue(/\d{4}-\d{2}-\d{2}/);
  const from = await page.getByLabel('From', { exact: true }).inputValue();
  const to = await page.getByLabel('To', { exact: true }).inputValue();
  expect(new Date(`${from}T00:00:00Z`).getUTCDay()).toBe(1);
  expect(new Date(`${to}T00:00:00Z`).getUTCDay()).toBe(0);

  await openRange(page);
  const allTime = page.getByRole('link', { name: /^All time/ });
  const firstRecorded = new URL((await allTime.getAttribute('href'))!, page.url()).searchParams.get(
    'from',
  );
  await allTime.click();
  await expect(rangeButton(page)).toContainText('All time');
  await openRange(page);
  await expect(allTime).toHaveAttribute('aria-current', 'true');
  // The whole history: the range starts at the first entry, never trimmed by the cap.
  await expect(page.getByLabel('From', { exact: true })).toHaveValue(firstRecorded!);
});

test('quick ranges change the report', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports');
  await openRange(page);
  await page.getByRole('link', { name: /^Year to date/ }).click();
  await expect(page).toHaveURL(/group=month/);
  await expect(page.getByLabel('Group by')).toHaveValue('month');
});

test('the CSV export downloads with its provenance and the right totals', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);

  await page.goto(`/reports?from=${date}&to=${date}&group=day`);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export CSV' }).click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toBe(`statcat-north-day-${date}-to-${date}.csv`);

  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const csv = Buffer.concat(chunks).toString('utf8');

  // Provenance, so a file that has been emailed around can still be placed.
  expect(csv).toContain('# Generated by,E2E Member');
  expect(csv).toContain(`# Range from,${date}`);
  expect(csv).toContain('# Grouping,day');
  // Money as a plain decimal, so the spreadsheet reads a number not a label.
  expect(csv).toContain('250.00');
  expect(csv).toContain('Total revenue,250.00');
  expect(csv).not.toContain('$');
});

test('the report downloads as a PDF', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);

  await page.goto(`/reports?from=${date}&to=${date}&group=day`);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toBe(`statcat-north-${date}-to-${date}.pdf`);

  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const pdf = Buffer.concat(chunks);

  // A real PDF, produced by the standalone server rather than in development.
  // pdfkit reads font metrics from disk, which is exactly the sort of thing
  // output tracing can leave behind.
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(1000);
  expect(pdf.subarray(-1024).toString('latin1')).toContain('%%EOF');
  // The app's own fonts, read from public/fonts/pdf by the standalone server.
  expect(pdf.toString('latin1')).toMatch(/\/BaseFont \/[A-Z]{6}\+Geist-Regular/);
  const text = pdfText(pdf);
  expect(text).toContain('Page 1 of 2');
  expect(text).not.toContain('Appendix: every day');
});

test('the PDF lists every day when asked', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);

  await page.goto(`/reports?from=${date}&to=${date}&group=day`);
  await page.getByLabel('Include every day').check();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  const download = await downloadPromise;
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  expect(pdfText(Buffer.concat(chunks))).toContain('Appendix: every day');
});

test('the PDF route refuses an unauthenticated request', async ({ browser }) => {
  const anonymous = await browser.newContext();
  const response = await anonymous.request.get('/api/reports/pdf?from=2026-01-01&to=2026-01-02', {
    maxRedirects: 0,
  });
  // Opened as a link: sent to sign in, and back to the file after.
  expect(response.status()).toBe(303);
  expect(response.headers()['location']).toMatch(/^\/login\?next=%2Fapi%2Freports%2Fpdf/);
  await anonymous.close();
});

test('the export refuses an unauthenticated request', async ({ browser }) => {
  const anonymous = await browser.newContext();
  const response = await anonymous.request.get(
    '/api/reports/export?from=2026-01-01&to=2026-01-02',
    {
      maxRedirects: 0,
    },
  );
  // A file endpoint sends someone signed out to sign in, never the file.
  expect(response.status()).toBe(303);
  expect(response.headers()['content-type'] ?? '').not.toMatch(/csv/);
  await anonymous.close();
});

test('headline totals and the revenue chart come before detailed report controls', async ({
  page,
}) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/reports?from=${date}&to=${date}&group=day`);
    const totals = page.getByRole('region', { name: 'Totals for the selected range', exact: true });
    const chart = page.getByRole('region', { name: 'Revenue by period', exact: true });
    const options = page.getByRole('region', { name: 'Report options', exact: true });
    await expect(totals.locator('.stat-label')).toHaveText(['Revenue', 'Expenses', 'Net']);
    await expect(totals.locator('.stat-value')).toHaveText(['$250.00', '$50.00', '$200.00']);
    await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeInViewport();
    await expect(totals).toBeInViewport({ ratio: 1 });
    await expect(chart.getByRole('img')).toBeInViewport({ ratio: 0.9 });
    expect((await totals.boundingBox())!.y).toBeLessThan((await chart.boundingBox())!.y);
    expect((await chart.boundingBox())!.y).toBeLessThan((await options.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );

    await page.getByRole('link', { name: 'Report options', exact: true }).click();
    await expect(options.getByRole('heading')).toBeFocused();
    // Grouping is set with the dates now, in the range picker.
    const range = (await openRange(page)).getByRole('form', { name: 'Report range' });
    await range.getByLabel('Group by').selectOption('week');
    await range.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`from=${date}&to=${date}&group=week`));
    await expect(chart).toContainText('One bar per ISO week');
    await expect(totals.locator('.stat-value')).toHaveText(['$250.00', '$50.00', '$200.00']);
  }
});

test('a member is not offered the accountant’s files', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Report options' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'For your accountant' })).toHaveCount(0);
});

test('an administrator downloads the counter revenue entry by entry', async ({ page }) => {
  const date = nextDate();
  await signIn(page);
  await recordDay(page, date);
  // The administrator takes over the browser.
  await page.context().clearCookies();

  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await page.goto(`/reports?from=${date}&to=${date}&group=day`);

  const files = page.getByRole('region', { name: 'For your accountant' });
  await expect(files.getByRole('link')).not.toHaveCount(0);
  const downloadPromise = page.waitForEvent('download');
  await files.getByRole('link', { name: 'Counter revenue' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`statcat-north-counter-${date}-to-${date}.csv`);

  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  const csv = Buffer.concat(chunks).toString('utf8');
  expect(csv).toContain('# Generated by,E2E Admin');
  expect(csv).toContain(`${date},200.00,`);
});
