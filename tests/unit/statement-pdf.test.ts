import { describe, expect, it } from 'vitest';
import { buildStatementPdf, statementEntryText } from '@/lib/revenue/statement-pdf';
import type { Statement } from '@/lib/revenue/statements';
import { pdfText } from './pdf-text';

/**
 * The customer statement is what a buyer is sent, so its figures are checked
 * as drawn. Every name and figure is invented.
 */

const statement: Statement = {
  buyerId: 3,
  buyerName: 'Invented Diner',
  from: '2026-09-01',
  to: '2026-09-30',
  openingCents: 120_00,
  entries: [
    {
      date: '2026-09-04',
      kind: 'payment',
      reference: 'INV-1040',
      dueDate: null,
      chargeCents: 0,
      creditCents: 100_00,
      balanceCents: 20_00,
    },
    {
      date: '2026-09-17',
      kind: 'invoice',
      reference: 'INV-1042',
      dueDate: '2026-10-01',
      chargeCents: 102_32,
      creditCents: 0,
      balanceCents: 122_32,
    },
    {
      date: '2026-09-20',
      kind: 'write_off',
      reference: '2 × Case Invented Farm · Thighs (Poultry)',
      dueDate: null,
      chargeCents: 0,
      creditCents: 7_00,
      balanceCents: 115_32,
    },
  ],
  closingCents: 115_32,
  ageing: { current: 102_32, '1-30': 13_00, '31-60': 0, '61-90': 0, '90+': 0 },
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
  generatedAt: new Date('2026-09-30T12:00:00Z'),
  generatedBy: 'Reviewer',
  shopName: 'South',
  seller: {
    name: 'Invented Goods Co',
    address: '1 Sample Road',
    paymentInstructions: 'Bank transfer to account 00-000 (invented)',
  },
  billTo: { name: 'Invented Diner', contactName: 'Pat Example', address: '9 Invented Avenue' },
} as const;

describe('buildStatementPdf', () => {
  it('draws the period, the opening balance, every entry with its running balance, the age and how to pay', async () => {
    const text = pdfText(await buildStatementPdf(statement, context)).join(' | ');
    for (const expected of [
      'STATEMENT',
      'Invented Diner',
      'Attn: Pat Example',
      'Opening balance',
      '$120.00',
      'Payment, INV-1040',
      '$100.00',
      'Invoice INV-1042',
      '$102.32',
      '$122.32',
      'Written off, 2 × Case Invented Farm',
      'Thu 1 Oct 2026',
      'Balance due',
      '$115.32',
      '1–30 DAYS LATE',
      '$13.00',
      'How to pay',
      'Bank transfer to account 00-000 (invented)',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('says when nothing happened, and leaves off the age and how to pay when nothing is owed', async () => {
    const text = pdfText(
      await buildStatementPdf(
        { ...statement, openingCents: 0, entries: [], closingCents: 0 },
        context,
      ),
    ).join(' | ');
    expect(text).toContain('Nothing was charged or paid in this period.');
    expect(text).not.toContain('How to pay');
    expect(text).not.toContain('DAYS LATE');
  });

  it('puts each kind of entry into words', () => {
    const base = statement.entries[0]!;
    expect(
      statementEntryText({ ...base, kind: 'sale', reference: '1 × QP Brand · Name (Coffee)' }),
    ).toBe('Credit sale: 1 × QP Brand · Name (Coffee)');
  });
});
