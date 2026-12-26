import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { openAdminMenu } from './menu';
import { ADMIN_EMAIL, MEMBER_EMAIL, OWNER_EMAIL } from './seed-users';
import { signIn } from './sign-in';

/**
 * The business settings, as the owner changes them (Phase 1).
 *
 * Renaming the business changes every page, file name and export, so this
 * spec runs in its own project after every other spec (playwright.config.ts),
 * puts the settings back when it is done, and the global setup clears them
 * before each run in case it did not.
 */

const NAME = 'Invented Goods Company';
const SHORT = 'Invented';

/** A 1x1 PNG, built here rather than read from disk. */
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d49444154789c63d0aa48fb0f0003e00208c695c9dc0000000049454e44ae426082',
  'hex',
);

async function save(page: Page, name: string, shortName: string): Promise<void> {
  await page.goto('/settings');
  const form = page.getByRole('form', { name: 'Business settings' });
  await form.getByLabel('Business name').fill(name);
  await form.getByLabel('Short name (optional)').fill(shortName);
  await form.getByRole('button', { name: 'Save settings' }).click();
  await expect(form.getByRole('status')).toHaveText('Settings saved.');
}

async function body(download: import('@playwright/test').Download): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

test.describe.configure({ mode: 'serial' });

test('only the owner may open the settings', async ({ browser }) => {
  for (const email of [ADMIN_EMAIL, MEMBER_EMAIL]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, email);
    await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
    const response = await page.goto('/settings');
    expect(response?.status(), email).toBe(403);
    await context.close();
  }
});

/** Stands in for the install machine, which writes how an update is going. */
async function machine(work: (db: Pool) => Promise<unknown>): Promise<void> {
  const db = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  try {
    await work(db);
  } finally {
    await db.end();
  }
}

async function sweepUpdates(db: Pool): Promise<void> {
  await db.query('ALTER TABLE update_requests DISABLE TRIGGER update_requests_no_delete');
  await db.query('DELETE FROM update_requests');
  await db.query('ALTER TABLE update_requests ENABLE TRIGGER update_requests_no_delete');
  await db.query('DELETE FROM release_checks');
}

test('the owner sees which Statcat version runs', async ({ page }) => {
  await machine(sweepUpdates);
  await signIn(page, OWNER_EMAIL);
  await page.goto('/settings');
  const panel = page.getByRole('region', { name: 'Statcat version' });
  // Nothing has recorded a release check, so there is no update to announce.
  await expect(panel.getByText('v0.0.1', { exact: true })).toBeVisible();
  await expect(panel.getByText('No release check has succeeded yet.')).toBeVisible();
  await expect(page.getByText(/is available/)).toHaveCount(0);
});

test('the owner updates Statcat from Settings, and sees how it goes', async ({ page }) => {
  const found = (canUpdate: boolean) =>
    machine((db) =>
      db.query(
        `INSERT INTO release_checks (current_version, latest_version, status, can_update)
         VALUES ('v0.0.1', 'v0.0.2', 'ok', $1)`,
        [canUpdate],
      ),
    );
  const going = (set: string) => machine((db) => db.query(`UPDATE update_requests SET ${set}`));

  await machine(sweepUpdates);
  try {
    // A machine that would not answer the button does not show it.
    await found(false);
    await signIn(page, OWNER_EMAIL);
    await page.goto('/settings');
    await expect(page.getByText('Statcat v0.0.2 is available.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Update now' })).toHaveCount(0);

    await found(true);
    await page.reload();
    await page.getByRole('button', { name: 'Update now' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update to Statcat v0.0.2?' });
    await expect(dialog.getByRole('button', { name: 'Not now' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Update to v0.0.2' }).click();

    const card = page.getByRole('region', { name: 'Updating to Statcat v0.0.2' });
    await expect(card.getByRole('status')).toHaveText(/Waiting for the install machine/);

    // The page follows along without being touched.
    await going(`status = 'running', stage = 'backing_up', started_at = now()`);
    await expect(card.getByRole('listitem').filter({ hasText: 'Back up' })).toHaveAttribute(
      'aria-current',
      'step',
    );
    await going(`stage = 'installing'`);
    await expect(card.getByRole('status')).toHaveText(/closes for a minute or two now/);
    await page.route('**/api/update', (route) => route.abort());
    await expect(card.getByRole('status')).toHaveText(/Statcat is restarting/);
    await page.unroute('**/api/update');

    await going(`status = 'failed', outcome = 'rolled_back', finished_at = now()`);
    await expect(page.getByText(/the version before was put back/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  } finally {
    await machine(sweepUpdates);
  }
});

test('the owner renames the business, and every page and file follows', async ({ page }) => {
  await signIn(page, OWNER_EMAIL);
  await openAdminMenu(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL('/settings');
  await expect(page).toHaveTitle('Settings — Statcat');

  try {
    await save(page, NAME, SHORT);

    // The menu shows the full name; the tab, with less room, the short one.
    await expect(page.locator('.rail .brand')).toContainText(NAME);
    await expect(page).toHaveTitle(`Settings — ${SHORT}`);

    // On a phone the header shows the short name, but the link home is still
    // named by the full one. It had no name at all there: the full name was
    // hidden and the short one aria-hidden (UI review, 2026-12-19).
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('link', { name: NAME, exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });

    // A logo takes the initial's place in the menu.
    const logo = page.getByRole('form', { name: 'Upload a logo' });
    await logo.getByLabel('Logo image').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await logo.getByRole('button', { name: 'Upload logo' }).click();
    await expect(logo.getByRole('status')).toHaveText('Logo saved.');
    await expect(page.locator('.rail img.brand-logo')).toBeVisible();
    // And on the browser tab and the home screen, in place of Statcat's cat.
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^\/api\/logo\?v=/);
    const manifest = await (await page.request.get('/manifest.webmanifest')).json();
    expect(manifest.icons[0].src).toMatch(/^\/api\/logo\?v=/);
    const served = await page.request.get('/api/logo');
    expect(served.status()).toBe(200);
    expect(served.headers()['content-type']).toBe('image/png');

    // A WebP logo is saved as a PNG, which the PDFs can draw.
    const webp = Buffer.from(
      (
        await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 40;
          canvas.height = 20;
          canvas.getContext('2d')!.fillRect(0, 0, 40, 20);
          return canvas.toDataURL('image/webp');
        })
      ).split(',')[1]!,
      'base64',
    );
    expect(webp.subarray(8, 12).toString('latin1')).toBe('WEBP');
    await logo.getByLabel('Replace the logo').setInputFiles({
      name: 'logo.webp',
      mimeType: 'image/webp',
      buffer: webp,
    });
    await logo.getByRole('button', { name: 'Upload logo' }).click();
    await expect(logo.getByRole('status')).toHaveText('Logo saved.');
    const converted = await page.request.get('/api/logo');
    expect(converted.headers()['content-type']).toBe('image/png');
    expect((await converted.body()).subarray(1, 4).toString('latin1')).toBe('PNG');

    // The exports carry the name too.
    await page.goto('/reports?from=2026-01-01&to=2026-01-02&group=day');
    let downloading = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Export CSV' }).click();
    let download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^invented-goods-company-north-day-/);
    expect((await body(download)).toString('utf8')).toContain(NAME);

    downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^invented-goods-company-north-/);
    expect((await body(download)).toString('latin1')).toContain(`(${NAME}`);

    // And the sign-in page, before anyone has signed in.
    const anonymous = await page.context().browser()!.newContext();
    const signInPage = await anonymous.newPage();
    await signInPage.goto('/login');
    await expect(signInPage.getByRole('heading', { level: 1 })).toHaveText(NAME);
    // The logo heads the business's sign, beside its name.
    await expect(
      signInPage.getByRole('region', { name: NAME }).locator('img.brand-logo'),
    ).toBeVisible();
    await anonymous.close();

    // Taking the logo down puts the initial back.
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Remove logo' }).click();
    // Taking it down asks first.
    await page
      .getByRole('dialog', { name: 'Remove the logo?' })
      .getByRole('button', { name: 'Remove the logo', exact: true })
      .click();
    await expect(page.locator('.rail .brand-mark')).toHaveAttribute('data-initial', 'I');
  } finally {
    await save(page, 'Statcat', '');
  }
  await expect(page.locator('.rail .brand')).toContainText('Statcat');
});

/** The date and hour where a timezone's clock is now: "2031-06-19", 3. */
function clockIn(zone: string, now = new Date()): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find((each) => each.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) };
}

function dayBefore(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

test('a day that ends after midnight keeps the small hours on the night before', async ({
  page,
}) => {
  await signIn(page, OWNER_EMAIL);
  await page.goto('/settings');
  const form = page.getByRole('form', { name: 'Business settings' });
  const timezone = form.getByLabel('Timezone');
  const dayEnds = form.getByLabel('The day ends at');
  const before = await timezone.inputValue();
  await expect(dayEnds).toHaveValue('0');

  // A timezone offered where it is now between 2am and 8am, so a day that
  // ends at 11am is still last night's, however long the suite takes.
  const zones = await timezone
    .locator('option')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  const zone = zones.find((each) => {
    const { hour } = clockIn(each);
    return hour >= 2 && hour <= 8;
  });
  expect(zone, 'a timezone in the small hours').toBeDefined();
  const calendar = clockIn(zone!).date;
  const menuToday = () =>
    page.getByRole('link', { name: 'Record today' }).first().getAttribute('href');

  try {
    // Ending at midnight, "today" is the calendar day there.
    await timezone.selectOption(zone!);
    await form.getByRole('button', { name: 'Save settings' }).click();
    await expect(form.getByRole('status')).toHaveText('Settings saved.');
    expect(await menuToday()).toBe(`/days/${calendar}`);

    // Ending at 11am, it is still the night before.
    await page
      .getByRole('form', { name: 'Business settings' })
      .getByLabel('The day ends at')
      .selectOption({ label: '11:00 am' });
    await page
      .getByRole('form', { name: 'Business settings' })
      .getByRole('button', { name: 'Save settings' })
      .click();
    await expect(
      page.getByRole('form', { name: 'Business settings' }).getByRole('status'),
    ).toHaveText('Settings saved.');
    await page.reload();
    await expect(
      page.getByRole('form', { name: 'Business settings' }).getByLabel('The day ends at'),
    ).toHaveValue('11');
    expect(await menuToday()).toBe(`/days/${dayBefore(calendar)}`);
  } finally {
    await page.goto('/settings');
    const reset = page.getByRole('form', { name: 'Business settings' });
    await reset.getByLabel('Timezone').selectOption(before);
    await reset.getByLabel('The day ends at').selectOption('0');
    await reset.getByRole('button', { name: 'Save settings' }).click();
    await expect(reset.getByRole('status')).toHaveText('Settings saved.');
  }
});
