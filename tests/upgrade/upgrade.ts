/**
 * Upgrades a database holding books from the latest release to this checkout,
 * and fails if any figure moved.
 *
 * Every other check migrates an empty database, but a customer only ever
 * upgrades one full of their books. This builds the latest release's schema
 * from the migrations drizzle/released.json pins (which can never change, so
 * they are exactly what that release shipped), fills it from
 * tests/upgrade/seed.sql, reads its figures, migrates to this checkout with the
 * same migrator drizzle-kit uses, and compares. A migration that loses a row,
 * changes an amount, or changes how stock or interest is worked out fails here.
 *
 *   MIGRATION_DATABASE_URL=… STATCAT_TEST_DATABASE=1 \
 *     node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/upgrade/upgrade.ts
 *
 * The database must be empty and named *_test. CI runs it in the job "Upgrade
 * from the latest release".
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { pinnedFiles, type ReleasedMigrations } from '../../lib/migrations/released.ts';
import { compareFigures, readFigures } from './figures.ts';

interface Journal {
  entries: { idx: number; when: number; tag: string; version: string; breakpoints: boolean }[];
  [key: string]: unknown;
}

const say = (message: string) => process.stdout.write(`==> ${message}\n`);

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('Set MIGRATION_DATABASE_URL to an empty database named *_test.');
if (process.env.STATCAT_TEST_DATABASE !== '1') {
  throw new Error('Set STATCAT_TEST_DATABASE=1: this writes to the database it is given.');
}

const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as Journal;
const released = JSON.parse(readFileSync('drizzle/released.json', 'utf8')) as ReleasedMigrations;
const pinned = pinnedFiles(released);
const latest = Object.keys(released).at(-1);

// The latest release's migrations, alone, in a folder drizzle can read.
const releasedFolder = mkdtempSync(join(tmpdir(), 'statcat-released-'));
mkdirSync(join(releasedFolder, 'meta'));
const releasedEntries = journal.entries.slice(0, pinned.length);
if (releasedEntries.map((entry) => `${entry.tag}.sql`).join() !== pinned.join()) {
  throw new Error('drizzle/released.json does not match the start of the journal.');
}
for (const file of pinned) copyFileSync(join('drizzle', file), join(releasedFolder, file));
writeFileSync(
  join(releasedFolder, 'meta', '_journal.json'),
  JSON.stringify({ ...journal, entries: releasedEntries }),
);

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { rows: names } = await client.query<{ name: string }>('SELECT current_database() AS name');
  if (!names[0]!.name.endsWith('_test')) {
    throw new Error(`Refusing to use "${names[0]!.name}": it is not a test database.`);
  }
  const { rows: existing } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'r'`,
  );
  if (existing[0]!.n !== '0')
    throw new Error('The database must be empty to start from a release.');

  const db = drizzle(client);
  say(`Building ${latest}'s schema from its ${pinned.length} pinned migration(s)`);
  await migrate(db, { migrationsFolder: releasedFolder });

  // A release pinned before migration 0034 still refuses a new credit sale,
  // loan or billed invoice without a licence (SC048, migration 0012). The seed
  // is the books of an install that recorded them, so those three triggers
  // are set aside while it loads. From 0034 on they do not exist.
  const { rows: locks } = await client.query<{ on_table: string; name: string }>(
    `SELECT tgrelid::regclass::text AS on_table, tgname::text AS name FROM pg_trigger
      WHERE NOT tgisinternal AND tgname LIKE '%\\_licensed'`,
  );
  for (const lock of locks) {
    await client.query(`ALTER TABLE ${lock.on_table} DISABLE TRIGGER ${lock.name}`);
  }
  say('Filling it with tests/upgrade/seed.sql');
  await client.query(readFileSync('tests/upgrade/seed.sql', 'utf8'));
  for (const lock of locks) {
    await client.query(`ALTER TABLE ${lock.on_table} ENABLE TRIGGER ${lock.name}`);
  }
  await client.query(`SELECT set_config('app.actor_role', '', false)`);
  const before = await readFigures(client);

  const added = journal.entries.length - pinned.length;
  say(`Migrating to this checkout (${added} migration(s) newer than ${latest})`);
  await migrate(db, { migrationsFolder: 'drizzle' });

  const { rows: applied } = await client.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
  );
  const problems = compareFigures(before, await readFigures(client));
  if (applied[0]!.n !== journal.entries.length) {
    problems.unshift(
      `The database has ${applied[0]!.n} migration(s) applied; the journal has ${journal.entries.length}.`,
    );
  }

  if (problems.length > 0) {
    console.error(`The upgrade from ${latest} changed the books:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
  } else {
    say(`Upgrade from ${latest} kept all ${Object.keys(before).length} figures`);
  }
} finally {
  await client.end();
}
