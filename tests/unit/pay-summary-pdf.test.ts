import { describe, expect, it } from 'vitest';
import { buildPaySummaryPdf, type PaySummary } from '@/lib/revenue/pay-summary-pdf';
import { pdfText } from './pdf-text';

/**
 * The pay summary is handed to the person paid, so its figures are checked
 * as drawn. Every name and figure is invented.
 */

const summary: PaySummary = {
  name: 'Invented Staffer',
  from: '2031-03-01',
  to: '2031-03-31',
  terms: { payCents: 450_00, payCycle: 'weekly', startedOn: '2030-06-03', endedOn: null },
  payments: [
    {
      expenseId: 2,
      businessDate: '2031-03-20',
      shopId: 2,
      shopName: 'South',
      categoryName: 'Salary',
      amountCents: 75_50,
      notes: null,
      payKind: 'bonus',
      payPeriodStart: null,
      payPeriodEnd: null,
      advanceSettledCents: null,
      payUnits: null,
      payUnit: null,
      payRateCents: null,
    },
    {
      expenseId: 1,
      businessDate: '2031-03-09',
      shopId: 1,
      shopName: 'North',
      categoryName: 'Salary',
      amountCents: 450_00,
      notes: null,
      payKind: 'regular',
      payPeriodStart: '2031-03-03',
      payPeriodEnd: '2031-03-09',
      advanceSettledCents: null,
      payUnits: null,
      payUnit: null,
      payRateCents: null,
    },
  ],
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
  generatedAt: new Date('2031-03-31T12:00:00Z'),
  generatedBy: 'Reviewer',
} as const;

describe('buildPaySummaryPdf', () => {
  it('draws who was paid, each payment with its kind, days and shop, and the total', async () => {
    const text = pdfText(await buildPaySummaryPdf(summary, context)).join(' | ');
    expect(text).toContain('PAY SUMMARY');
    expect(text).toContain('Invented Goods Co');
    expect(text).toContain('Invented Staffer');
    expect(text).toContain('Usual pay $450.00, weekly');
    expect(text).toContain('Regular pay');
    expect(text).toContain('Bonus');
    expect(text).toContain('North');
    expect(text).toContain('South');
    expect(text).toContain('$75.50');
    // The total of both, in the heading and under the table.
    expect(text.split('$525.50').length - 1).toBe(2);
    expect(text).toContain('No tax or deductions');
    // Oldest first.
    expect(text.indexOf('Regular pay')).toBeLessThan(text.indexOf('Bonus'));
  });

  it('says so when nothing was paid in the period', async () => {
    const text = pdfText(await buildPaySummaryPdf({ ...summary, payments: [] }, context)).join(
      ' | ',
    );
    expect(text).toContain('No pay was recorded in this period.');
    expect(text).toContain('$0.00');
  });

  it('shows an advance, what later pay took off, and what is still owed', async () => {
    const text = pdfText(
      await buildPaySummaryPdf(
        {
          ...summary,
          advanceOwedCents: 40_00,
          payments: [
            { ...summary.payments[1]!, amountCents: 390_00, advanceSettledCents: 60_00 },
            {
              ...summary.payments[0]!,
              businessDate: '2031-03-05',
              amountCents: 100_00,
              payKind: 'advance',
            },
          ],
        },
        context,
      ),
    ).join(' | ');
    expect(text).toContain('Advance');
    expect(text).toContain('$60.00 advance taken off');
    expect(text).toContain('Advances still to be taken off later pay, as of today: $40.00');
    // What was paid out: the advance and the reduced pay.
    expect(text).toContain('$490.00');
  });

  it('shows a rate, and the days it was paid for at the rate then', async () => {
    const text = pdfText(
      await buildPaySummaryPdf(
        {
          ...summary,
          terms: { ...summary.terms, payCents: 80_00, payBasis: 'day', payCycle: 'daily' },
          payments: [
            {
              ...summary.payments[1]!,
              amountCents: 240_00,
              payUnits: 3,
              payUnit: 'day',
              payRateCents: 80_00,
            },
          ],
        },
        context,
      ),
    ).join(' | ');
    expect(text).toContain('Usual pay $80.00 per day, daily');
    expect(text).toContain('3 days at $80.00');
    expect(text).toContain('$240.00');
  });
});
