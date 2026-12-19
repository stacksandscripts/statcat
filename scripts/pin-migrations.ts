/**
 * Pins the migrations a release ships: `npm run migrations:pin -- v0.2.0`.
 *
 * Run on development just before the release is merged into main and tagged.
 * It adds every migration in the journal that no earlier release pinned to
 * drizzle/released.json with its SHA-256, and from then on
 * tests/unit/released-migrations.test.ts fails if any of them changes. Commit
 * the file with the release.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { migrationHash, pinRelease, type ReleasedMigrations } from '../lib/migrations/released.ts';

const MANIFEST = 'drizzle/released.json';

const version = process.argv[2] ?? '';
const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {
  entries: { tag: string }[];
};
const released = JSON.parse(readFileSync(MANIFEST, 'utf8')) as ReleasedMigrations;

const files = journal.entries.map((entry) => `${entry.tag}.sql`);
const next = pinRelease(released, version, files, (file) =>
  migrationHash(readFileSync(`drizzle/${file}`)),
);

writeFileSync(MANIFEST, `${JSON.stringify(next, null, 2)}\n`);
const added = Object.keys(next[version] ?? {});
console.log(
  added.length > 0
    ? `Pinned ${added.length} migration(s) for ${version}: ${added.join(', ')}.`
    : `${version} ships no new migration; recorded it with none.`,
);
