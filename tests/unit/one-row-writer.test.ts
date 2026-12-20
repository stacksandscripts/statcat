import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A day's revenue figure and an ordinary expense are each inserted by one
 * statement (writeRevenueRow and writeExpenseRow in lib/revenue/mutations.ts).
 * The CSV import kept copies of both, so a column added to the form's insert
 * had to be remembered in the import's as well.
 */
describe('the import', () => {
  const source = readFileSync('lib/import/save.ts', 'utf8');

  it('writes its rows with the shared writers, not inserts of its own', () => {
    expect(source).not.toMatch(/INSERT\s+INTO/i);
    expect(source).toContain('writeRevenueRow(');
    expect(source).toContain('writeExpenseRow(');
  });
});
