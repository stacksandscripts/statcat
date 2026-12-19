import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DataTable, slipRoles, type Column } from '@/components/data-table';

/**
 * A table's place on a phone.
 *
 * Every table used to become a stack of label and value pairs on a phone,
 * which read as a form, not a ledger. Each row is now a slip: the stylesheet
 * re-lays the same cells by the role in `data-slip`, so the roles a table is
 * given (and the ones worked out for it) are what decide the phone layout.
 */

const COLUMNS: Column[] = [
  { key: 'name', header: 'Name', lead: true },
  { key: 'kind', header: 'Kind', slip: 'eyebrow' },
  { key: 'count', header: 'Entries', numeric: true },
  { key: 'amount', header: 'Amount', numeric: true },
  { key: 'notes', header: 'Notes', slip: 'note' },
  { key: 'share', header: '', className: 'bar-cell' },
  { key: 'manage', header: '' },
];

describe('slipRoles', () => {
  it('keeps the role a column names, and works out the rest from its shape', () => {
    expect(Object.fromEntries(slipRoles(COLUMNS))).toEqual({
      name: 'lead',
      kind: 'eyebrow',
      count: 'meta',
      amount: 'figure',
      notes: 'note',
      share: 'bar',
      manage: 'actions',
    });
  });

  it('gives a slip one figure only: the named one wins over the last amount', () => {
    const roles = slipRoles([
      { key: 'name', header: 'Name', lead: true },
      { key: 'paid', header: 'Paid', numeric: true, slip: 'figure' },
      { key: 'left', header: 'Left', numeric: true },
    ]);
    expect(roles.get('paid')).toBe('figure');
    expect(roles.get('left')).toBe('meta');
  });

  it('treats the first column as the name when none is marked, and a column headed Actions as actions', () => {
    const roles = slipRoles([
      { key: 'who', header: 'Who' },
      { key: 'do', header: 'Actions' },
    ]);
    expect(roles.get('who')).toBe('lead');
    expect(roles.get('do')).toBe('actions');
  });
});

describe('DataTable', () => {
  const html = renderToStaticMarkup(
    createElement(DataTable, {
      title: 'Invented',
      caption: 'Invented rows',
      columns: COLUMNS,
      empty: 'Nothing.',
      rows: [
        {
          key: '1',
          cells: {
            name: 'Larkspur',
            kind: 'Supplies',
            count: 2,
            amount: '$4.00',
            notes: '—',
            share: null,
            manage: 'Open',
          },
        },
      ],
    }),
  );

  it('marks the table and each cell with its place on a slip', () => {
    expect(html).toMatch(/<table[^>]*class="[^"]*\bslips\b/);
    expect(html).toMatch(/<td[^>]*data-slip="lead"[^>]*>/);
    expect(html).toMatch(/<td[^>]*data-slip="eyebrow"[^>]*>/);
    expect(html).toMatch(/<td[^>]*data-slip="figure"[^>]*>/);
    expect(html).toMatch(/<td[^>]*data-slip="actions"[^>]*>/);
  });

  it('marks a cell with nothing in it, so a slip leaves it out', () => {
    const note = /<td[^>]*data-slip="note"[^>]*>/.exec(html)?.[0] ?? '';
    expect(note).toMatch(/\bcell-none\b/);
    const figure = /<td[^>]*data-slip="figure"[^>]*>/.exec(html)?.[0] ?? '';
    expect(figure).not.toMatch(/\bcell-none\b/);
  });

  it('can keep a layout of its own', () => {
    const own = renderToStaticMarkup(
      createElement(DataTable, {
        title: 'Invented',
        caption: 'Invented rows',
        columns: COLUMNS,
        empty: 'Nothing.',
        slips: false,
        rows: [{ key: '1', cells: { name: 'Larkspur' } }],
      }),
    );
    expect(own).not.toMatch(/<table[^>]*class="[^"]*\bslips\b/);
  });
});

describe('a long table', () => {
  const table = (count: number, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(DataTable, {
        title: 'Invented',
        caption: 'Invented rows',
        columns: COLUMNS,
        empty: 'Nothing.',
        noun: 'things',
        rows: Array.from({ length: count }, (_, i) => ({
          key: String(i),
          cells: { name: `Row ${i}`, amount: '$1.00' },
        })),
        ...extra,
      }),
    );

  it('is marked to be cut short on a phone, and offers the rest by name', () => {
    const html = table(9);
    expect(html).toMatch(/<table[^>]*class="[^"]*\bcapped\b/);
    expect(html).toContain('Show all 9 things');
    expect(html).toContain('Show the first 6 only');
    expect(html).toMatch(/<label class="rows-more"><input type="checkbox"/);
  });

  it('is left whole when hiding rows would save a row or two', () => {
    const html = table(8);
    expect(html).not.toMatch(/\bcapped\b/);
    expect(html).not.toContain('Show all');
  });

  it('is left to its ledger when it has one', () => {
    const html = table(30, { ledger: { figure: 'amount', noun: 'things' } });
    expect(html).not.toMatch(/<table[^>]*class="[^"]*\bcapped\b/);
    expect(html).not.toContain('rows-more"');
  });
});
