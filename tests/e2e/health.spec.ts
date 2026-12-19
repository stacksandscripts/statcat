import { expect, test, type Page } from '@playwright/test';
import { OWNER_EMAIL } from './seed-users';
import { signInShop } from './shop-choice';

async function signInAsOwner(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await signInShop(page);
  await expect(page).toHaveURL('/');
}

// The dashboard itself requires a session; those journeys live in auth.spec.ts.

test('the health endpoint reports the service is up', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ status: 'ok' });
});

/**
 * The readiness probe, as something actually calls it.
 *
 * Its rules are covered by unit tests, which is the layer that proves them.
 * These cover the layer those cannot reach: that the route exists, answers,
 * and answers with the shape a probe is expected to read.
 */
test('the readiness endpoint gives anyone the verdict and nothing behind it', async ({
  request,
}) => {
  const response = await request.get('/api/health/ready');

  // 200, not 503. The database is up here; the backups have never run in CI, so
  // "degraded" is the honest answer and it must still be a serving one — a
  // stale backup restarting the container is the failure this endpoint exists
  // to avoid.
  expect(response.status()).toBe(200);

  // Which backups exist and when each last succeeded is for the people who
  // look after the install, not for whoever can reach the route.
  const body = await response.json();
  expect(Object.keys(body).sort()).toEqual(['status', 'time']);
  expect(['ready', 'degraded']).toContain(body.status);
});

test('the readiness endpoint gives the checks, without the innards, to the owner', async ({
  page,
}) => {
  await signInAsOwner(page);
  // Through the page, as a browser asks: the session cookie is Secure, which
  // the browser sends to 127.0.0.1 and the bare request client does not.
  const response = await page.goto('/api/health/ready');
  const body = await response!.json();

  const database = body.checks.find((check: { name: string }) => check.name === 'database');
  expect(database).toMatchObject({ name: 'database', state: 'ok' });

  // Never the detail column of backup_runs, which carries pgBackRest's own
  // error text and repository paths.
  for (const check of body.checks) {
    expect(Object.keys(check).sort()).toEqual(['detail', 'name', 'state']);
  }
  expect(JSON.stringify(body)).not.toMatch(/\/var\/lib|pgbackrest|s3|password|@/i);
});

test('liveness stays independent of readiness', async ({ request }) => {
  // The separation that matters: whatever readiness says about the database or
  // the backups, liveness answers only whether the web process is up. A restart
  // policy watching liveness must not act on a backup that has gone stale.
  const [live, ready] = await Promise.all([
    request.get('/api/health'),
    request.get('/api/health/ready'),
  ]);

  expect((await live.json()).status).toBe('ok');
  expect((await ready.json()).status).not.toBe('ok'); // 'ready' or 'degraded', never liveness' word
});
