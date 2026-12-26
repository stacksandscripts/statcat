import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import { assertDevelopment, E2E_PORT } from './lib/ports';
import { loadTestEnvironment } from './tests/test-database';
import { FIRST_RUN_DATABASE, withDatabase } from './tests/fixtures/empty-install';

// Its own port, not PORT: `.env.test` copies PORT from `.env`, which is the
// development server's, and production's before that. See lib/ports.ts.
const port = Number(process.env.E2E_PORT ?? E2E_PORT);
assertDevelopment('the end-to-end suite', { port, cwd: process.cwd() });

// Before the suite starts — the web server, the global setup and every worker
// inherit this environment, so this is where the suite decides which database
// it may touch. It refuses anything that is not a "_test" database.
loadTestEnvironment();

const baseURL = `http://127.0.0.1:${port}`;

// First-run setup only opens on an install with no accounts, so its spec gets
// a server of its own, on the next port, over an empty database of its own
// (tests/fixtures/empty-install.ts). The spec builds and empties that database
// before it opens a page; the server connects only when asked.
const firstRunPort = port + 1;
const firstRunURL = `http://127.0.0.1:${firstRunPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  // Sweeps the far-future rows earlier runs left behind, so a run never finds
  // another run's data inside the range it is about to write to.
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'html' : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /(settings|shop-management|features|paid-features|bank|first-run)\.spec\.ts/,
    },
    // Renaming the business, adding and retiring shops, and switching features
    // change what every page and sign-in the other specs look at, so those
    // specs run on their own, one at a time, after all of them.
    {
      name: 'settings',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /(settings|shop-management|features|paid-features|bank)\.spec\.ts/,
      dependencies: ['chromium'],
      fullyParallel: false,
    },
    {
      name: 'first-run',
      use: { ...devices['Desktop Chrome'], baseURL: firstRunURL },
      testMatch: /first-run\.spec\.ts/,
      fullyParallel: false,
    },
  ],
  webServer: [
    {
      command: 'npm run start', // standalone server, matching the container
      url: `${baseURL}/api/health`,
      env: {
        ...(process.env as Record<string, string>),
        PORT: String(port),
        // The seeded owner and administrator sign in password-only, as every
        // spec's own sign-in expects. two-step.spec.ts turns it on for an
        // account of its own; the requirement itself is proved by the unit
        // and integration suites.
        TWO_STEP_REQUIRED_ROLES: '',
        // The suite's build is no release; it says it is one, so the page can
        // offer an update to a newer one (settings.spec.ts). Nothing on this
        // machine carries one out.
        STATCAT_VERSION: 'v0.0.1',
        // Bank balances need a key to be set up; one is made for each run.
        BANK_LINK_KEY: process.env.BANK_LINK_KEY ?? randomBytes(32).toString('hex'),
      },
      // Never a server it did not start. Reusing one meant a run on the install machine
      // drove whatever answered on the port: production, when that was 3000, or
      // the development server and its database. A busy port fails the run.
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run start',
      url: `${firstRunURL}/api/health`,
      env: {
        ...(process.env as Record<string, string>),
        PORT: String(firstRunPort),
        TWO_STEP_REQUIRED_ROLES: '',
        DATABASE_URL: withDatabase(process.env.DATABASE_URL!, FIRST_RUN_DATABASE),
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
