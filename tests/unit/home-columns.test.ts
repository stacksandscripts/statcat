import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { homeColumns } from '../../app/home-columns';
import { CREATES } from '../../components/financial-action';

const quiet = { bulkRevenueCents: 0, deferredRevenueCents: 0, interestRevenueCents: 0 };

describe('the Days table', () => {
  it('leaves out a kind of revenue the fortnight has none of', () => {
    const headers = homeColumns([], [quiet, quiet]).map((column) => column.header);
    expect(headers).toEqual(['Day', 'Revenue', 'Expenses', 'Net']);
  });

  it('shows it again once one day has some, even a correction below zero', () => {
    const headers = homeColumns(
      [],
      [quiet, { ...quiet, bulkRevenueCents: 1_250, deferredRevenueCents: -300 }],
    ).map((column) => column.header);
    expect(headers).toEqual(['Day', 'Product sales', 'Credit', 'Revenue', 'Expenses', 'Net']);
  });
});

describe('the Days table for a shop that counts at the counter', () => {
  const single = [{ key: 'counter', header: 'Counter', cents: () => 0 }];
  const lines = [
    { key: 'line-1', header: 'Window', cents: () => 0 },
    { key: 'line-2', header: 'Floor', cents: () => 0 },
  ];

  it('does not repeat Revenue as a lone Counter column', () => {
    expect(homeColumns(single, [quiet]).map((column) => column.header)).toEqual([
      'Day',
      'Revenue',
      'Expenses',
      'Net',
    ]);
  });

  it('keeps Counter beside another kind of revenue, and always keeps a column per line', () => {
    expect(
      homeColumns(single, [{ ...quiet, bulkRevenueCents: 500 }]).map((column) => column.header),
    ).toEqual(['Day', 'Counter', 'Product sales', 'Revenue', 'Expenses', 'Net']);
    expect(homeColumns(lines, [quiet]).map((column) => column.header)).toEqual([
      'Day',
      'Window',
      'Floor',
      'Revenue',
      'Expenses',
      'Net',
    ]);
  });
});

describe('buttons that open a form', () => {
  it('mark only the ones that start something new, and never with an outward arrow', () => {
    for (const label of ['Record sale', 'Record expense', 'New invoice', 'Add type'])
      expect(CREATES.test(label), label).toBe(true);
    for (const label of ['Manage debt', 'Adjust count', 'Void invoice', 'Issue invoice'])
      expect(CREATES.test(label), label).toBe(false);
    expect(readFileSync('components/financial-action.tsx', 'utf8')).not.toContain('↗');
  });
});
