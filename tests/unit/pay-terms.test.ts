import { describe, expect, it } from 'vitest';
import {
  dueText,
  nextPayPeriod,
  payForUnits,
  periodDays,
  rateSuffix,
  unitsText,
  type PayTerms,
} from '@/lib/revenue/pay-terms';

const weekly: PayTerms = { payCents: 45000, payCycle: 'weekly', startedOn: null, endedOn: null };

describe('nextPayPeriod', () => {
  it('follows the last day paid for, so a missed week stays due', () => {
    expect(nextPayPeriod(weekly, '2031-03-02', '2031-03-20')).toEqual({
      start: '2031-03-03',
      end: '2031-03-09',
    });
  });

  it('counts two weeks and a calendar month', () => {
    expect(
      nextPayPeriod({ ...weekly, payCycle: 'fortnightly' }, '2031-03-02', '2031-03-05'),
    ).toEqual({ start: '2031-03-03', end: '2031-03-16' });
    expect(nextPayPeriod({ ...weekly, payCycle: 'monthly' }, '2031-01-31', '2031-02-10')).toEqual({
      start: '2031-02-01',
      end: '2031-02-28',
    });
    // A month that starts mid-month ends the day before the same day next month.
    expect(nextPayPeriod({ ...weekly, payCycle: 'monthly' }, '2031-01-14', '2031-02-10')).toEqual({
      start: '2031-01-15',
      end: '2031-02-14',
    });
  });

  it('starts someone never paid from the period that ends today', () => {
    expect(nextPayPeriod(weekly, null, '2031-03-20')).toEqual({
      start: '2031-03-14',
      end: '2031-03-20',
    });
    // Even when they started years ago: they are not years behind.
    expect(nextPayPeriod({ ...weekly, startedOn: '2029-01-01' }, null, '2031-03-20')).toEqual({
      start: '2031-03-14',
      end: '2031-03-20',
    });
  });

  it('starts a new starter from their first day', () => {
    expect(nextPayPeriod({ ...weekly, startedOn: '2031-03-18' }, null, '2031-03-20')).toEqual({
      start: '2031-03-18',
      end: '2031-03-24',
    });
  });

  it('expects nothing without a usual amount or a fixed cycle', () => {
    expect(nextPayPeriod({ ...weekly, payCents: null }, null, '2031-03-20')).toBeNull();
    expect(nextPayPeriod({ ...weekly, payCycle: null }, null, '2031-03-20')).toBeNull();
    expect(nextPayPeriod({ ...weekly, payCycle: 'irregular' }, null, '2031-03-20')).toBeNull();
  });

  it('stops at the last day, and expects nothing after it', () => {
    const leaving = { ...weekly, endedOn: '2031-03-05' };
    expect(nextPayPeriod(leaving, '2031-03-02', '2031-03-20')).toEqual({
      start: '2031-03-03',
      end: '2031-03-05',
    });
    expect(nextPayPeriod(leaving, '2031-03-05', '2031-03-20')).toBeNull();
  });
});

describe('dueText', () => {
  const period = { start: '2031-03-03', end: '2031-03-09' };
  it('says how a period stands today', () => {
    expect(dueText(period, '2031-03-09')).toBe('Due today');
    expect(dueText(period, '2031-03-10')).toBe('Overdue by 1 day');
    expect(dueText(period, '2031-03-12')).toBe('Overdue by 3 days');
    expect(dueText(period, '2031-03-05')).toBe('Due in 4 days');
  });
});

describe('someone paid daily (migration 0026)', () => {
  const daily: PayTerms = {
    payCents: 8000,
    payBasis: 'day',
    payCycle: 'daily',
    startedOn: null,
    endedOn: null,
  };

  it('is due today, for today, when never paid', () => {
    expect(nextPayPeriod(daily, null, '2031-03-20')).toEqual({
      start: '2031-03-20',
      end: '2031-03-20',
    });
  });

  it('is due today for every day not yet recorded, as one period and never overdue', () => {
    const period = nextPayPeriod(daily, '2031-03-16', '2031-03-20')!;
    expect(period).toEqual({ start: '2031-03-17', end: '2031-03-20' });
    expect(periodDays(period)).toBe(4);
    expect(dueText(period, '2031-03-20')).toBe('Due today');
  });

  it('is due tomorrow once today is recorded', () => {
    const period = nextPayPeriod(daily, '2031-03-20', '2031-03-20')!;
    expect(period).toEqual({ start: '2031-03-21', end: '2031-03-21' });
    expect(dueText(period, '2031-03-20')).toBe('Due in 1 day');
  });

  it('stops at the last day', () => {
    expect(nextPayPeriod({ ...daily, endedOn: '2031-03-18' }, '2031-03-16', '2031-03-20')).toEqual({
      start: '2031-03-17',
      end: '2031-03-18',
    });
  });
});

describe('pay from a rate', () => {
  it('multiplies days or hours by the rate, to the nearest cent', () => {
    expect(payForUnits(5, 8000)).toBe(40000);
    expect(payForUnits(7.5, 1525)).toBe(11438);
    expect(payForUnits(0.25, 1001)).toBe(250);
  });

  it('names the units and the rate', () => {
    expect(unitsText(1, 'day')).toBe('1 day');
    expect(unitsText(7.5, 'hour')).toBe('7.5 hours');
    expect(rateSuffix('fixed')).toBe('');
    expect(rateSuffix('hour')).toBe(' per hour');
  });
});
