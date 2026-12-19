import { existsSync } from 'node:fs';
import process from 'node:process';

/**
 * Which database the tests may touch, decided in one place.
 *
 * The test suites are not gentle. The end-to-end setup turns off the no-delete
 * and append-only triggers to sweep rows, deletes every buyer, brand and strain
 * nothing references, and seeds an active owner account. The integration suites
 * create accounts and leave some behind.
 *
 * They used to do all of that to whatever database `.env` named — which on the
 * install machine is the development database, on the machine production will run from.
 * The security review found an active owner there, `e2e-owner@authtest.local`,
 * whose password was committed to this repository, among 802 test accounts; and
 * found that a run would delete real buyers who had not yet been sold to. Pointed
 * at a production `.env`, it would have done the same to the books.
 *
 * So the tests now read `.env.test`, never `.env`, and refuse to start unless
 * two independent things are true: every database URL names a database ending
 * in `_test`, and `STATCAT_TEST_DATABASE=1` is set. Either alone is an accident
 * waiting to happen; both together are a decision. `npm run test:db` creates
 * the test database and the file.
 */

export const TEST_ENV_FILE = '.env.test';
export const OPT_IN = 'STATCAT_TEST_DATABASE';

const URL_KEYS = ['MIGRATION_DATABASE_URL', 'DATABASE_URL'] as const;

/** The database a connection string names, or null if it cannot be read. */
export function databaseName(url: string): string | null {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
    return name === '' ? null : name;
  } catch {
    return null;
  }
}

/**
 * Everything wrong with an environment, as sentences.
 *
 * Pure, so the rule can be tested without a database. Names databases and
 * variables, never URLs: a connection string carries a password.
 */
export function testDatabaseProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  const present = URL_KEYS.filter((key) => env[key]);

  if (present.length === 0) {
    problems.push(`Neither ${URL_KEYS.join(' nor ')} is set.`);
  }

  for (const key of present) {
    const name = databaseName(env[key]!);
    if (name === null) {
      problems.push(`${key} does not name a database.`);
    } else if (!name.endsWith('_test')) {
      problems.push(`${key} names the database "${name}", which does not end in "_test".`);
    }
  }

  if (env[OPT_IN] !== '1') {
    problems.push(`${OPT_IN} is not set to 1.`);
  }

  return problems;
}

/**
 * Loads the test environment and refuses to continue if it is not one.
 *
 * `.env.test` is loaded when present. Variables already in the environment win
 * — `process.loadEnvFile` never overrides — which is what lets CI supply its own.
 * A shell that exported a development URL is therefore caught here too.
 */
export function loadTestEnvironment(): void {
  if (existsSync(TEST_ENV_FILE)) process.loadEnvFile(TEST_ENV_FILE);

  const problems = testDatabaseProblems(process.env);
  if (problems.length > 0) {
    throw new Error(
      [
        'Refusing to run tests: this is not a test database.',
        ...problems.map((problem) => `  - ${problem}`),
        '',
        'The suites delete rows, bypass append-only guards and seed accounts, so they',
        `only run against a database ending in "_test", with ${OPT_IN}=1.`,
        `Run \`npm run test:db\` to create one and write ${TEST_ENV_FILE}.`,
      ].join('\n'),
    );
  }

  // The suites date their entries in years no real day reaches, so their rows
  // can be told from anything else and swept. An install refuses a date more
  // than a few days ahead (SC040, migration 0004), so every connection the
  // tests open, and the servers the end-to-end run starts, lift that limit
  // here. The rule itself is tested with the limit put back
  // (tests/integration/ledger-invariants.test.ts).
  if (!process.env.PGOPTIONS?.includes(FAR_DATES)) {
    process.env.PGOPTIONS = [process.env.PGOPTIONS, FAR_DATES].filter(Boolean).join(' ');
  }
}

/** A century of days, as a libpq option every test connection carries. */
const FAR_DATES = '-c statcat.entry_days_ahead=99999';
