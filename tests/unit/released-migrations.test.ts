import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  migrationHash,
  pinnedFiles,
  pinRelease,
  type ReleasedMigrations,
} from '@/lib/migrations/released';

/**
 * Migrations a release shipped never change, and the journal stays in the
 * order drizzle-kit needs. drizzle-kit runs a migration only when its `when` is
 * newer than the last one the database applied, and never looks at a file's
 * contents again, so either mistake leaves installs on a schema the files no
 * longer describe, with no error anywhere (lib/migrations/released.ts).
 */

interface JournalEntry {
  readonly idx: number;
  readonly when: number;
  readonly tag: string;
}

const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {
  entries: JournalEntry[];
};
const released = JSON.parse(readFileSync('drizzle/released.json', 'utf8')) as ReleasedMigrations;
const sqlFiles = readdirSync('drizzle')
  .filter((name) => name.endsWith('.sql'))
  .sort();

describe('released migrations', () => {
  const pinned = Object.entries(released).flatMap(([version, files]) =>
    Object.entries(files).map(([file, hash]) => ({ version, file, hash })),
  );

  it('include the first release', () => {
    expect(Object.keys(released)[0]).toBe('v0.1.0');
    expect(pinned.length).toBeGreaterThan(0);
  });

  it.each(pinned)('$file is unchanged since $version shipped it', ({ version, file, hash }) => {
    expect(existsSync(`drizzle/${file}`), `drizzle/${file} shipped in ${version}`).toBe(true);
    expect(
      migrationHash(readFileSync(`drizzle/${file}`)),
      `drizzle/${file} shipped in ${version} and must never change. Write a new migration instead.`,
    ).toBe(hash);
  });

  it('come first in the journal, in the order they shipped', () => {
    const files = journal.entries.map((entry) => `${entry.tag}.sql`);
    expect(files.slice(0, pinnedFiles(released).length)).toEqual(pinnedFiles(released));
  });

  it('are each pinned by one release only', () => {
    const files = pinnedFiles(released);
    expect(new Set(files).size).toBe(files.length);
  });
});

describe('the migration journal', () => {
  it('numbers its entries from 0 with no gaps, each named for its number', () => {
    journal.entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      expect(entry.tag.startsWith(String(index).padStart(4, '0') + '_'), entry.tag).toBe(true);
    });
  });

  it('has a file for every entry and an entry for every file', () => {
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(sqlFiles);
  });

  it('has a snapshot for every entry', () => {
    for (const entry of journal.entries) {
      const name = `drizzle/meta/${String(entry.idx).padStart(4, '0')}_snapshot.json`;
      expect(existsSync(name), name).toBe(true);
    }
  });

  it('runs in time order, so drizzle-kit never skips one', () => {
    for (let i = 1; i < journal.entries.length; i += 1) {
      expect(
        journal.entries[i]!.when,
        `${journal.entries[i]!.tag} must be newer than ${journal.entries[i - 1]!.tag}`,
      ).toBeGreaterThan(journal.entries[i - 1]!.when);
    }
  });
});

describe('pinning a release', () => {
  const hashOf = (file: string) => `hash-of-${file}`;

  it('pins every migration no earlier release pinned', () => {
    const before = { 'v0.1.0': { '0000_a.sql': 'h0' } };
    expect(pinRelease(before, 'v0.2.0', ['0000_a.sql', '0001_b.sql'], hashOf)).toEqual({
      'v0.1.0': { '0000_a.sql': 'h0' },
      'v0.2.0': { '0001_b.sql': 'hash-of-0001_b.sql' },
    });
  });

  it('records a release that adds no migration', () => {
    expect(
      pinRelease({ 'v0.1.0': { '0000_a.sql': 'h0' } }, 'v0.1.1', ['0000_a.sql'], hashOf),
    ).toEqual({ 'v0.1.0': { '0000_a.sql': 'h0' }, 'v0.1.1': {} });
  });

  it('refuses a release pinned already, and a name that is not a version', () => {
    const before = { 'v0.1.0': {} };
    expect(() => pinRelease(before, 'v0.1.0', [], hashOf)).toThrow(/already pinned/);
    expect(() => pinRelease(before, 'release-2', [], hashOf)).toThrow(/not a release name/);
  });
});
