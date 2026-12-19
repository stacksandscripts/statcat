import { describe, expect, it } from 'vitest';
import {
  invoiceInput,
  invoiceNumberingInput,
  invoicePaymentInput,
  MAX_INVOICE_LINES,
} from '@/lib/revenue/schemas';

const KEY = '3f1c9a2e-5b7d-4c8a-9e12-6a4b8c0d1e2f'; // gitleaks:allow (an idempotency key, not a secret)

const sized = { productId: '7', sizeId: '3', quantity: '2', unitPriceCents: '15.00' };
const weighed = { productId: '8', sizeId: 'weight', weight: '1.37', pricePerUnitCents: '8.99' };

const cash = {
  businessDate: '2026-09-17',
  kind: 'cash',
  buyerId: '',
  dueDate: '',
  notes: '',
  lines: [sized, weighed],
  idempotencyKey: KEY,
};

function issues(input: unknown): Record<string, string> {
  const result = invoiceInput.safeParse(input);
  expect(result.success).toBe(false);
  return Object.fromEntries(
    result.error!.issues.map((issue) => [issue.path.join('.'), issue.message]),
  );
}

describe('invoiceInput', () => {
  it('takes a cash invoice of sized and weighed lines, with no buyer', () => {
    const parsed = invoiceInput.parse(cash);
    expect(parsed).toMatchObject({ kind: 'cash', buyerId: null, dueDate: null, notes: null });
    expect(parsed.lines).toEqual([
      {
        charge: null,
        productId: 7,
        sizeId: 3,
        quantity: 2,
        unitPriceCents: 1500,
        weight: null,
        pricePerUnitCents: null,
        discount: null,
        taxable: true,
      },
      {
        charge: null,
        productId: 8,
        sizeId: null,
        quantity: 1,
        unitPriceCents: null,
        weight: '1.37',
        pricePerUnitCents: 899,
        discount: null,
        taxable: true,
      },
    ]);
  });

  it('keeps a buyer named on a cash invoice', () => {
    expect(invoiceInput.parse({ ...cash, buyerId: '4' }).buyerId).toBe(4);
  });

  it('needs a buyer on a credit invoice, and lets it have a due date', () => {
    expect(issues({ ...cash, kind: 'credit' })).toHaveProperty('buyerId');
    const parsed = invoiceInput.parse({
      ...cash,
      kind: 'credit',
      buyerId: 4,
      dueDate: '2026-09-30',
    });
    expect(parsed).toMatchObject({ buyerId: 4, dueDate: '2026-09-30' });
  });

  it('gives a due date to credit only, and never before the goods went out', () => {
    expect(issues({ ...cash, dueDate: '2026-09-30' })).toHaveProperty('dueDate');
    expect(issues({ ...cash, kind: 'credit', buyerId: 4, dueDate: '2026-09-16' })).toHaveProperty(
      'dueDate',
    );
  });

  it('names the line and field a problem is in', () => {
    const found = issues({ ...cash, lines: [sized, { ...weighed, weight: '0' }] });
    expect(Object.keys(found)).toEqual(['lines.1.weight']);
  });

  it('refuses a free line on credit, which would owe nothing', () => {
    const found = issues({
      ...cash,
      kind: 'credit',
      buyerId: 4,
      lines: [{ ...sized, unitPriceCents: '0' }],
    });
    expect(Object.keys(found)).toEqual(['lines.0.unitPriceCents']);
  });

  it('needs at least one line, and takes no more than the limit', () => {
    expect(issues({ ...cash, lines: [] })).toHaveProperty('lines');
    expect(
      issues({ ...cash, lines: Array.from({ length: MAX_INVOICE_LINES + 1 }, () => sized) }),
    ).toHaveProperty('lines');
    expect(
      invoiceInput.parse({ ...cash, lines: Array.from({ length: MAX_INVOICE_LINES }, () => sized) })
        .lines,
    ).toHaveLength(MAX_INVOICE_LINES);
  });
});

describe('invoicePaymentInput', () => {
  it('takes money above zero against an invoice', () => {
    const payment = {
      invoiceId: '9',
      businessDate: '2026-09-18',
      amountCents: '12.50',
      idempotencyKey: KEY,
    };
    expect(invoicePaymentInput.parse(payment)).toMatchObject({ invoiceId: 9, amountCents: 1250 });
    expect(invoicePaymentInput.safeParse({ ...payment, amountCents: '0' }).success).toBe(false);
  });
});

describe('invoiceNumberingInput', () => {
  it('trims the prefix and keeps the first number in range', () => {
    expect(invoiceNumberingInput.parse({ invoicePrefix: ' INV- ', invoiceStart: '1001' })).toEqual({
      invoicePrefix: 'INV-',
      invoiceStart: 1001,
    });
    expect(
      invoiceNumberingInput.parse({ invoicePrefix: '', invoiceStart: '1' }).invoicePrefix,
    ).toBe('');
    for (const bad of [
      { invoicePrefix: 'ABCDEFGHIJKLM', invoiceStart: '1' },
      { invoicePrefix: 'A', invoiceStart: '0' },
      { invoicePrefix: 'A', invoiceStart: '1.5' },
      { invoicePrefix: 'A', invoiceStart: '1000000000' },
    ]) {
      expect(invoiceNumberingInput.safeParse(bad).success).toBe(false);
    }
  });
});
