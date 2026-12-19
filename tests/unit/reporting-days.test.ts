import { describe, expect, it } from 'vitest';
import {
  countDays,
  dayRemark,
  dayStatus,
  dayStatusLabel,
  axisLabel,
  bucketName,
  formatDay,
  formatNearDay,
  formatDayMonth,
  formatLongDate,
  formatShortDay,
  formatSpan,
  spanName,
  weekdayName,
  formatTime,
  MAX_LISTED_UNRECORDED,
  notableDays,
  periodName,
} from '@/lib/reporting/days';
import { addDays } from '@/lib/reporting/range';
import type { DaySummaryPoint } from '@/lib/reporting/summary';

const TODAY = '2026-11-02';

function day(businessDate: string, over: Partial<DaySummaryPoint> = {}): DaySummaryPoint {
  return {
    businessDate,
    revenueCents: 0,
    counterCents: 0,
    expensesCents: 0,
    netCents: 0,
    traded: false,
    hasCounterEntry: false,
    hasEntry: false,
    notes: null,
    ...over,
  };
}

const traded = { traded: true, hasCounterEntry: true, hasEntry: true, revenueCents: 100_00 };
const closed = { hasCounterEntry: true, hasEntry: true };

describe('formatDay', () => {
  it('names the weekday, from the calendar date alone', () => {
    expect(formatDay('2026-10-25')).toBe('Sun 25 Oct 2026');
    expect(formatDay('2026-10-26')).toBe('Mon 26 Oct 2026');
    expect(formatDay('2028-02-29')).toBe('Tue 29 Feb 2028');
  });

  it('is not moved by a daylight saving change', () => {
    // 2026-11-01 is the US autumn transition.
    expect(formatDay('2026-11-01')).toBe('Sun 1 Nov 2026');
    expect(formatDay('2026-03-08')).toBe('Sun 8 Mar 2026');
  });
});

describe('day labels for pages and charts', () => {
  it('reads a day the way a person says it, with no ISO date left to decode', () => {
    expect(formatShortDay('2026-12-02')).toBe('Wed 2 Dec');
    expect(formatDayMonth('2026-12-02')).toBe('2 Dec');
    expect(weekdayName('2026-12-02')).toBe('Wednesday');
    expect(formatLongDate('2026-12-02')).toBe('2 December 2026');
  });

  it('is not moved by a daylight saving change', () => {
    expect(formatShortDay('2026-11-01')).toBe('Sun 1 Nov');
    expect(weekdayName('2026-03-08')).toBe('Sunday');
  });
});

describe('formatNearDay', () => {
  it('leaves the year off this year and states it for any other', () => {
    expect(formatNearDay('2026-11-02', '2026-12-03')).toBe('Mon 2 Nov');
    expect(formatNearDay('2027-01-01', '2026-12-03')).toBe('Fri 1 Jan 2027');
    expect(formatNearDay('2025-12-31', '2026-12-03')).toBe('Wed 31 Dec 2025');
  });
});

describe('axisLabel', () => {
  it('labels a chart in words, never as an ISO date or week number', () => {
    expect(axisLabel('2026-11-04', 'day')).toBe('4 Nov');
    expect(axisLabel('2026-10-26', 'week')).toBe('26 Oct');
    expect(axisLabel('2026-11-01', 'month')).toBe('Nov 2026');
    expect(axisLabel('2026-10-01', 'quarter')).toBe('Q4 2026');
    expect(axisLabel('2026-01-01', 'year')).toBe('2026');
  });
});

describe('bucketName', () => {
  it('names a period from its first day alone', () => {
    expect(bucketName('2026-10-26', 'week')).toBe('Week of Mon 26 Oct 2026');
    expect(bucketName('2026-11-01', 'month')).toBe('November 2026');
    expect(bucketName('2026-11-04', 'day')).toBe(formatDay('2026-11-04'));
  });
});

describe('periodName', () => {
  it('names each grouping in words', () => {
    expect(periodName({ bucketStart: '2026-10-26', bucketEnd: '2026-10-26' }, 'day')).toBe(
      'Mon 26 Oct 2026',
    );
    expect(periodName({ bucketStart: '2026-10-26', bucketEnd: '2026-11-01' }, 'week')).toBe(
      '26 Oct – 1 Nov 2026',
    );
    expect(periodName({ bucketStart: '2026-10-01', bucketEnd: '2026-10-31' }, 'month')).toBe(
      'October 2026',
    );
    expect(periodName({ bucketStart: '2026-10-01', bucketEnd: '2026-12-31' }, 'quarter')).toBe(
      'Q4 2026',
    );
    expect(periodName({ bucketStart: '2026-01-01', bucketEnd: '2026-12-31' }, 'year')).toBe('2026');
  });

  it('gives both years to the week that crosses New Year', () => {
    // ISO week 2026-W53, which the old label filed under 2026 alone.
    expect(formatSpan('2026-12-28', '2027-01-03')).toBe('28 Dec 2026 – 3 Jan 2027');
  });
});

describe('dayStatus', () => {
  it('tells a closed day from one nobody recorded', () => {
    expect(dayStatus(day('2026-10-26', traded), TODAY)).toBe('traded');
    expect(dayStatus(day('2026-10-26', closed), TODAY)).toBe('closed');
    expect(dayStatus(day('2026-10-26', { hasEntry: true }), TODAY)).toBe('no-sales');
    expect(dayStatus(day('2026-10-26'), TODAY)).toBe('not-recorded');
  });

  it('does not call a day after today unrecorded', () => {
    expect(dayStatus(day('2026-11-03'), TODAY)).toBe('upcoming');
    expect(dayStatus(day(TODAY), TODAY)).toBe('not-recorded');
  });

  it('still says a day entered in advance was closed', () => {
    // A planned closure recorded ahead of time is a closed day, not an
    // upcoming one; the end-to-end suite, which works on future dates, found it.
    expect(dayStatus(day('2026-12-25', closed), TODAY)).toBe('closed');
    expect(dayStatus(day('2026-12-25', { hasEntry: true }), TODAY)).toBe('no-sales');
  });

  it('counts a day with money in as traded, whatever else is true', () => {
    // A wholesale-only day has no counter entry and still traded.
    expect(dayStatus(day('2026-10-26', { traded: true, hasEntry: true }), TODAY)).toBe('traded');
  });
});

describe('dayRemark', () => {
  it('joins the status and the note', () => {
    expect(dayRemark(day('2026-10-26', { ...closed, notes: 'Holiday' }), TODAY)).toBe(
      'Closed · Holiday',
    );
  });

  it('gives an ordinary day its note alone, or nothing', () => {
    expect(dayRemark(day('2026-10-26', { ...traded, notes: 'Busy' }), TODAY)).toBe('Busy');
    expect(dayRemark(day('2026-10-26', traded), TODAY)).toBeNull();
  });

  it('flags an unrecorded day even without a note', () => {
    expect(dayRemark(day('2026-10-26'), TODAY)).toBe('Not recorded');
  });
});

describe('dayStatusLabel', () => {
  // The reports page shows this; the day's note stays on the day's page.
  it('names what the day was and leaves its note out', () => {
    expect(dayStatusLabel(day('2026-10-26', { ...closed, notes: 'Holiday' }), TODAY)).toBe(
      'Closed',
    );
    expect(dayStatusLabel(day('2026-10-26', { notes: 'Forgot' }), TODAY)).toBe('Not recorded');
  });

  it('says nothing about an ordinary day, even one with a note', () => {
    expect(dayStatusLabel(day('2026-10-26', { ...traded, notes: 'Busy' }), TODAY)).toBeNull();
  });
});

describe('countDays and notableDays', () => {
  const week = [
    day('2026-10-26', closed),
    day('2026-10-27', { ...traded, notes: 'Restock' }),
    day('2026-10-28', traded),
    day('2026-10-29'),
    day('2026-10-30', { hasEntry: true }),
    day('2026-11-03'),
  ];

  it('counts each kind of non-trading day, and not the future', () => {
    expect(countDays(week, TODAY)).toEqual({ closed: 1, noSales: 1, notRecorded: 1 });
  });

  it('lists days with notes and unrecorded days, in date order', () => {
    expect(notableDays(week, TODAY)).toEqual([
      { businessDate: '2026-10-27', remark: 'Restock' },
      { businessDate: '2026-10-29', remark: 'Not recorded' },
    ]);
  });

  it('counts rather than lists unrecorded days once there are too many', () => {
    const empty = Array.from({ length: MAX_LISTED_UNRECORDED + 1 }, (_, i) =>
      day(addDays('2025-01-01', i)),
    );
    const noted = day('2025-03-01', { ...closed, notes: 'Holiday' });
    expect(notableDays([...empty, noted], TODAY)).toEqual([
      { businessDate: '2025-03-01', remark: 'Closed · Holiday' },
    ]);
  });
});

describe('formatTime', () => {
  // An evening entry in New York is already the next day in UTC.
  const evening = new Date('2026-11-05T01:15:00Z');

  it("reads a stored moment on the shop's clock", () => {
    expect(formatTime(evening, 'America/New_York')).toBe('Wed 4 Nov 2026, 20:15');
    expect(formatTime(evening, 'UTC')).toBe('Thu 5 Nov 2026, 01:15');
  });

  it('writes midnight as 00, not 24', () => {
    expect(formatTime(new Date('2026-11-05T05:00:00Z'), 'America/New_York')).toBe(
      'Thu 5 Nov 2026, 00:00',
    );
  });
});

describe('spanName', () => {
  it('names a whole month, a whole year and a single day, and nothing else', () => {
    expect(spanName('2026-11-01', '2026-11-30')).toBe('November 2026');
    expect(spanName('2028-02-01', '2028-02-29')).toBe('February 2028');
    expect(spanName('2026-01-01', '2026-12-31')).toBe('2026');
    expect(spanName('2026-12-06', '2026-12-06')).toBe('Sun 6 Dec 2026');
    expect(spanName('2026-11-01', '2026-11-29')).toBeNull();
    expect(spanName('2026-10-01', '2026-11-30')).toBeNull();
    expect(spanName('2026-11-07', '2026-12-06')).toBeNull();
  });
});
