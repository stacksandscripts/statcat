import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/import/csv';
import {
  MAX_IMPORT_ROWS,
  checkImport,
  templateHeaders,
  type ImportContext,
} from '@/lib/import/check';

/**
 * Checking an imported CSV file (Phase 5). Every row's problems are listed
 * with the line they are on, and nothing is offered for saving unless there
 * are none. Invented names and figures throughout.
 */

describe('parseCsv', () => {
  it('reads plain values, quoted values, doubled quotes and both line endings', () => {
    const result = parseCsv('a,b,c\r\n"x, y","say ""hi""",\n1,2,3');
    expect(result).toEqual({
      ok: true,
      rows: [
        ['a', 'b', 'c'],
        ['x, y', 'say "hi"', ''],
        ['1', '2', '3'],
      ],
    });
  });

  it('drops the byte-order mark Excel writes, and keeps a newline inside quotes', () => {
    const result = parseCsv('﻿Date,Notes\n2026-01-02,"two\nlines"\n');
    expect(result).toEqual({
      ok: true,
      rows: [
        ['Date', 'Notes'],
        ['2026-01-02', 'two\nlines'],
      ],
    });
  });

  it('keeps an empty last value after a closing quote', () => {
    expect(parseCsv('"a",""')).toEqual({ ok: true, rows: [['a', '']] });
  });

  it('refuses an unclosed quote, text after a closing quote, and a stray quote', () => {
    expect(parseCsv('a\n"open,b\nc')).toEqual({
      ok: false,
      error: 'A quote mark opened on line 2 is never closed.',
    });
    expect(parseCsv('"a"b,c')).toEqual({
      ok: false,
      error: 'Line 1 has text after a closing quote mark.',
    });
    expect(parseCsv('ok\nab"c')).toEqual({
      ok: false,
      error: 'Line 2 has a quote mark in the middle of a value.',
    });
  });
});

const context = (overrides: Partial<ImportContext> = {}): ImportContext => ({
  lines: [],
  categories: [
    { id: 1, name: 'Supplies', paysStaff: false },
    { id: 2, name: 'Salary', paysStaff: true },
    { id: 3, name: 'Premises', paysStaff: false },
  ],
  payees: [
    { id: 10, name: 'Corner Wholesale', categoryIds: [1] },
    { id: 11, name: 'Harbour Lettings', categoryIds: [3] },
  ],
  staff: [{ id: 20, name: 'Avery Example' }],
  recordedDays: new Set(['2026-01-05']),
  ...overrides,
});

const LINES = [
  { id: 7, name: 'Window' },
  { id: 8, name: 'Floor' },
];

describe('templateHeaders', () => {
  it('has one amount for a shop that counts one figure, and a column per line otherwise', () => {
    expect(templateHeaders('revenue', [])).toEqual(['Date', 'Amount', 'Notes']);
    expect(templateHeaders('revenue', LINES)).toEqual(['Date', 'Window', 'Floor', 'Notes']);
    expect(templateHeaders('expenses', LINES)).toEqual([
      'Date',
      'Category',
      'Paid to',
      'Amount',
      'Notes',
    ]);
  });
});

describe('checkImport: the file as a whole', () => {
  it('refuses an empty file, and one with headings only', () => {
    expect(checkImport('revenue', '', context()).problems[0]!.message).toMatch(/empty/);
    expect(checkImport('revenue', 'Date,Amount\n\n,,\n', context()).problems[0]!.message).toMatch(
      /no entries/,
    );
  });

  it('names missing, unknown and repeated columns, and saves nothing', () => {
    const result = checkImport(
      'expenses',
      'date,Category,Amount,Colour,amount\n2026-01-02,Supplies,1,x,1',
      context(),
    );
    expect(result.rows).toEqual([]);
    expect(result.problems.map((p) => p.message)).toEqual([
      expect.stringMatching(/"Colour" is not a column/),
      '"amount" is there twice.',
      'The "Paid to" column is missing.',
    ]);
    expect(result.problems.every((p) => p.line === 1)).toBe(true);
  });

  it(`refuses more than ${MAX_IMPORT_ROWS} rows`, () => {
    const body = Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => '2026-02-01,1').join('\n');
    const result = checkImport('revenue', `Date,Amount\n${body}`, context());
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]!.message).toMatch(/Split it/);
  });

  it('matches headings in any case and order, with notes optional', () => {
    const result = checkImport('revenue', 'AMOUNT, date \n"1,234.50",2026-01-02', context());
    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([
      { line: 2, businessDate: '2026-01-02', amountCents: 123450, lines: [], notes: null },
    ]);
  });
});

describe('checkImport: daily revenue', () => {
  it('lists every problem on every line, with its line number, and offers no rows', () => {
    const file = [
      'Date,Amount,Notes',
      '2026-01-02,100,fine',
      '02/01/2026,100,',
      '2026-02-30,abc,',
      '2026-01-05,50,',
      '2026-01-02,60,',
      '',
      '2026-01-07,-5,',
    ].join('\n');
    const result = checkImport('revenue', file, context());
    expect(result.rows).toEqual([]);
    expect(result.problems).toEqual([
      { line: 3, message: 'Date: "02/01/2026" is not a date in YYYY-MM-DD form, like 2026-03-31.' },
      { line: 4, message: 'Date: "2026-02-30" is not a date in YYYY-MM-DD form, like 2026-03-31.' },
      { line: 4, message: 'Amount: Enter a valid amount.' },
      {
        line: 5,
        message:
          'Date: 2026-01-05 already has counter revenue recorded. Correct it on the Corrections page instead.',
      },
      { line: 6, message: 'Date: 2026-01-02 is also on line 2. A day is recorded once.' },
      { line: 8, message: 'Amount: revenue cannot be negative.' },
    ]);
  });

  it('reads one amount per line for a shop that counts in lines, and their sum', () => {
    const file = 'Date,Window,Floor,Notes\n2026-01-02,10.50,4,busy\n2026-01-03,0,0,';
    const result = checkImport('revenue', file, context({ lines: LINES }));
    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([
      {
        line: 2,
        businessDate: '2026-01-02',
        amountCents: 1450,
        lines: [
          { lineId: 7, amountCents: 1050 },
          { lineId: 8, amountCents: 400 },
        ],
        notes: 'busy',
      },
      {
        line: 3,
        businessDate: '2026-01-03',
        amountCents: 0,
        lines: [
          { lineId: 7, amountCents: 0 },
          { lineId: 8, amountCents: 0 },
        ],
        notes: null,
      },
    ]);
  });

  it('needs every line, and checks a total given beside them', () => {
    const file = 'Date,Window,Floor,Amount\n2026-01-02,10,,10\n2026-01-03,10,5,16';
    const result = checkImport('revenue', file, context({ lines: LINES }));
    expect(result.problems).toEqual([
      { line: 2, message: 'Floor: Enter an amount.' },
      { line: 3, message: 'Amount: the lines add up to 15.00, not 16.00.' },
    ]);
  });

  it('wants the line columns, not one amount, from a shop that counts in lines', () => {
    const result = checkImport('revenue', 'Date,Amount\n2026-01-02,10', context({ lines: LINES }));
    expect(result.problems.map((p) => p.message)).toEqual([
      'The "Window" column is missing.',
      'The "Floor" column is missing.',
    ]);
  });
});

describe('checkImport: amounts written with a decimal comma', () => {
  it('refuses the row rather than reading "12,50" as twelve hundred and fifty', () => {
    // Quoted, as a spreadsheet writes a value holding a comma.
    const file = ['Date,Amount,Notes', '2026-01-03,"12,50",'].join('\n');
    const result = checkImport('revenue', file, context());
    expect(result.rows).toEqual([]);
    expect(result.problems).toEqual([
      {
        line: 2,
        message:
          'Amount: Use a point before the cents, like 12.50. A comma can only separate thousands, like 1,250.00.',
      },
    ]);
  });
});

describe('checkImport: expenses', () => {
  it('reads payees for most categories and staff for salary', () => {
    const file = [
      'Date,Category,Paid to,Amount,Notes',
      '2026-01-02,supplies,corner wholesale,$12.00,bags',
      '2026-01-02,Salary,Avery Example,300,',
    ].join('\n');
    const result = checkImport('expenses', file, context());
    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([
      expect.objectContaining({
        line: 2,
        categoryId: 1,
        payeeId: 10,
        staffId: null,
        amountCents: 1200,
        notes: 'bags',
      }),
      expect.objectContaining({
        line: 3,
        categoryId: 2,
        payeeId: null,
        staffId: 20,
        amountCents: 30000,
      }),
    ]);
  });

  it('never creates a category, payee or staff name, and says where to add one', () => {
    const file = [
      'Date,Category,Paid to,Amount',
      '2026-01-02,Suplies,Corner Wholesale,5',
      '2026-01-02,Supplies,Someone New,5',
      '2026-01-02,Supplies,Harbour Lettings,5',
      '2026-01-02,Salary,Nobody Here,5',
      '2026-01-02,Supplies,,0',
      '2026-01-02,,Corner Wholesale,5',
    ].join('\n');
    const result = checkImport('expenses', file, context());
    expect(result.rows).toEqual([]);
    expect(result.problems).toEqual([
      {
        line: 2,
        message:
          'Category: there is no category called "Suplies". Add it on the Lists page first, or use one that is there.',
      },
      {
        line: 3,
        message:
          'Paid to: there is no payee called "Someone New". Add them on the Lists page first.',
      },
      {
        line: 4,
        message:
          'Paid to: Harbour Lettings is not paid under Supplies. Tag them with it on the Lists page, or check the category.',
      },
      {
        line: 5,
        message:
          'Paid to: there is no one called "Nobody Here" in Staff. Add them on the Lists page first.',
      },
      { line: 6, message: 'Amount: an expense must be greater than zero.' },
      { line: 6, message: 'Paid to: enter who was paid, as named in Payees on the Lists page.' },
      { line: 7, message: 'Category: enter the expense category.' },
    ]);
  });

  it('allows several expenses on one day, which revenue does not', () => {
    const file =
      'Date,Category,Paid to,Amount\n2026-01-05,Supplies,Corner Wholesale,5\n2026-01-05,Supplies,Corner Wholesale,6';
    const result = checkImport('expenses', file, context());
    expect(result.problems).toEqual([]);
    expect(result.rows).toHaveLength(2);
  });
});
