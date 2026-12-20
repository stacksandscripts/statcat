import { describe, expect, it } from 'vitest';
import { buildProfitPdf } from '@/lib/reporting/profit-pdf';
import type { ProfitAndLoss } from '@/lib/reporting/profit';
import { pdfText } from './pdf-text';

const pl: ProfitAndLoss = {
  from: '2026-11-01',
  to: '2026-11-30',
  counterCents: 9_000_00,
  productSalesCents: 2_000_00,
  creditCents: 500_00,
  otherIncomeCents: 0,
  revenueCents: 11_500_00,
  openingStock: { cents: 3_000_00, uncosted: 2, belowZero: 0 },
  purchases: [{ categoryName: 'Stock purchases', amountCents: 4_000_00, entries: 6 }],
  purchasesCents: 4_000_00,
  movedInCents: 0,
  movedOutCents: 0,
  closingStock: { cents: 2_500_00, uncosted: 0, belowZero: 1 },
  costOfGoodsCents: 4_500_00,
  grossProfitCents: 7_000_00,
  grossMargin: 7_000 / 11_500,
  expenses: [
    { categoryName: 'Rent', amountCents: 1_500_00, entries: 1 },
    { categoryName: 'Power', amountCents: 300_00, entries: 2 },
  ],
  expensesCents: 1_800_00,
  netProfitCents: 5_200_00,
  notCosts: [],
  notCostsCents: 0,
  paidIn: [],
  paidInCents: 0,
  hasStockCategory: true,
};

const context = {
  business: {
    name: 'Invented Goods Co',
    shortName: null,
    currency: 'USD',
    locale: 'en-US',
    gramsPerOunce: 28,
    timezone: 'UTC',
  },
  generatedAt: new Date('2026-12-01T12:00:00Z'),
  generatedBy: 'Reviewer',
  shopName: 'South',
} as const;

describe('buildProfitPdf', () => {
  it('lays out revenue, cost of goods, gross profit, running costs and net profit', async () => {
    const text = pdfText(await buildProfitPdf(pl, null, context)).join(' | ');
    for (const expected of [
      'PROFIT AND LOSS · SOUTH',
      '1 Nov – 30 Nov 2026',
      'Counter sales | $9,000.00',
      'Total revenue | $11,500.00',
      'Stock at cost, end of Sat 31 Oct 2026 | $3,000.00',
      'Stock purchases | 6 expenses | $4,000.00',
      'Less stock at cost, end of Mon 30 Nov 2026 | -$2,500.00',
      'Total cost of goods sold | $4,500.00',
      'Gross profit | 60.9% of revenue | $7,000.00',
      'Rent | 1 expense | $1,500.00',
      'Total running costs | $1,800.00',
      'Net profit | $5,200.00',
      'nothing recorded before it to compare with',
      'Page 1 of 1',
    ]) {
      expect(text).toContain(expected);
    }
    // Products not valued are said once, under the statement.
    expect(text).toContain('Stock at the start: 2 products have no cost, so are not valued.');
    expect(text).toContain('Stock at the end: 1 product was below zero and counted as none.');
  });

  it('sets each line beside the period before, with the change', async () => {
    const previous: ProfitAndLoss = {
      ...pl,
      from: '2026-10-02',
      to: '2026-10-31',
      revenueCents: 10_000_00,
      netProfitCents: 4_000_00,
      expenses: [{ categoryName: 'Rent', amountCents: 1_500_00, entries: 1 }],
    };
    const text = pdfText(await buildProfitPdf(pl, previous, context)).join(' | ');
    expect(text).toContain('beside the 30 days before (2 Oct – 31 Oct 2026)');
    expect(text).toContain('THIS PERIOD | PERIOD BEFORE | CHANGE');
    expect(text).toContain('Total revenue | $11,500.00 | $10,000.00 | +15%');
    expect(text).toContain('Net profit | $5,200.00 | $4,000.00 | +30%');
    // A category new this period stood at nothing before.
    expect(text).toContain('Power | 2 expenses | $300.00 | $0.00 | —');
  });

  it('shows stock moved between shops on lines of its own, only when there was some', async () => {
    const plain = pdfText(await buildProfitPdf(pl, null, context)).join(' | ');
    expect(plain).not.toContain('moved');
    const moved = pdfText(
      await buildProfitPdf(
        { ...pl, movedInCents: 250_00, movedOutCents: 100_00, costOfGoodsCents: 4_650_00 },
        null,
        context,
      ),
    ).join(' | ');
    expect(moved).toContain('Stock moved in from other shops, at cost | $250.00');
    expect(moved).toContain('Less stock moved out to other shops, at cost | -$100.00');
  });

  it('lists money out that is not a business cost under net profit, only when there was some', async () => {
    const plain = pdfText(await buildProfitPdf(pl, null, context)).join(' | ');
    expect(plain).not.toContain('not a business cost');
    const drew = pdfText(
      await buildProfitPdf(
        {
          ...pl,
          notCosts: [{ categoryName: 'Owner drawings', amountCents: 900_00, entries: 3 }],
          notCostsCents: 900_00,
        },
        null,
        context,
      ),
    ).join(' | ');
    expect(drew).toContain('Net profit | $5,200.00');
    expect(drew).toContain('Owner drawings | 3 expenses | $900.00');
    expect(drew).toContain('Total paid out, not a business cost | $900.00');
    expect(drew.indexOf('Owner drawings')).toBeGreaterThan(drew.indexOf('Net profit'));
  });

  it('lists money in that is not revenue under the result, and says where refunds went', async () => {
    const plain = pdfText(await buildProfitPdf(pl, null, context)).join(' | ');
    expect(plain).not.toContain('not revenue');
    expect(plain).not.toContain('refund');
    const text = pdfText(
      await buildProfitPdf(
        {
          ...pl,
          expenses: [
            { categoryName: 'Rent', amountCents: 1_455_00, entries: 1, refundCents: 45_00 },
          ],
          paidIn: [{ kind: 'capital', amountCents: 2_000_00, entries: 2 }],
          paidInCents: 2_000_00,
        },
        null,
        context,
      ),
    )
      .join(' | ')
      .replace(/\s+/g, ' ');
    expect(text).toContain('Put in by the owner | 2 entries | $2,000.00');
    expect(text).toContain('Total paid in, not revenue | $2,000.00');
    expect(text.indexOf('Put in by the owner')).toBeGreaterThan(text.indexOf('Net profit'));
    expect(text).toContain('refund is taken off the category');
  });

  it('says when no category counts as stock bought', async () => {
    const text = pdfText(await buildProfitPdf({ ...pl, hasStockCategory: false }, null, context))
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(text).toContain('No expense category counts as stock bought yet');
  });

  it('names credit sales, counts bills beside expenses, and says when each counts', async () => {
    const text = pdfText(
      await buildProfitPdf(
        {
          ...pl,
          expenses: [
            { categoryName: 'Rent', amountCents: 1_500_00, entries: 3, bills: 2 },
            { categoryName: 'Power', amountCents: 300_00, entries: 1, bills: 1 },
            { categoryName: 'Credit sales written off', amountCents: 40_00, entries: 1 },
          ],
        },
        null,
        context,
      ),
    )
      .join(' | ')
      .replace(/\s+/g, ' ');
    expect(text).toContain('Credit sales |');
    expect(text).not.toContain('Credit payments received');
    expect(text).toContain('Rent | 1 expense and 2 bills | $1,500.00');
    expect(text).toContain('Power | 1 bill | $300.00');
    expect(text).toContain('Credit sales written off | 1 sale | $40.00');
    expect(text).toContain('A credit sale counts on the day it was sold');
  });
});
