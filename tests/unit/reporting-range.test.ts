import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysInRange,
  groupingForSpan,
  matchingPresets,
  isoWeekday,
  isValidDate,
  lastMonth,
  lastWeek,
  MAX_RANGE_DAYS,
  neighbours,
  presetsFor,
  resolveRange,
  shiftRange,
  wholeMonths,
} from '@/lib/reporting/range';

const TODAY = '2026-09-10';

describe('isValidDate', () => {
  it('accepts real dates and rejects impossible ones', () => {
    expect(isValidDate('2026-09-10')).toBe(true);
    expect(isValidDate('2028-02-29')).toBe(true); // leap year
    expect(isValidDate('2026-02-29')).toBe(false); // not a leap year
    expect(isValidDate('2026-13-01')).toBe(false);
    expect(isValidDate('2026-04-31')).toBe(false);
    expect(isValidDate('10-09-2026')).toBe(false);
    expect(isValidDate('')).toBe(false);
  });
});

describe('addDays and daysInRange', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('handles the leap day rather than skipping it', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    // 2028 has 366 days, so a year later is not the same date.
    expect(daysInRange('2028-01-01', '2028-12-31')).toBe(366);
    expect(daysInRange('2027-01-01', '2027-12-31')).toBe(365);
  });

  it('counts an inclusive range', () => {
    expect(daysInRange('2026-09-10', '2026-09-10')).toBe(1);
    expect(daysInRange('2026-09-01', '2026-09-30')).toBe(30);
  });

  it('is unaffected by daylight saving transitions', () => {
    // 2026-03-08 is the US spring-forward date; a naive local-time
    // implementation loses or gains an hour and can land on the wrong day.
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(daysInRange('2026-03-01', '2026-03-31')).toBe(31);
    // ...and the autumn transition.
    expect(daysInRange('2026-11-01', '2026-11-30')).toBe(30);
  });
});

describe('resolveRange', () => {
  it('defaults to the last thirty days grouped daily', () => {
    const range = resolveRange({}, TODAY);
    expect(range).toEqual({ from: '2026-08-12', to: TODAY, grouping: 'day' });
    expect(daysInRange(range.from, range.to)).toBe(30);
  });

  it('keeps a valid explicit range', () => {
    const range = resolveRange({ from: '2026-01-01', to: '2026-03-31', group: 'month' }, TODAY);
    expect(range).toMatchObject({ from: '2026-01-01', to: '2026-03-31', grouping: 'month' });
  });

  it('swaps a reversed range instead of returning nothing', () => {
    // Running it as given would produce an empty report that looks exactly
    // like a period with no trading.
    const range = resolveRange({ from: '2026-03-31', to: '2026-01-01' }, TODAY);
    expect(range.from).toBe('2026-01-01');
    expect(range.to).toBe('2026-03-31');
    expect(range.notice).toMatch(/wrong way round/);
  });

  it('caps an over-long range and says so', () => {
    const range = resolveRange({ from: '2000-01-01', to: TODAY }, TODAY);
    expect(daysInRange(range.from, range.to)).toBe(MAX_RANGE_DAYS);
    expect(range.notice).toMatch(/limited to/);
  });

  it('falls back rather than failing on rubbish input', () => {
    const range = resolveRange({ from: 'yesterday', to: '2026-02-30', group: 'fortnight' }, TODAY);
    expect(range.grouping).toBe('day');
    expect(isValidDate(range.from)).toBe(true);
    expect(range.to).toBe(TODAY);
  });

  it('accepts every supported grouping and no others', () => {
    for (const group of ['day', 'week', 'month', 'quarter']) {
      expect(resolveRange({ group }, TODAY).grouping).toBe(group);
    }
    expect(resolveRange({ group: 'decade' }, TODAY).grouping).toBe('day');
  });
});

describe('presetsFor', () => {
  it('anchors month and quarter to date at the right boundaries', () => {
    const presets = presetsFor('2026-09-10');
    expect(presets.find((p) => p.key === 'mtd')).toMatchObject({ from: '2026-09-01' });
    // September is in Q3, which starts in July.
    expect(presets.find((p) => p.key === 'qtd')).toMatchObject({ from: '2026-07-01' });
    expect(presets.find((p) => p.key === 'ytd')).toMatchObject({ from: '2026-01-01' });
  });

  it('gets the quarter right at each boundary month', () => {
    expect(presetsFor('2026-01-15').find((p) => p.key === 'qtd')?.from).toBe('2026-01-01');
    expect(presetsFor('2026-04-01').find((p) => p.key === 'qtd')?.from).toBe('2026-04-01');
    expect(presetsFor('2026-12-31').find((p) => p.key === 'qtd')?.from).toBe('2026-10-01');
  });

  it('makes the last seven days an inclusive week', () => {
    const last7 = presetsFor('2026-09-10').find((p) => p.key === 'last7')!;
    expect(daysInRange(last7.from, last7.to)).toBe(7);
  });
});

describe('last week', () => {
  // Reports are run on Sunday night after closing, so on a Sunday it is the
  // week ending today, and on any other day the week that ended last Sunday.
  it('is the week ending today when today is Sunday', () => {
    expect(lastWeek('2026-11-01')).toEqual({ from: '2026-10-26', to: '2026-11-01' });
  });

  it('is the week that ended last Sunday on every other day', () => {
    for (const today of ['2026-11-02', '2026-11-04', '2026-11-07']) {
      expect(lastWeek(today)).toEqual({ from: '2026-10-26', to: '2026-11-01' });
    }
    expect(lastWeek('2026-11-08')).toEqual({ from: '2026-11-02', to: '2026-11-08' });
  });

  it('always runs Monday to Sunday, across a new year', () => {
    expect(lastWeek('2027-01-03')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    for (let i = 0; i < 14; i += 1) {
      const week = lastWeek(addDays('2026-12-20', i));
      expect(isoWeekday(week.from)).toBe(0);
      expect(isoWeekday(week.to)).toBe(6);
      expect(daysInRange(week.from, week.to)).toBe(7);
    }
  });

  it('is offered first among the presets, grouped by day', () => {
    expect(presetsFor('2026-11-01')[0]).toEqual({
      key: 'lastWeek',
      label: 'Last week',
      from: '2026-10-26',
      to: '2026-11-01',
      grouping: 'day',
    });
  });
});

describe('all time', () => {
  it('runs from the first entry to today', () => {
    const all = presetsFor(TODAY, '2023-04-15').find((p) => p.key === 'all');
    expect(all).toMatchObject({ label: 'All time', from: '2023-04-15', to: TODAY });
  });

  it('starts no later than today, even if every entry is dated ahead', () => {
    expect(presetsFor(TODAY, '2097-01-01').find((p) => p.key === 'all')).toMatchObject({
      from: TODAY,
      to: TODAY,
    });
  });

  it('is not offered without a first entry', () => {
    expect(presetsFor(TODAY).find((p) => p.key === 'all')).toBeUndefined();
    expect(presetsFor(TODAY, null).find((p) => p.key === 'all')).toBeUndefined();
  });

  it('groups coarsely enough to stay readable as the history grows', () => {
    const groupingFrom = (first: string) =>
      presetsFor(TODAY, first).find((p) => p.key === 'all')!.grouping;
    expect(groupingFrom(addDays(TODAY, -20))).toBe('day');
    expect(groupingFrom(addDays(TODAY, -200))).toBe('week');
    expect(groupingFrom('2024-01-01')).toBe('month');
    expect(groupingFrom('2019-01-01')).toBe('quarter');
    expect(groupingFrom('2001-01-01')).toBe('year');
  });

  it('is not cut short by the range cap, however long the history', () => {
    // Over three years of history; the cap alone would move the start.
    const first = '2020-03-01';
    expect(daysInRange(first, TODAY)).toBeGreaterThan(MAX_RANGE_DAYS);
    const range = resolveRange({ from: first, to: TODAY, group: 'month' }, TODAY, first);
    expect(range.from).toBe(first);
    expect(range.notice).toBeUndefined();
  });

  it('still caps a range reaching before the first entry, and says why', () => {
    const range = resolveRange({ from: '2000-01-01', to: TODAY }, TODAY, '2020-03-01');
    expect(range.from).toBe('2020-03-01');
    expect(range.notice).toMatch(/first entry/);
  });

  it('leaves the ordinary cap alone when the history is short', () => {
    const range = resolveRange({ from: '2000-01-01', to: TODAY }, TODAY, '2026-01-01');
    expect(daysInRange(range.from, range.to)).toBe(MAX_RANGE_DAYS);
    expect(range.notice).toMatch(/limited to/);
  });
});

describe('groupingForSpan', () => {
  it('steps from days to years at the stated lengths', () => {
    expect(groupingForSpan(62)).toBe('day');
    expect(groupingForSpan(63)).toBe('week');
    expect(groupingForSpan(366)).toBe('week');
    expect(groupingForSpan(367)).toBe('month');
    expect(groupingForSpan(3 * 366 + 1)).toBe('quarter');
    expect(groupingForSpan(10 * 366 + 1)).toBe('year');
  });
});

describe('matchingPresets', () => {
  it('marks every preset the range is, as on the first of a month with no entry before today', () => {
    // Every entry dated ahead of today, as in the end-to-end suite: "All time"
    // is today alone, and so is "Month to date" on the 1st. Only the first
    // match used to be marked, so choosing "All time" left it unmarked.
    const presets = presetsFor('2026-12-01', '2197-01-02');
    const today = { from: '2026-12-01', to: '2026-12-01', grouping: 'day' as const };
    expect(matchingPresets(presets, today)).toEqual(['mtd', 'all']);
  });

  it('matches on dates alone where the page has no grouping', () => {
    const presets = presetsFor('2026-12-15', '2026-01-01');
    expect(matchingPresets(presets, { from: '2026-12-09', to: '2026-12-15' })).toEqual(['last7']);
    expect(
      matchingPresets(presets, { from: '2026-12-09', to: '2026-12-15', grouping: 'month' }),
    ).toEqual([]);
  });
});

describe('last month', () => {
  it('is the calendar month before, first day to last', () => {
    expect(lastMonth('2026-12-06')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(lastMonth('2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(lastMonth('2028-03-01')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(lastMonth('2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('is offered among the quick ranges, grouped by day', () => {
    expect(presetsFor('2026-12-06').find((p) => p.key === 'lastMonth')).toEqual({
      key: 'lastMonth',
      label: 'Last month',
      from: '2026-11-01',
      to: '2026-11-30',
      grouping: 'day',
    });
  });
});

describe('stepping a range', () => {
  it('counts whole calendar months, and nothing else', () => {
    expect(wholeMonths('2026-11-01', '2026-11-30')).toBe(1);
    expect(wholeMonths('2026-10-01', '2026-12-31')).toBe(3);
    expect(wholeMonths('2026-12-01', '2027-01-31')).toBe(2);
    expect(wholeMonths('2026-11-01', '2026-11-29')).toBeNull();
    expect(wholeMonths('2026-11-02', '2026-11-30')).toBeNull();
    expect(wholeMonths('2026-12-01', '2026-11-30')).toBeNull();
  });

  it('moves a whole month by months, not by its number of days', () => {
    const november = { from: '2026-11-01', to: '2026-11-30' };
    // Thirty days back would be 2 October to 31 October.
    expect(shiftRange(november, -1)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(shiftRange(november, 1)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(shiftRange({ from: '2027-03-01', to: '2027-03-31' }, -1)).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
    // A quarter steps a quarter, across the new year.
    expect(shiftRange({ from: '2027-01-01', to: '2027-03-31' }, -1)).toEqual({
      from: '2026-10-01',
      to: '2026-12-31',
    });
  });

  it('moves any other range by its own length, so the two never overlap', () => {
    const week = { from: '2026-11-23', to: '2026-11-29' };
    expect(shiftRange(week, -1)).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(shiftRange(week, 1)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(shiftRange({ from: '2026-12-06', to: '2026-12-06' }, -1)).toEqual({
      from: '2026-12-05',
      to: '2026-12-05',
    });
    expect(shiftRange(shiftRange(week, -1), 1)).toEqual(week);
  });

  it('leads nowhere later than today, or earlier than the first entry', () => {
    const today = '2026-12-06';
    expect(neighbours({ from: '2026-11-07', to: today }, today).later).toBeNull();
    expect(neighbours({ from: '2026-11-23', to: '2026-11-29' }, today)).toEqual({
      earlier: { from: '2026-11-16', to: '2026-11-22' },
      later: { from: '2026-11-30', to: '2026-12-06' },
    });
    expect(
      neighbours({ from: '2026-11-01', to: '2026-11-30' }, today, '2026-11-01').earlier,
    ).toBeNull();
    expect(
      neighbours({ from: '2026-11-01', to: '2026-11-30' }, today, '2026-10-20').earlier,
    ).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(
      neighbours({ from: '2026-11-01', to: '2026-11-30' }, today, null).earlier,
    ).not.toBeNull();
  });
});

describe('spendGroupingForSpan', () => {
  it('groups a month of spending by week, not into part-month bars', async () => {
    const { spendGroupingForSpan } = await import('../../lib/reporting/range.ts');
    expect(spendGroupingForSpan(30)).toBe('week');
    expect(spendGroupingForSpan(31)).toBe('week');
    expect(spendGroupingForSpan(7)).toBe('day');
    expect(spendGroupingForSpan(365)).toBe('month');
    expect(spendGroupingForSpan(5 * 366)).toBe('quarter');
  });
});
