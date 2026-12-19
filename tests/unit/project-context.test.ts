import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

/**
 * docs/PROJECT_CONTEXT.md names real paths.
 *
 * It is the first thing anyone reads before starting work, so a path it names
 * that has moved or gone sends them looking for something that is not there.
 * Every backticked repository path in it must exist.
 */

/** Paths it names that are, by design, not in the repository. */
const NOT_IN_REPO = [
  'node_modules/', // installed, not committed
  'ops/secrets/', // per install, ignored by Git
  'ops/mail/', // per install, ignored by Git
];

const text = readFileSync('docs/PROJECT_CONTEXT.md', 'utf8');
const named = [...text.matchAll(/`([^`\s<>]+)`/g)]
  .map((match) => match[1]!)
  .filter((token) =>
    /^[\w.-]+(\/[\w.[\]-]*)+$|^[\w.-]+\.(md|ts|tsx|sql|ya?ml|json|css|sh)$/.test(token),
  )
  .filter((token) => !NOT_IN_REPO.some((prefix) => token.startsWith(prefix)));

describe('docs/PROJECT_CONTEXT.md', () => {
  it('names repository paths', () => {
    expect(named).toContain('drizzle/0000_baseline.sql');
    expect(named.length).toBeGreaterThan(15);
  });

  it.each([...new Set(named)])('%s exists', (path) => {
    expect(existsSync(path)).toBe(true);
  });
});
