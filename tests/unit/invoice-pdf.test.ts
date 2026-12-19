import { describe, expect, it } from 'vitest';
import { buildInvoicePdf } from '@/lib/revenue/invoice-pdf';
import type { InvoiceDetail, InvoiceLine } from '@/lib/revenue/invoices';
import { pdfText } from './pdf-text';

/**
 * The invoice PDF is what a buyer is handed, so its figures are checked as
 * drawn: every line, its price, and the total, with what is owed on credit.
 * Every name and figure is invented.
 */

const goods = {
  brandName: 'Invented Farm',
  typeName: 'Poultry',
  unitKind: 'weight',
  measureUnit: 'kg',
  costUnit: 'kg',
  paidCents: 0,
  writtenOff: false,
  taxCents: 0,
  taxPercent: 0,
} as const;

const lines: InvoiceLine[] = [
  {
    ...goods,
    id: 1,
    varietyName: 'Whole bird',
    sizeLabel: 'By weight',
    sizeAmount: 1370,
    quantity: 1,
    unitPriceCents: 1232,
    priceUnit: 'kg',
    pricePerUnitCents: 899,
    lineTotalCents: 1232,
  },
  {
    ...goods,
    id: 2,
    varietyName: 'Thighs',
    sizeLabel: 'Case (10 kg)',
    sizeAmount: 10_000,
    quantity: 2,
    unitPriceCents: 45_00,
    priceUnit: null,
    pricePerUnitCents: null,
    lineTotalCents: 90_00,
  },
];

const invoice: InvoiceDetail = {
  id: 7,
  number: 'INV-1042',
  kind: 'credit',
  businessDate: '2026-09-17',
  draft: false,
  buyerId: 3,
  buyerName: 'Invented Diner',
  dueDate: '2026-10-01',
  paymentTermsDays: null,
  customerReference: null,
  sentOn: null,
  status: 'part_paid',
  daysOverdue: null,
  issuedAt: '2026-09-17 12:00:00+00',
  draftLines: [],
  seller: null,
  billTo: null,
  lineCount: 2,
  totalCents: 102_32,
  subtotalCents: 102_32,
  taxedCents: 0,
  taxCents: 0,
  taxRateId: null,
  taxName: null,
  taxPercent: null,
  paidCents: 50_00,
  outstandingCents: 52_32,
  writtenOffCents: 0,
  returnedCents: 0,
  voided: false,
  version: 1,
  notes: 'Back door delivery',
  voidReason: null,
  lines,
  payments: [],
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
  generatedAt: new Date('2026-09-17T12:00:00Z'),
  generatedBy: 'Reviewer',
  shopName: 'South',
} as const;

describe('buildInvoicePdf', () => {
  it('draws the number, buyer, every line and what is still owed', async () => {
    const pdf = await buildInvoicePdf(invoice, context);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const text = pdfText(pdf).join(' | ');
    for (const expected of [
      'Invented Goods Co',
      'INVOICE',
      'Invoice no. | INV-1042',
      'Invented Diner',
      'On credit',
      '1.37 kg of Invented Farm · Whole bird (Poultry)',
      '$8.99 per kg',
      '$12.32',
      'Case (10 kg) Invented Farm · Thighs (Poultry)',
      '$45.00',
      '$90.00',
      '$102.32',
      'Balance due',
      '$52.32',
      'Back door delivery',
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('VOID');
    expect(pdf.toString('latin1')).toContain('(Invented Goods Co invoice INV-1042)');
  });

  it('says a voided invoice is void, and leaves off a balance', async () => {
    const text = pdfText(
      await buildInvoicePdf(
        { ...invoice, kind: 'cash', voided: true, voidReason: 'Typed twice', dueDate: null },
        context,
      ),
    ).join(' | ');
    expect(text).toContain('VOID: Typed twice');
    expect(text).toContain('Cash sale');
    expect(text).not.toContain('Balance due');
  });

  it("prints the seller's and the buyer's details as issued, the terms and their reference", async () => {
    const text = pdfText(
      await buildInvoicePdf(
        {
          ...invoice,
          paymentTermsDays: 14,
          customerReference: 'PO-INVENTED-9',
          seller: {
            name: 'Invented Goods Co',
            legalName: 'Invented Goods Company Ltd',
            address: '1 Sample Road',
            phone: '555-0100',
            email: 'accounts@invented.example',
            taxNumber: 'TX-INVENTED',
            paymentInstructions: 'Bank transfer to 00-000 (invented)',
            footer: 'Thank you for your business',
          },
          billTo: {
            name: 'Invented Diner',
            contactName: 'Pat Example',
            address: '9 Invented Avenue',
            taxNumber: 'BUYER-TAX',
          },
        },
        context,
      ),
    ).join(' | ');
    for (const expected of [
      'Invented Goods Company Ltd',
      '1 Sample Road',
      '555-0100',
      'accounts@invented.example',
      'Tax no. TX-INVENTED',
      'BILL TO',
      'Attn: Pat Example',
      '9 Invented Avenue',
      'Tax no. BUYER-TAX',
      'Net 14',
      'Your reference | PO-INVENTED-9',
      'How to pay',
      'Bank transfer to 00-000 (invented)',
      'Thank you for your business',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('shows the subtotal, the sales tax by name and rate, the total, and an exempt buyer', async () => {
    const taxed = {
      ...invoice,
      taxRateId: 1,
      taxName: 'Invented state tax',
      taxPercent: 8.875,
      lines: [
        { ...lines[0]!, taxPercent: 8.875, taxCents: 109 },
        { ...lines[1]!, taxPercent: 0, taxCents: 0 },
      ],
      subtotalCents: 102_32,
      taxedCents: 12_32,
      taxCents: 1_09,
      totalCents: 103_41,
      outstandingCents: 53_41,
    };
    const text = pdfText(await buildInvoicePdf(taxed, context)).join(' | ');
    for (const expected of [
      'Subtotal',
      '$102.32',
      'Invented state tax (8.875%)',
      '$1.09',
      'Total',
      '$103.41',
      'Thighs (Poultry) (no tax)',
      '$53.41',
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('Whole bird (Poultry) (no tax)');

    const exempt = pdfText(
      await buildInvoicePdf(
        { ...invoice, billTo: { name: 'Invented Diner', taxExemptNumber: 'EX-INVENTED-1' } },
        context,
      ),
    ).join(' | ');
    expect(exempt).toContain('Exempt from sales tax, no. EX-INVENTED-1');
    expect(exempt).not.toContain('Subtotal');
  });

  it('marks a draft as one, with no number and no total yet', async () => {
    const text = pdfText(
      await buildInvoicePdf(
        {
          ...invoice,
          number: null,
          draft: true,
          status: 'draft',
          lines: [],
          lineCount: 2,
          totalCents: 0,
        },
        { ...context, currentSeller: { name: 'Invented Goods Co', address: 'Now Street' } },
      ),
    ).join(' | ');
    expect(text).toContain('DRAFT INVOICE');
    expect(text).toContain('DRAFT: not issued, not for payment');
    expect(text).toContain('Now Street');
    expect(text).toContain('2 lines, priced when the invoice is issued.');
    expect(text).not.toContain('Invoice no.');
    expect(text).not.toContain('Balance due');
  });
});
