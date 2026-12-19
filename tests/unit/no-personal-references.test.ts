import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Statcat is published as open source, so what its files say about people and
 * machines is public. A decision is credited to "the owner", never to a
 * person by name, and an address in a test is an invented one.
 *
 * Migrations are scanned too. Their comments were cleaned before the first
 * release was tagged, when no install had run them; from the first tag on a
 * migration is pinned by its hash (drizzle/released.json) and never edited.
 */

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .toString()
  .split('\0')
  .filter(
    (path) =>
      path &&
      (!path.startsWith('drizzle/') || path.endsWith('.sql')) &&
      path !== 'package-lock.json' &&
      path !== 'LICENSE' &&
      path !== 'tests/unit/no-personal-references.test.ts' &&
      /\.(ts|tsx|mts|mjs|css|md|ya?ml|sh|json|sql)$|^ops\/[^.]+$|^Dockerfile$/.test(path) &&
      existsSync(path),
  );

function linesMatching(pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const path of files) {
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (pattern.test(line)) hits.push(`${path}:${index + 1}`);
      });
  }
  return hits;
}

describe('no personal references', () => {
  it('finds files to scan', () => {
    expect(files).toContain('lib/products.ts');
    expect(files).toContain('drizzle/0000_baseline.sql');
    expect(files.length).toBeGreaterThan(300);
  });

  it('credits a decision to the owner, not to a named person and a date', () => {
    // "(Someone, 2026-12-03" or ", Someone 2026-12-04)": a name beside a date.
    const named = String.raw`[A-Z][a-z]+`;
    const date = String.raw`20\d\d-\d\d-\d\d`;
    expect(linesMatching(new RegExp(String.raw`\(${named},? ${date}`))).toEqual([]);
    expect(linesMatching(new RegExp(String.raw`, ${named} ${date}\)`))).toEqual([]);
    expect(linesMatching(new RegExp(String.raw`-- (?!The\b)${named} \(${date}`))).toEqual([]);
    expect(linesMatching(new RegExp(String.raw`\b(?!The\b)${named}'s example\b`))).toEqual([]);
  });

  it('uses no address from a real private network in a test', () => {
    // 192.168.0.x and 10.0.0.x are the invented ones the tests use.
    expect(linesMatching(/\b192\.168\.(?!0\.)\d{1,3}\.\d{1,3}\b/)).toEqual([]);
  });

  it('publishes no list of guarded names, hashed or not', () => {
    // A salted hash can be tested against guesses, and a short term found by
    // trying every combination, so the list stays out of the repository.
    expect(files).not.toContain('tests/unit/no-client-identity.test.ts');
    expect(linesMatching(/denylist/i)).toEqual([]);
  });
});
