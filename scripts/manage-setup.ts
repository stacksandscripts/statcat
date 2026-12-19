/**
 * Issues the one-time code that opens first-run setup, from the command line.
 *
 *   npm run setup -- code
 *
 * Run on the install machine after migrating, while the install has no
 * accounts. It prints the code once, on this terminal only, and keeps nothing
 * but its hash; the owner types it on the /welcome page, which then creates
 * their account, the business, its shops and categories. Running it again
 * replaces the code and clears a lock left by wrong tries. Once any account
 * exists it refuses, and accounts are added from the Accounts page or with
 * `npm run user`.
 *
 * The install script (Phase 5) calls this same command.
 */
import process from 'node:process';
import { Pool } from 'pg';
import {
  issueSetupCode,
  SETUP_CODE_TTL_MS,
  SetupCodeError,
  WELCOME_PATH,
} from '../lib/setup/setup-code.ts';

try {
  process.loadEnvFile('.env');
} catch {
  // Fall through to the ambient environment.
}

const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('Set MIGRATION_DATABASE_URL or DATABASE_URL. See .env.example.');
  process.exit(1);
}

const USAGE = 'Usage: npm run setup -- code';
const pool = new Pool({ connectionString: url, max: 2 });

async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  if (command !== 'code') {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const code = await issueSetupCode(pool);
  const hours = SETUP_CODE_TTL_MS / (60 * 60 * 1000);
  console.log(
    [
      '',
      `  Setup code: ${code}`,
      '',
      `Open the dashboard at ${WELCOME_PATH} and type this code to set up the business.`,
      `It works once, for the next ${hours} hours. Five wrong tries lock setup for 15 minutes;`,
      'running this command again gives a new code and clears the lock.',
      '',
    ].join('\n'),
  );
}

try {
  await main();
} catch (error) {
  if (!(error instanceof SetupCodeError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
