import { describe, expect, it } from 'vitest';
import { buildReportPdf, type PdfContext, type ReportPdfInput } from '@/lib/reporting/pdf';
import type { Report } from '@/lib/reporting/queries';
import type { DaySummaryPoint, RangeBreakdown } from '@/lib/reporting/summary';
import { addDays } from '@/lib/reporting/range';
import { pdfGrouping } from '@/lib/reporting/pdf-summary';
import { pdfText } from './pdf-text';

/**
 * The PDF is the artifact that leaves the building, and it had a bug the
 * end-to-end test could not see: that test downloads the file and checks its
 * name and that bytes arrive, which a report with a shifted total row passes
 * perfectly well.
 *
 * `table()` now refuses a footer whose length does not match its columns, so
 * rendering a real report is itself the regression test: drop a total and this
 * throws instead of quietly printing every figure one column to the left.
 */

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
      counterRevenueCents: 1_000_00,
      lineCents: {},
      bulkRevenueCents: 500_00,
      deferredRevenueCents: 200_00,
      interestRevenueCents: 0,
      totalRevenueCents: 1_700_00,
      expensesCents: 300_00,
      netCents: 1_400_00,
      isPartial: false,
    },
  ],
  totals: {
    counterRevenueCents: 1_000_00,
    lineCents: {},
    bulkRevenueCents: 500_00,
    deferredRevenueCents: 200_00,
    interestRevenueCents: 0,
    totalRevenueCents: 1_700_00,
    expensesCents: 300_00,
    netCents: 1_400_00,
    tradingDays: 1,
  },
  tax: [],
  categories: [{ categoryName: 'Premises', amountCents: 300_00, entryCount: 1 }],
  products: [
    {
      brandName: 'Highland Supply',
      varietyName: 'Morning Blend',
      typeName: 'Coffee',
      unitKind: 'weight',
      quantity: 3,
      amount: 336,
      amountCents: 500_00,
    },
  ],
};

const breakdown: RangeBreakdown = {
  calendarDays: 2,
  tradingDays: 1,
  totalRevenueCents: 1_700_00,
  counterRevenueCents: 1_000_00,
  bulkRevenueCents: 500_00,
  deferredRevenueCents: 200_00,
  interestRevenueCents: 0,
  totalExpensesCents: 300_00,
  netCents: 1_400_00,
  counterDays: 1,
  averageCounterDayCents: 1_000_00,
  medianCounterDayCents: 1_000_00,
  bestCounterDay: {
    businessDate: '2026-03-01',
    revenueCents: 1_700_00,
    counterCents: 1_000_00,
    expensesCents: 300_00,
    netCents: 1_400_00,
    traded: true,
    hasCounterEntry: true,
    hasEntry: true,
    notes: null,
  },
  weakestCounterDay: {
    businessDate: '2026-03-01',
    revenueCents: 1_700_00,
    counterCents: 1_000_00,
    expensesCents: 300_00,
    netCents: 1_400_00,
    traded: true,
    hasCounterEntry: true,
    hasEntry: true,
    notes: null,
  },
  expenseRatio: 300 / 1700,
  days: [],
};

const business = {
  name: 'Invented Goods Co',
  shortName: null,
  currency: 'USD',
  locale: 'en-US',
  gramsPerOunce: 28,
  timezone: 'UTC',
} as const;

const context = {
  business,
  generatedAt: new Date('2026-09-17T12:00:00Z'),
  generatedBy: 'Reviewer',
  shopName: 'South',
  today: '2026-09-17',
};

/** The report as the route builds it: no period before, no stock, no appendix. */
function input(over: Partial<ReportPdfInput> = {}): ReportPdfInput {
  return { report, breakdown, previous: null, adjustments: [], includeDays: false, ...over };
}

const build = (over: Partial<ReportPdfInput> = {}, ctx: PdfContext = context) =>
  buildReportPdf(input(over), ctx);

/** The pages a pdfkit document has. */
function pageCount(pdf: Buffer): number {
  return pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;
}

const joined = (pdf: Buffer) => pdfText(pdf).join(' ').replace(/\s+/g, ' ');

describe('buildReportPdf', () => {
  it('renders a report carrying all three revenue streams', async () => {
    const pdf = await build();
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.byteLength).toBeGreaterThan(1000);
  });

  it('heads the report with the business, the shop and the range, from its settings', async () => {
    const euro = {
      ...context,
      business: { ...business, currency: 'EUR', locale: 'en-IE' },
    } as const;
    const pdf = await build({}, euro);
    const text = pdfText(pdf);
    // With no logo, the name stands where the logo would be.
    expect(text).toContain('Invented Goods Co');
    expect(text).toContain('REVENUE REPORT · SOUTH');
    expect(text).toContain('1 Mar – 2 Mar 2026');
    expect(text.join(' ')).toContain('€');
    expect(text.join(' ')).not.toContain('$');
    // The document's own title, as a PDF reader lists it.
    expect(pdf.toString('latin1')).toContain('(Invented Goods Co shop South report');
  });

  it('sets the text in the app’s own fonts, embedded', async () => {
    const raw = (await build()).toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+Geist-Regular/);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+Gloock-Regular/);
    expect(raw).not.toContain('/BaseFont /Helvetica');
  });

  it('prints the rupee sign, which the embedded font has, and a code for one it lacks', async () => {
    const rupees = {
      ...context,
      business: { ...business, currency: 'INR', locale: 'en-IN' },
    } as const;
    expect(joined(await build({}, rupees))).toContain('₹');
    const baht = {
      ...context,
      business: { ...business, currency: 'THB', locale: 'en-US' },
    } as const;
    const text = joined(await build({}, baht));
    expect(text).not.toContain('฿');
    expect(text).toMatch(/THB\s?[\d,]+\.\d\d/);
  });

  it('draws a PNG logo in place of the name, and the name when it cannot draw one', async () => {
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
        '0000000d49444154789c63d0aa48fb0f0003e00208c695c9dc0000000049454e44ae426082',
      'hex',
    );
    const withLogo = await build(
      {},
      { ...context, logo: { contentType: 'image/png', bytes: png } },
    );
    expect(withLogo.toString('latin1')).toContain('/Subtype /Image');
    // The name still heads it, beside the shop.
    expect(pdfText(withLogo)).toContain('INVENTED GOODS CO · REVENUE REPORT · SOUTH');

    const webp = await build(
      {},
      { ...context, logo: { contentType: 'image/webp', bytes: Buffer.from('RIFF0000WEBP') } },
    );
    expect(webp.toString('latin1')).not.toContain('/Subtype /Image');
    expect(pdfText(webp)).toContain('Invented Goods Co');
  });

  it('numbers every page and says whose report it is on each', async () => {
    const pdf = await build({ includeDays: true });
    const pages = pageCount(pdf);
    expect(pages).toBeGreaterThanOrEqual(3);
    const text = pdfText(pdf);
    for (let page = 1; page <= pages; page++) expect(text).toContain(`Page ${page} of ${pages}`);
    // From page 2, a running header with the business, the shop and the range.
    expect(
      text.filter(
        (run) => run === 'Invented Goods Co · South · Revenue report, 1 Mar – 2 Mar 2026',
      ),
    ).toHaveLength(pages - 1);
  });

  it('says when it was made in the business’s own time, not UTC', async () => {
    const newYork = { ...context, business: { ...business, timezone: 'America/New_York' } };
    const text = joined(await build({}, newYork));
    // 12:00 UTC on 17 September is 8:00 in the morning in New York.
    expect(text).toContain('Generated Sep 17, 2026, 8:00 AM by Reviewer');
    expect(text).not.toContain('UTC');
  });

  it('compares each headline figure with the same number of days before', async () => {
    const previous = {
      from: '2026-02-27',
      to: '2026-02-28',
      report: {
        totals: { ...report.totals, bulkRevenueCents: 250_00, totalRevenueCents: 1_450_00 },
        categories: [{ categoryName: 'Premises', amountCents: 200_00, entryCount: 1 }],
        periods: [],
      },
      breakdown: {
        ...breakdown,
        totalRevenueCents: 1_450_00,
        totalExpensesCents: 200_00,
        netCents: 1_250_00,
        averageCounterDayCents: 800_00,
      },
    };
    const text = joined(await build({ previous }));
    expect(text).toContain('compared with the 2 days before (27 Feb – 28 Feb 2026)');
    // Revenue 1,700 against 1,450 is up 17%; expenses 300 against 200, up 50%.
    expect(text).toContain('▲ 17% vs $1,450.00');
    expect(text).toContain('▲ 50% vs $200.00');
    expect(text).toContain('Product sales rose 100% against the 2 days before.');
  });

  it('says so when nothing was recorded before the range to compare with', async () => {
    const text = joined(await build());
    expect(text).toContain('nothing recorded before it to compare with');
    expect(text).not.toContain('▲');
  });

  it('shows loan interest only for a range in which a loan earned some', async () => {
    expect(pdfText(await build())).not.toContain('INTEREST');

    // The period table gains a column, and its total must still line up:
    // table() refuses a footer of the wrong length.
    const withInterest: Report = {
      ...report,
      periods: report.periods.map((period, i) => ({
        ...period,
        interestRevenueCents: i === 0 ? 30_00 : 0,
        totalRevenueCents: period.totalRevenueCents + (i === 0 ? 30_00 : 0),
      })),
      totals: {
        ...report.totals,
        interestRevenueCents: 30_00,
        totalRevenueCents: report.totals.totalRevenueCents + 30_00,
      },
    };
    const text = pdfText(
      await build({
        report: withInterest,
        breakdown: { ...breakdown, interestRevenueCents: 30_00 },
      }),
    );
    expect(text).toContain('INTEREST');
    expect(text).toContain('$30.00');
  });

  it('describes an ordinary counter day, not one swollen by product sales', async () => {
    const text = pdfText(await build());
    for (const label of [
      'Average counter day'.toUpperCase(),
      'Best counter day',
      'Weakest counter day',
    ]) {
      expect(text).toContain(label);
    }
    // The fixture's day took $1,000.00 at the counter and $1,700.00 in all.
    expect(text).toContain('Sun 1 Mar · $1,000.00');
    expect(text.join('\n')).not.toContain('· $1,700.00');
  });

  it('lists stock counted up or down, valued only when cost was asked for', async () => {
    const valued = joined(
      await build({
        adjustments: [
          { reason: 'damaged', entries: 3, valueCents: -45_00, uncosted: 1 },
          { reason: 'unexplained', entries: 1, valueCents: 2_00, uncosted: 0 },
        ],
      }),
    );
    expect(valued).toContain('Stock counted up or down');
    expect(valued).toContain('Damaged');
    expect(valued).toContain('No reason given');
    expect(valued).toContain('-$45.00');
    expect(valued).toContain('1 entry without a cost, not valued');

    const unvalued = pdfText(
      await build({
        adjustments: [{ reason: 'stolen', entries: 2, valueCents: null, uncosted: 0 }],
      }),
    );
    expect(unvalued).toContain('Stolen or missing');
    expect(unvalued).not.toContain('AT COST');
  });

  it('still renders when a range collected nothing', async () => {
    const empty: Report = {
      ...report,
      periods: [],
      totals: {
        counterRevenueCents: 0,
        lineCents: {},
        bulkRevenueCents: 0,
        deferredRevenueCents: 0,
        interestRevenueCents: 0,
        totalRevenueCents: 0,
        expensesCents: 0,
        netCents: 0,
        tradingDays: 0,
      },
      tax: [],
      categories: [],
      products: [],
    };
    const pdf = await build({
      report: empty,
      breakdown: {
        ...breakdown,
        tradingDays: 0,
        counterDays: 0,
        bestCounterDay: null,
        weakestCounterDay: null,
        expenseRatio: null,
      },
    });
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});

function point(businessDate: string, over: Partial<DaySummaryPoint> = {}): DaySummaryPoint {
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

function periodFor(date: string, end = date): Report['periods'][number] {
  return {
    bucketStart: date,
    bucketEnd: end,
    label: date,
    counterRevenueCents: 0,
    lineCents: {},
    bulkRevenueCents: 0,
    deferredRevenueCents: 0,
    interestRevenueCents: 0,
    totalRevenueCents: 0,
    expensesCents: 0,
    netCents: 0,
    isPartial: false,
  };
}

/** A Sunday-to-Sunday week with one closed day and one nobody recorded. */
const WEEK_DAYS: DaySummaryPoint[] = [
  point('2026-10-25', {
    traded: true,
    hasCounterEntry: true,
    hasEntry: true,
    revenueCents: 1,
    counterCents: 1,
  }),
  point('2026-10-26', {
    hasCounterEntry: true,
    hasEntry: true,
    notes: 'Shop closed for the holiday',
  }),
  point('2026-10-27'),
  point('2026-10-28', {
    traded: true,
    hasEntry: true,
    revenueCents: 1,
    notes: 'Restock delivered',
  }),
];

describe('the report by day', () => {
  const daily: Report = {
    ...report,
    from: '2026-10-25',
    to: '2026-10-28',
    periods: WEEK_DAYS.map((d) => periodFor(d.businessDate)),
  };
  const days = { ...breakdown, calendarDays: 4, days: WEEK_DAYS, bestCounterDay: WEEK_DAYS[0]! };
  const run = (over: Partial<ReportPdfInput> = {}, today = '2026-11-02') =>
    build({ report: daily, breakdown: days, ...over }, { ...context, today });

  it('names each day of the week', async () => {
    const text = pdfText(await run());
    for (const name of ['Sun 25 Oct', 'Mon 26 Oct', 'Tue 27 Oct', 'Wed 28 Oct']) {
      expect(text).toContain(name);
    }
    expect(text).toContain('25 Oct – 28 Oct 2026');
  });

  it('says which day was closed and why, and which was never recorded', async () => {
    const text = pdfText(await run());
    expect(text).toContain('Closed · Shop closed for the holiday');
    expect(text).toContain('Not recorded');
    expect(text).toContain('Restock delivered');
  });

  it('asks for the unrecorded days to be filled in', async () => {
    expect(joined(await run())).toContain('1 day has nothing recorded.');
  });

  it('keeps expenses beside revenue in the day table, and by category in their own', async () => {
    const text = pdfText(await run());
    const header = text.indexOf('DAY');
    expect(text.slice(header, header + 8)).toEqual([
      'DAY',
      'COUNTER',
      'PRODUCT SALES',
      'CREDIT',
      'REVENUE',
      'EXPENSES',
      'NET',
      'Sun 25 Oct',
    ]);
    expect(text).toContain('Expenses by category');
  });

  it('shows a shop that counts in lines a column per line, in place of Counter', async () => {
    const lines = [
      { id: 7, name: 'Window' },
      { id: 9, name: 'Floor' },
    ];
    const split = (counter: number) => ({ '7': counter - 100, '9': 100 });
    const inLines: Report = {
      ...daily,
      lines,
      periods: daily.periods.map((period) => ({
        ...period,
        lineCents: { '7': period.counterRevenueCents, '9': 0 },
      })),
      totals: { ...daily.totals, lineCents: split(daily.totals.counterRevenueCents) },
    };
    const text = pdfText(await run({ report: inLines }));
    const header = text.indexOf('DAY');
    expect(text.slice(header, header + 3)).toEqual(['DAY', 'WINDOW', 'FLOOR']);
    expect(text).not.toContain('COUNTER');
    expect(joined(await run({ report: inLines }))).toContain(
      "Window and Floor are this shop's counter revenue, counted separately at close.",
    );
  });

  it('does not flag days after the report was run', async () => {
    expect(pdfText(await run({}, '2026-10-26'))).not.toContain('Not recorded');
  });

  it('wraps a long note rather than losing it', async () => {
    const long =
      'Closed early: the power was out across the block from noon, so the evening trade never happened';
    const noted = [...WEEK_DAYS];
    noted[1] = { ...noted[1]!, notes: long };
    const text = joined(await run({ breakdown: { ...days, days: noted } }));
    expect(text).toContain('the evening trade never happened');
  });
});

describe('a report grouped by week or longer', () => {
  const weekly: Report = {
    ...report,
    from: '2026-10-26',
    to: '2026-11-01',
    grouping: 'week',
    periods: [periodFor('2026-10-26', '2026-11-01')],
  };
  const run = (over: Partial<ReportPdfInput> = {}) =>
    build(
      { report: weekly, breakdown: { ...breakdown, days: WEEK_DAYS }, ...over },
      { ...context, today: '2026-11-02' },
    );

  it('names periods by the dates they cover', async () => {
    const text = pdfText(await run());
    expect(text).toContain('26 Oct – 1 Nov 2026');
    expect(text).not.toContain('2026-W44');
  });

  it('lists the days worth knowing about under Day notes', async () => {
    const text = pdfText(await run());
    expect(text).toContain('Day notes');
    expect(text).toContain('Closed · Shop closed for the holiday');
    expect(text).toContain('Tue 27 Oct');
    expect(text).toContain('Not recorded');
  });

  it('lists a dozen notes and sends the rest to the appendix', async () => {
    const noted = Array.from({ length: 20 }, (_, i) =>
      point(addDays('2026-10-01', i), { traded: true, hasEntry: true, notes: `Note number ${i}` }),
    );
    const without = joined(await run({ breakdown: { ...breakdown, days: noted } }));
    expect(without).toContain('Note number 11');
    expect(without).not.toContain('Note number 12');
    expect(without).toContain('8 more notes; tick “Include every day” to list them.');

    const withDays = joined(
      await run({ breakdown: { ...breakdown, days: noted }, includeDays: true }),
    );
    expect(withDays).toContain('8 more notes in the appendix.');
    expect(withDays).toContain('Note number 19');
  });

  it('counts unrecorded days over a long history instead of listing them all', async () => {
    const years = Array.from({ length: 800 }, (_, i) => point(addDays('2024-01-01', i)));
    years[100] = point(years[100]!.businessDate, {
      hasCounterEntry: true,
      hasEntry: true,
      notes: 'Closed for renovation',
    });
    const text = pdfText(
      await run({
        report: { ...weekly, grouping: 'month' },
        breakdown: { ...breakdown, calendarDays: 800, days: years },
      }),
    );
    expect(text).toContain('Closed · Closed for renovation');
    expect(text.filter((each) => each === 'Not recorded')).toHaveLength(0);
    expect(text.join(' ')).toMatch(/799 days have nothing recorded/);
  });
});

/** A year of trading, every day but Sunday, as the route would fetch it. */
function year(): { report: Report; breakdown: RangeBreakdown } {
  const from = '2025-12-01';
  const to = '2026-11-30';
  const days: DaySummaryPoint[] = Array.from({ length: 365 }, (_, i) => {
    const date = addDays(from, i);
    const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    return point(date, {
      traded: !sunday,
      hasCounterEntry: true,
      hasEntry: true,
      revenueCents: sunday ? 0 : 1_000_00 + (i % 7) * 10_00,
      counterCents: sunday ? 0 : 1_000_00 + (i % 7) * 10_00,
    });
  });
  const grouping = pdfGrouping(from, to, 'day');
  const months = Array.from({ length: 12 }, (_, m) => {
    const start = addDays(from, 0).slice(0, 5);
    void start;
    const date = new Date(Date.UTC(2025, 11 + m, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(2025, 12 + m, 0)).toISOString().slice(0, 10);
    return {
      ...periodFor(date, end),
      counterRevenueCents: 26_000_00,
      totalRevenueCents: 26_000_00,
    };
  });
  const products = Array.from({ length: 40 }, (_, i) => ({
    brandName: `Brand ${i}`,
    varietyName: `Product ${i}`,
    typeName: i % 2 === 0 ? 'Tea' : 'Coffee',
    unitKind: 'count' as const,
    quantity: 40 - i,
    amount: 40 - i,
    amountCents: (40 - i) * 10_00,
  }));
  return {
    report: { ...report, from, to, grouping, periods: months, products },
    breakdown: { ...breakdown, calendarDays: 365, days },
  };
}

describe('a long range', () => {
  it('groups a year by month, so it stays a few pages, not one row a day', async () => {
    expect(pdfGrouping('2025-12-01', '2026-11-30', 'day')).toBe('month');
    const pdf = await build(year(), { ...context, today: '2026-12-01' });
    // By day, a year ran to eleven pages.
    expect(pageCount(pdf)).toBeLessThanOrEqual(3);
    const text = pdfText(pdf);
    expect(text).toContain('Revenue by month');
    expect(text).toContain('December 2025');
    expect(text).not.toContain('Mon 1 Dec');
  });

  it('lists the top products and rolls the rest into one line', async () => {
    const text = joined(await build(year(), { ...context, today: '2026-12-01' }));
    expect(text).toContain('Product sales, top 15');
    expect(text).toContain('Product 14');
    expect(text).not.toContain('Product 15 ');
    expect(text).toContain('25 more products');
    expect(text).toContain('All 40 products');
  });

  it('puts every day, and every product, in the appendix when asked', async () => {
    const pdf = await build({ ...year(), includeDays: true }, { ...context, today: '2026-12-01' });
    const text = joined(pdf);
    expect(text).toContain('Appendix: every day');
    expect(text).toContain('Mon 1 Dec');
    expect(text).toContain('Mon 30 Nov');
    expect(text).toContain('Every product sold');
    expect(text).toContain('Product 39');
    // Two columns: a year of days is a few pages, not a dozen.
    expect(pageCount(pdf)).toBeLessThanOrEqual(8);
  });

  it('says the shop closes on Sundays rather than listing each one', async () => {
    const text = joined(await build(year(), { ...context, today: '2026-12-01' }));
    expect(text).toContain('52 days (52 Sundays)');
  });
});
