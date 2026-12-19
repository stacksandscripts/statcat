import { describe, expect, it } from 'vitest';
import {
  buildReportCsv,
  centsToDecimal,
  escapeCsvValue,
  toCsvRow,
  exportFilename,
} from '@/lib/reporting/csv';
import type { Report } from '@/lib/reporting/queries';

describe('centsToDecimal', () => {
  it('writes a plain number a spreadsheet will parse', () => {
    // No currency symbol and no thousands separator: with either, Excel reads
    // the cell as text and every downstream sum silently returns zero.
    expect(centsToDecimal(123456)).toBe('1234.56');
    expect(centsToDecimal(5)).toBe('0.05');
    expect(centsToDecimal(0)).toBe('0.00');
    expect(centsToDecimal(-1234)).toBe('-12.34');
    expect(centsToDecimal(100)).toBe('1.00');
  });
});

describe('escapeCsvValue', () => {
  it('quotes values containing a delimiter, quote or newline', () => {
    expect(escapeCsvValue('plain')).toBe('plain');
    expect(escapeCsvValue('a,b')).toBe('"a,b"');
    expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvValue('line\nbreak')).toBe('"line\nbreak"');
  });

  it('neutralises formula injection', () => {
    // Notes and product names are free text. A note beginning with = would
    // otherwise execute when the export is opened in Excel.
    expect(escapeCsvValue('=1+1')).toBe("'=1+1");
    expect(escapeCsvValue('+41')).toBe("'+41");
    // A value that starts like a number but carries an expression is still
    // guarded. (A plain negative number is not a formula; see below.)
    expect(escapeCsvValue('-2+3')).toBe("'-2+3");
    expect(escapeCsvValue('-cmd|calc')).toBe("'-cmd|calc");
    expect(escapeCsvValue('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvValue('=HYPERLINK("http://evil","click")')).toBe(
      '"\'=HYPERLINK(""http://evil"",""click"")"',
    );
  });

  it('neutralises a formula behind leading spaces or in full-width characters', () => {
    // Spreadsheets trim leading whitespace before deciding a cell is a
    // formula, and some fold full-width signs to their ASCII forms on import.
    expect(escapeCsvValue(' =HYPERLINK("http://example.invalid")')).toBe(
      `"' =HYPERLINK(""http://example.invalid"")"`,
    );
    expect(escapeCsvValue('  +1+1')).toBe("'  +1+1");
    expect(escapeCsvValue('\uFF1DSUM(A1)')).toBe("'\uFF1DSUM(A1)");
    expect(escapeCsvValue('\uFF20cmd')).toBe("'\uFF20cmd");
    // Ordinary text that merely contains a sign is left alone.
    expect(escapeCsvValue('Tea - loose')).toBe('Tea - loose');
    expect(escapeCsvValue(' plain')).toBe(' plain');
  });

  it('writes a negative amount as a number, not as text', () => {
    // Second review. Every negative amount was prefixed like a formula and
    // exported as the text '-12.34, so Excel left loss periods out of every
    // SUM and the file stopped reconciling with the dashboard.
    expect(escapeCsvValue(centsToDecimal(-1234))).toBe('-12.34');
    expect(escapeCsvValue('-2')).toBe('-2');
    expect(escapeCsvValue(-150000)).toBe('-150000');
    expect(toCsvRow(['Net', centsToDecimal(-150000)])).toBe('Net,-1500.00');
  });

  it('leaves empty values empty', () => {
    expect(escapeCsvValue(null)).toBe('');
    expect(escapeCsvValue(undefined)).toBe('');
    expect(escapeCsvValue('')).toBe('');
  });
});

const report: Report = {
  from: '2026-03-01',
  to: '2026-03-02',
  grouping: 'day',
  lines: [],
  periods: [
    {
      bucketStart: '2026-03-01',
      bucketEnd: '2026-03-01',
      label: '2026-03-01',
      counterRevenueCents: 100000,
      lineCents: {},
      deferredRevenueCents: 0,
      interestRevenueCents: 0,
      bulkRevenueCents: 50000,
      totalRevenueCents: 150000,
      expensesCents: 25000,
      netCents: 125000,
      isPartial: false,
    },
    {
      bucketStart: '2026-03-02',
      bucketEnd: '2026-03-02',
      label: '2026-03-02',
      counterRevenueCents: 0,
      lineCents: {},
      deferredRevenueCents: 0,
      interestRevenueCents: 0,
      bulkRevenueCents: 0,
      totalRevenueCents: 0,
      expensesCents: 0,
      netCents: 0,
      isPartial: false,
    },
  ],
  totals: {
    counterRevenueCents: 100000,
    lineCents: {},
    deferredRevenueCents: 0,
    interestRevenueCents: 0,
    bulkRevenueCents: 50000,
    totalRevenueCents: 150000,
    expensesCents: 25000,
    netCents: 125000,
    tradingDays: 1,
  },
  tax: [],
  categories: [{ categoryName: 'Premises', amountCents: 25000, entryCount: 1 }],
  products: [
    {
      brandName: 'Highland Supply',
      varietyName: '=Morning Blend',
      typeName: 'Coffee',
      unitKind: 'weight',
      quantity: 3,
      amount: 336,
      amountCents: 50000,
    },
    {
      brandName: 'Killco',
      varietyName: 'Test Candle',
      typeName: 'Candle',
      unitKind: 'count',
      quantity: 2,
      amount: 2,
      amountCents: 40000,
    },
  ],
};

const BUSINESS = { name: 'Invented Goods Co', shortName: 'Invented', currency: 'EUR' } as const;

describe('buildReportCsv', () => {
  const csv = buildReportCsv(report, {
    business: BUSINESS,
    shopName: 'South',
    generatedAt: new Date('2026-09-10T12:00:00Z'),
    generatedBy: 'Ari Invented',
    appVersion: '0.1.0',
  });

  it('says which shop the figures are for', () => {
    expect(csv).toContain('# Shop,South');
  });

  it('names the business and its currency, from its settings', () => {
    expect(csv.startsWith('# Invented Goods Co revenue report\r\n')).toBe(true);
    expect(csv).toContain('# Source,Invented Goods Co dashboard (local database)');
    expect(csv).toContain('# Amounts,"Decimal EUR. Counter, bulk');
    expect(csv).not.toContain('USD');
  });

  it('leads with provenance, so a shared file can be placed later', () => {
    expect(csv).toContain('# Generated at,2026-09-10T12:00:00.000Z');
    expect(csv).toContain('# Generated by,Ari Invented');
    expect(csv).toContain('# Range from,2026-03-01');
    expect(csv).toContain('# Range to,2026-03-02');
    expect(csv).toContain('# Grouping,day');
    expect(csv).toContain('# Application version,0.1.0');
  });

  it('states the conventions a reader would otherwise have to guess', () => {
    expect(csv).toContain('separate and additive');
    expect(csv).toContain('# Voided entries,Excluded.');
  });

  it('writes one row per period, including empty ones', () => {
    expect(csv).toContain(
      '2026-03-01,2026-03-01,2026-03-01,no,1000.00,500.00,0.00,0.00,1500.00,250.00,1250.00',
    );
    expect(csv.split('\r\n')).toContain(
      '2026-03-02,2026-03-02,2026-03-02,no,0.00,0.00,0.00,0.00,0.00,0.00,0.00',
    );
  });

  it('carries the totals so the file stands alone', () => {
    expect(csv).toContain('Total revenue,1500.00');
    // Always present, so a spreadsheet built on the export keeps its columns
    // whether or not the range had a loan in it.
    expect(csv).toContain('Loan interest received,0.00');
    expect(csv).toContain('Net,1250.00');
    expect(csv).toContain('Days traded,1');
  });

  it('escapes a product name that looks like a formula', () => {
    expect(csv).toContain("Coffee,Highland Supply,'=Morning Blend,3,336,g,500.00");
  });

  it('gives each product its amount in its own unit, never added together', () => {
    expect(csv).toContain('Product type,Brand,Name,Items,Amount,Unit,Revenue');
    expect(csv).toContain('Candle,Killco,Test Candle,2,2,units,400.00');
  });

  it('uses CRLF line endings', () => {
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.split('\r\n').length).toBeGreaterThan(10);
  });
});

describe('exportFilename', () => {
  it('names the file after what is in it', () => {
    expect(exportFilename(report, 'North', BUSINESS)).toBe(
      'invented-goods-co-north-day-2026-03-01-to-2026-03-02.csv',
    );
    // A name an owner typed cannot break the file name.
    expect(exportFilename(report, 'Elm St. / West', BUSINESS)).toBe(
      'invented-goods-co-elm-st-west-day-2026-03-01-to-2026-03-02.csv',
    );
    expect(exportFilename(report, 'North', { name: 'Café Ñandú', shortName: null })).toBe(
      'cafe-nandu-north-day-2026-03-01-to-2026-03-02.csv',
    );
  });
});

describe('buildReportCsv for a shop that counts in lines', () => {
  const lines = [
    { id: 7, name: 'Window' },
    { id: 9, name: 'Floor' },
  ];
  const inLines: Report = {
    ...report,
    lines,
    periods: report.periods.map((period) => ({
      ...period,
      lineCents: { '7': period.counterRevenueCents - 1_000, '9': 1_000 },
    })),
    totals: {
      ...report.totals,
      lineCents: { '7': report.totals.counterRevenueCents - 1_000, '9': 1_000 },
    },
  };
  const csv = buildReportCsv(inLines, {
    business: BUSINESS,
    shopName: 'South',
    generatedAt: new Date('2026-09-10T12:00:00Z'),
    generatedBy: 'Ari Invented',
    appVersion: '0.1.0',
  });
  const rows = csv.split('\r\n');

  it('adds a column per line beside Counter revenue, which stays as the check', () => {
    expect(rows).toContain(
      'Period,Period start,Period end,Partial period,Counter revenue,Window,Floor,Product sales revenue,Credit payments received,Loan interest received,Total revenue,Expenses,Net',
    );
  });

  it('carries each line in the totals', () => {
    expect(rows).toContain('Floor,10.00');
  });

  it('says what the lines are', () => {
    expect(csv).toContain('# Counter lines,"Window, Floor: counted separately');
  });

  it('adds nothing for a shop without lines', () => {
    const plain = buildReportCsv(report, {
      business: BUSINESS,
      shopName: 'South',
      generatedAt: new Date('2026-09-10T12:00:00Z'),
      generatedBy: 'Ari Invented',
      appVersion: '0.1.0',
    });
    expect(plain).not.toContain('Counter lines');
    expect(plain).not.toContain('Window');
  });
});
