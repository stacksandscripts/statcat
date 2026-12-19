import { describe, expect, it } from 'vitest';
import {
  dueBills,
  nextPeriod,
  periodDate,
  periodsBetween,
  periodsDue,
  type BillSchedule,
  type ScheduleTiming,
} from '@/lib/revenue/bill-schedules';

/**
 * Repeating bills (migration 0033): which periods fall when, which have come
 * due, and which were passed over while paused. Every date is invented.
 */

const monthly: ScheduleTiming = {
  firstDate: '2090-01-31',
  cycle: 'monthly',
  endsOn: null,
  dueDays: 0,
  paidAutomatically: false,
  pausedOn: null,
};

describe('periodDate', () => {
  it('counts months from the first date, so the 31st comes back after February', () => {
    expect([0, 1, 2, 3].map((n) => periodDate('2090-01-31', 'monthly', n))).toEqual([
      '2090-01-31',
      '2090-02-28',
      '2090-03-31',
      '2090-04-30',
    ]);
    expect(periodDate('2092-01-31', 'monthly', 1)).toBe('2092-02-29');
  });

  it('steps weeks, fortnights, quarters and years', () => {
    expect(periodDate('2090-01-05', 'weekly', 2)).toBe('2090-01-19');
    expect(periodDate('2090-12-25', 'fortnightly', 1)).toBe('2091-01-08');
    expect(periodDate('2090-11-30', 'quarterly', 1)).toBe('2091-02-28');
    expect(periodDate('2092-02-29', 'yearly', 1)).toBe('2093-02-28');
    expect(periodDate('2092-02-29', 'yearly', 4)).toBe('2096-02-29');
  });
});

describe('periodsDue', () => {
  it('lists every period on or before today not yet added or skipped, oldest first', () => {
    const taken = new Set(['2090-02-28']);
    expect(periodsDue(monthly, '2090-04-29', taken)).toEqual(['2090-01-31', '2090-03-31']);
    expect(periodsDue(monthly, '2090-04-30', taken)).toEqual([
      '2090-01-31',
      '2090-03-31',
      '2090-04-30',
    ]);
  });

  it('lists nothing before the first bill, and nothing after its end', () => {
    expect(periodsDue(monthly, '2090-01-30', new Set())).toEqual([]);
    expect(periodsDue({ ...monthly, endsOn: '2090-02-28' }, '2090-12-31', new Set())).toEqual([
      '2090-01-31',
      '2090-02-28',
    ]);
  });

  it('keeps what was due before a pause, and lists nothing from the day it paused', () => {
    expect(periodsDue({ ...monthly, pausedOn: '2090-03-01' }, '2090-06-30', new Set())).toEqual([
      '2090-01-31',
      '2090-02-28',
    ]);
  });

  it('lists one paid automatically on the day the money is taken, not before', () => {
    const debit = { ...monthly, dueDays: 5, paidAutomatically: true };
    expect(periodsDue(debit, '2090-02-04', new Set())).toEqual([]);
    expect(periodsDue(debit, '2090-02-05', new Set())).toEqual(['2090-01-31']);
  });
});

describe('periodsBetween', () => {
  it('finds the periods that fell while paused, leaving any already added', () => {
    const weekly: ScheduleTiming = { ...monthly, firstDate: '2090-01-01', cycle: 'weekly' };
    expect(periodsBetween(weekly, '2090-01-10', '2090-02-05', new Set(['2090-01-15']))).toEqual([
      '2090-01-22',
      '2090-01-29',
    ]);
  });
});

describe('nextPeriod', () => {
  it('is the first period still to come, and none once it has ended', () => {
    expect(nextPeriod(monthly, '2090-03-01', new Set())).toBe('2090-03-31');
    expect(nextPeriod({ ...monthly, endsOn: '2090-02-28' }, '2090-03-01', new Set())).toBeNull();
  });
});

describe('dueBills', () => {
  const schedule = (over: Partial<BillSchedule>): BillSchedule => ({
    ...monthly,
    id: 1,
    shopId: 1,
    payeeId: 1,
    payee: 'Invented Landlord',
    categoryId: 1,
    category: 'Rent',
    amountCents: 120_000,
    notes: null,
    version: 1,
    taken: new Set(),
    skipped: [],
    used: false,
    ...over,
  });

  it('flattens every schedule’s due periods, oldest first, with when each is due', () => {
    const due = dueBills(
      [
        schedule({}),
        schedule({
          id: 2,
          payee: 'Invented Power Co',
          firstDate: '2090-02-10',
          dueDays: 14,
          amountCents: null,
        }),
      ],
      '2090-02-28',
    );
    expect(due.map((bill) => [bill.scheduleId, bill.periodDate, bill.dueDate])).toEqual([
      [1, '2090-01-31', '2090-01-31'],
      [2, '2090-02-10', '2090-02-24'],
      [1, '2090-02-28', '2090-02-28'],
    ]);
    expect(due[1]!.amountCents).toBeNull();
  });
});
