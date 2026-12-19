import { expect, test } from '@playwright/test';

/**
 * "Forgot your password?" on an install with no mail set up, which is how the
 * end-to-end server runs: the page says who can give a reset link, and offers
 * no form that would pretend to send one.
 */

test('the sign-in page links to the forgotten-password page, which says who to ask', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(/\/login\/forgot$/);
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
  await expect(page.getByText('Ask the owner or an administrator for a reset link.')).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveCount(0);

  await page.getByRole('link', { name: 'Back to sign in' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

for (const width of [1280, 390]) {
  test(`the sign-in and forgotten-password pages lead with Statcat's logo, centred (${width}px)`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    for (const path of ['/login', '/login/forgot']) {
      await page.goto(path);
      const sign = page.locator('.signin-sign');
      const logo = sign.getByRole('img', { name: 'Statcat' });
      await expect(logo).toBeVisible();
      await expect(logo).toHaveJSProperty('complete', true);
      const signBox = (await sign.boundingBox())!;
      const logoBox = (await logo.boundingBox())!;
      const offCentre = logoBox.x + logoBox.width / 2 - (signBox.x + signBox.width / 2);
      expect(Math.abs(offCentre), `${path} logo off centre by ${offCentre}px`).toBeLessThan(2);
      // Without an uploaded logo the business's initial would only repeat the name.
      await expect(sign.locator('.brand-mark')).toHaveCount(0);
      // The suite's install is unnamed, so its name is Statcat's: the logo says
      // it, and the heading is kept for screen readers only.
      const heading = sign.getByRole('heading', { level: 1, name: 'Statcat' });
      await expect(heading).toHaveCount(1);
      expect((await heading.boundingBox())!.width).toBeLessThanOrEqual(1);
    }
    await context.close();
  });
}
