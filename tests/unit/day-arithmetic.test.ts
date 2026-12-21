import { describe, expect, it } from 'vitest';
import { checkRange, groupingFor, MAX_RANGE_DAYS, ToolRefusal } from '@/lib/claude/tools';
import { addDays } from '@/lib/reporting/range';

/**
 * Counting days was written several times under one name, and the copies did
 * not agree on whether both ends count. The assistant's range checks added a
 * day to a count that already included both ends, so a 31-day month was read
 * as 32 days and grouped by week, and the longest allowed range was refused.
 */
describe("the assistant's ranges", () => {
  it('group a whole month by day', () => {
    expect(groupingFor('2026-12-01', '2026-12-31')).toBe('day');
    expect(groupingFor('2026-12-01', '2027-01-01')).toBe('week');
  });

  it('allow exactly the longest range, and refuse one day more', () => {
    const from = '2026-01-01';
    const longest = addDays(from, MAX_RANGE_DAYS - 1);
    expect(() => checkRange(from, longest)).not.toThrow();
    expect(() => checkRange(from, addDays(longest, 1))).toThrow(ToolRefusal);
  });
});
