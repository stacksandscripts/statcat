import { createHash } from 'node:crypto';

/**
 * Which migrations have shipped in a release, and the hash each shipped with.
 *
 * drizzle-kit decides what to run from the journal's `when` timestamps, not
 * from the files' contents. A migration edited after an install ran it is
 * never run again there, and one whose `when` is not newer than the last one
 * an install applied is skipped. Either way the install's schema quietly stops
 * matching the files. So once a release ships a migration it never changes:
 * drizzle/released.json holds each file to its hash, and
 * tests/unit/released-migrations.test.ts fails if one moves.
 *
 * Before tagging a release, `npm run migrations:pin -- vX.Y.Z` adds every
 * migration not yet pinned under that version (docs/RUNBOOK.md, "Cut a
 * release").
 */

/** Release name to the migrations it shipped, in order, with their hashes. */
export type ReleasedMigrations = Record<string, Record<string, string>>;

export const RELEASE_NAME = /^v\d+\.\d+\.\d+$/;

export function migrationHash(contents: string | Buffer): string {
  return createHash('sha256').update(contents).digest('hex');
}

/** Every pinned file, in the order the releases shipped them. */
export function pinnedFiles(released: ReleasedMigrations): string[] {
  return Object.values(released).flatMap((files) => Object.keys(files));
}

/**
 * The manifest with `version` added, pinning every migration in `files` (in
 * journal order) that no earlier release pinned. A release that adds no
 * migration is recorded with none, so the manifest still says it was cut.
 */
export function pinRelease(
  released: ReleasedMigrations,
  version: string,
  files: readonly string[],
  hashOf: (file: string) => string,
): ReleasedMigrations {
  if (!RELEASE_NAME.test(version)) {
    throw new Error(`"${version}" is not a release name like v0.1.0.`);
  }
  if (version in released) {
    throw new Error(`${version} is already pinned. Releases are pinned once.`);
  }
  const pinned = new Set(pinnedFiles(released));
  const added: Record<string, string> = {};
  for (const file of files) {
    if (!pinned.has(file)) added[file] = hashOf(file);
  }
  return { ...released, [version]: added };
}
