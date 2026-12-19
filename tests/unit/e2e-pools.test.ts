import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * An end-to-end spec opens its database pool in a hook or a test, never when
 * the module loads.
 *
 * The suite runs fullyParallel, so a worker can run some of a file's tests,
 * move on to another file, then come back for the rest. Moving away runs the
 * file's afterAll, which ends the pool, and coming back does not load the
 * module again. A pool made at module scope is then already ended, and the
 * next test fails with "Cannot use a pool after calling end on the pool". That
 * failed "changing a password refuses a wrong current password" on every full
 * local run, while passing whenever its file ran alone.
 */
describe('end-to-end database pools', () => {
  const dir = 'tests/e2e';
  const specs = readdirSync(dir).filter((name) => name.endsWith('.spec.ts'));

  it('finds the specs it is checking', () => {
    expect(specs).toContain('credentials.spec.ts');
    expect(specs).toContain('accounts.spec.ts');
  });

  it.each(specs)('%s makes no pool at module scope', (name) => {
    const source = readFileSync(`${dir}/${name}`, 'utf8');
    const moduleScope = source
      .split('\n')
      .filter((line) => /^(export\s+)?(const|let|var)\s.*new Pool\(/.test(line));
    expect(moduleScope).toEqual([]);
  });
});
