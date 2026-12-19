import { describe, expect, it } from 'vitest';
import { describeAmount, describeChange } from '@/lib/revenue/history';

describe('a row of the day’s history', () => {
  it('names an invoice and a stock change instead of "an entry"', () => {
    expect(describeChange('INSERT', 'invoices')).toBe('Recorded an invoice');
    expect(describeChange('INSERT', 'stock_movements')).toBe('Recorded a stock change');
    expect(describeChange('UPDATE', 'stock_movements')).toBe('Changed a stock change');
  });

  it('keeps the names it already had, and never shows a table’s own name', () => {
    expect(describeChange('INSERT', 'daily_revenue')).toBe('Recorded counter revenue');
    expect(describeChange('UPDATE', 'expenses')).toBe('Changed an expense');
    expect(describeChange('DELETE', 'some_new_table')).toBe('Removed an entry');
  });
});

describe('the figure a history row ends with', () => {
  const money = (cents: number) => `${cents} cents`;
  const invoice = { id: 7, number: 'T-1', business_date: '2170-01-02', voided_at: null };

  it('shows what an invoice comes to, though the invoice row itself holds no money', () => {
    expect(
      describeAmount(
        { tableName: 'invoices', rowBefore: null, rowAfter: invoice, invoiceTotalCents: 12500 },
        money,
      ),
    ).toBe('12500 cents');
  });

  it('says a voided invoice was voided, and shows no figure for a draft', () => {
    expect(
      describeAmount(
        {
          tableName: 'invoices',
          rowBefore: invoice,
          rowAfter: { ...invoice, voided_at: '2170-01-03T00:00:00Z' },
          invoiceTotalCents: 0,
        },
        money,
      ),
    ).toBe('voided');
    expect(
      describeAmount(
        { tableName: 'invoices', rowBefore: null, rowAfter: invoice, invoiceTotalCents: null },
        money,
      ),
    ).toBe('');
  });

  it('keeps the figures other rows already showed', () => {
    expect(
      describeAmount(
        { tableName: 'expenses', rowBefore: null, rowAfter: { amount_cents: 4200 } },
        money,
      ),
    ).toBe('4200 cents');
    expect(
      describeAmount(
        {
          tableName: 'expenses',
          rowBefore: { amount_cents: 1000 },
          rowAfter: { amount_cents: 2000 },
        },
        money,
      ),
    ).toBe('1000 cents → 2000 cents');
  });
});
