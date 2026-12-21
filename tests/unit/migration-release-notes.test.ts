import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * Every migration says in the runbook what it does to an install.
 *
 * "Release notes for migrations" in docs/RUNBOOK.md is where the person
 * updating an install reads whether a release needs a step of its own. Notes
 * were kept from 0034 on, but 0039, 0041, 0042, 0044 and 0050 to 0054 went in
 * with none, so an update carrying them said nothing about them. From 0034 on,
 * each migration has a heading of its own, newest first.
 */

const FIRST_NOTED = 34;

const migrations = readdirSync('drizzle')
  .map((name) => /^(\d{4})_.+\.sql$/.exec(name)?.[1])
  .filter((number): number is string => number !== undefined)
  .filter((number) => Number(number) >= FIRST_NOTED)
  .sort();

const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');
const section = runbook.slice(
  runbook.indexOf('## Release notes for migrations'),
  runbook.indexOf('\n## ', runbook.indexOf('## Release notes for migrations') + 1),
);
const headings = [...section.matchAll(/^### (\d{4}) /gm)].map((match) => match[1]!);

describe('release notes for migrations', () => {
  it('finds the migrations and the section', () => {
    expect(migrations.length).toBeGreaterThan(0);
    expect(section).toContain('## Release notes for migrations');
  });

  it.each(migrations)('has a note for migration %s', (number) => {
    expect(headings).toContain(number);
  });

  it('lists them newest first, once each', () => {
    expect(headings).toEqual([...new Set(headings)].sort().reverse());
  });
});
