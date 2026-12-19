import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * What the Periods page tells people about a closed period. The database
 * refuses everyone inside one until it is reopened (migration 0003), so the
 * page must not promise administrators otherwise, as it once did.
 */
const page = readFileSync('app/periods/page.tsx', 'utf8').replace(/\s+/g, ' ');

describe('the Periods page', () => {
  it('says a closed period is closed to everyone until it is reopened', () => {
    expect(page).toContain('stops anyone changing entries dated inside it');
    expect(page).toContain('reopen the period first');
    expect(page).not.toMatch(/Administrators can still correct/);
  });
});
