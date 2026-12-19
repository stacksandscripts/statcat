import { describe, expect, it } from 'vitest';
import { todayIn } from '@/lib/reporting/today-in';

/**
 * Which day "today" is for the business (lib/reporting/today-in.ts): the date
 * where it trades, and, for a business open past midnight, the night before
 * until its day ends (migration 0048).
 */
describe('today, as the business reckons it', () => {
  it('is the date in the business’s timezone, not the server’s', () => {
    // 01:00 UTC on the 20th is 9pm on the 19th in New York.
    expect(todayIn('America/New_York', new Date('2031-06-20T01:00:00Z'))).toBe('2031-06-19');
    expect(todayIn('UTC', new Date('2031-06-20T01:00:00Z'))).toBe('2031-06-20');
  });

  it('turns at midnight when the day ends at midnight', () => {
    expect(todayIn('America/New_York', new Date('2031-06-20T04:00:00Z'), 0)).toBe('2031-06-20');
  });

  it('keeps the small hours on the night before until the day ends', () => {
    // 4am in New York on the 20th, with the day ending at 6.
    expect(todayIn('America/New_York', new Date('2031-06-20T08:00:00Z'), 6)).toBe('2031-06-19');
    // 5:59am still, and 6am is the 20th.
    expect(todayIn('America/New_York', new Date('2031-06-20T09:59:00Z'), 6)).toBe('2031-06-19');
    expect(todayIn('America/New_York', new Date('2031-06-20T10:00:00Z'), 6)).toBe('2031-06-20');
  });

  it('steps back across a month and a year', () => {
    expect(todayIn('UTC', new Date('2032-01-01T03:00:00Z'), 6)).toBe('2031-12-31');
    expect(todayIn('UTC', new Date('2032-03-01T03:00:00Z'), 6)).toBe('2032-02-29');
  });

  it('follows the clock on the wall across a change of the clocks', () => {
    // New York springs forward at 2am on 9 March 2031: 5:30am is 09:30 UTC.
    expect(todayIn('America/New_York', new Date('2031-03-09T09:30:00Z'), 6)).toBe('2031-03-08');
    // And falls back on 2 November 2031: 5:30am is 10:30 UTC.
    expect(todayIn('America/New_York', new Date('2031-11-02T10:30:00Z'), 6)).toBe('2031-11-01');
  });
});
