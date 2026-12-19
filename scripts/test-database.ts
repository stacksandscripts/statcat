/**
 * Creates the database the test suites run against, and the file that names it.
 *
 *   npm run test:db
 *
 * The suites refuse to touch anything but a database ending in "_test" (see
 * tests/test-database.ts). This makes one next to the development database —
 * `statcat` gets `statcat_test` — and migrates it. It is safe to run repeatedly:
 * an existing database is migrated forward, and an existing .env.test is kept.
 *
 * .env.test is written as a copy of .env with exactly two changes: the database
 * URLs point at the test database, and STATCAT_TEST_DATABASE=1 is added. It is a
 * full copy because the code under test reads the rest of .env too. Same roles,
 * same passwords, different database — so no new secret is created, and nothing
 * here prints one. The file is written owner-only and is ignored by Git.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import pg from 'pg';

const SOURCE = '.env';
const TARGET = '.env.test';
const URL_KEYS = ['MIGRATION_DATABASE_URL', 'DATABASE_URL'];

function toTestUrl(url: string): string {
  const parsed = new URL(url);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!name.endsWith('_test')) parsed.pathname = `/${name}_test`;
  return parsed.toString();
}

function writeTestEnv(): void {
  if (existsSync(TARGET)) {
    console.log(`${TARGET} exists; leaving it as it is.`);
    return;
  }
  if (!existsSync(SOURCE)) {
    throw new Error(`No ${SOURCE} to derive ${TARGET} from. Copy .env.example first.`);
  }

  const seen = new Set<string>();
  const lines = readFileSync(SOURCE, 'utf8')
    .split('\n')
    .map((line) => {
      const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
      if (!match || !URL_KEYS.includes(match[1]!)) return line;
      seen.add(match[1]!);
      const value = match[2]!.replace(/^['"]|['"]$/g, '');
      return `${match[1]}=${toTestUrl(value)}`;
    });

  if (seen.size === 0) throw new Error(`${SOURCE} names no database URL.`);

  lines.push(
    '',
    '# Written by `npm run test:db`. The test suites refuse any database that is not',
    '# named *_test, and refuse even those without this line.',
    'STATCAT_TEST_DATABASE=1',
    '',
  );
  writeFileSync(TARGET, lines.join('\n'), { mode: 0o600 });
  console.log(`Wrote ${TARGET} (${[...seen].join(', ')} pointed at the test database).`);
}

async function createDatabase(ownerUrl: string): Promise<string> {
  const name = decodeURIComponent(new URL(ownerUrl).pathname.replace(/^\//, ''));
  if (!name.endsWith('_test')) throw new Error(`Refusing: "${name}" is not a test database.`);

  // CREATE DATABASE cannot run inside the database it creates, so connect to
  // the maintenance database on the same server, as the same owner.
  const maintenance = new URL(ownerUrl);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rows.length > 0) {
      console.log(`Database "${name}" exists.`);
    } else {
      // An identifier, so it cannot be a bind parameter; it was checked above to
      // end in _test and comes from the operator's own .env.
      await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
      console.log(`Created database "${name}".`);
    }
  } finally {
    await client.end();
  }
  return name;
}

async function main(): Promise<void> {
  writeTestEnv();
  process.loadEnvFile(TARGET);

  const ownerUrl = process.env.MIGRATION_DATABASE_URL;
  if (!ownerUrl) throw new Error(`${TARGET} has no MIGRATION_DATABASE_URL to create it with.`);
  const name = await createDatabase(ownerUrl);

  // drizzle.config.ts loads .env, but never over a variable already set, so the
  // test URL given here is the one it migrates.
  const result = spawnSync('npx', ['drizzle-kit', 'migrate'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
  });
  if (result.status !== 0) throw new Error(`Migrating "${name}" failed.`);
  console.log(`Migrated "${name}". The test suites will now run against it.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
