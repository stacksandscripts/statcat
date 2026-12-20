import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The suites' own helpers have one copy each.
 *
 * Fifty-four end-to-end specs each carried the same sign-in, and the copies
 * had drifted in how they waited for the page after; thirty-four integration
 * suites each inserted the same test account. They now call
 * tests/e2e/sign-in.ts and tests/fixtures/users.ts. The files listed here do
 * something the shared helper does not, and say what in their own comments;
 * a new spec that writes its own lands in neither list and fails this.
 */

const root = process.cwd();

function filesDefining(dir: string, suffix: string, pattern: RegExp): string[] {
  return readdirSync(join(root, dir))
    .filter((name) => name.endsWith(suffix))
    .filter((name) => pattern.test(readFileSync(join(root, dir, name), 'utf8')))
    .sort();
}

describe('test helpers', () => {
  it('only the specs with a sign-in of their own write one', () => {
    expect(filesDefining('tests/e2e', '.spec.ts', /^async function signIn\(/m)).toEqual([
      'credentials.spec.ts', // its own password, and may stop at "change your password"
      'long-tables.spec.ts', // does not wait for the home page
      'shop-guardrails.spec.ts', // an account kept to one shop lands elsewhere
      'shop-staff.spec.ts', // the same
      'shops.spec.ts', // fills the form through a helper its other tests share
      'ui-review.spec.ts', // does not wait for the home page
    ]);
  });

  it('only the suites that need more of an account insert one themselves', () => {
    expect(filesDefining('tests/integration', '.test.ts', /^async function makeUser\(/m)).toEqual([
      'audit-coverage.test.ts',
      'business-settings.test.ts',
      'corrections.test.ts',
      'features.test.ts',
      'manage-user.test.ts',
      'shop-access.test.ts',
      'shop-management.test.ts',
    ]);
  });
});
