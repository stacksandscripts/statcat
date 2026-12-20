import { describe, expect, it } from 'vitest';
import { ageBand, AGE_BAND_LABELS } from '@/lib/revenue/aging';
import { AGE_BUCKETS as BILL_BUCKETS, ageBucket as billBucket } from '@/lib/revenue/bills';
import { AGE_BUCKETS as INVOICE_BUCKETS, ageBucket as invoiceBucket } from '@/lib/revenue/invoices';
import { AGE_BUCKET_TEXT } from '@/lib/revenue/invoice-text';
import { addDays } from '@/lib/reporting/range';
import { changeText, fractionText } from '@/lib/reporting/pdf-summary';

/**
 * What buyers owe and what suppliers are owed are aged in the same bands,
 * from one copy of the limits and the wording (lib/revenue/aging.ts). Bills
 * and invoices each had their own, which agreed only by care.
 */
describe('ageing', () => {
  it('bands by 30, 60 and 90 days past due', () => {
    expect([-5, 0, 1, 30, 31, 60, 61, 90, 91, 400].map(ageBand)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4,
    ]);
  });

  it('puts a bill and an invoice the same number of days late in the same band', () => {
    const due = '2090-03-01';
    for (const late of [-1, 0, 1, 30, 31, 60, 61, 90, 91]) {
      const band = ageBand(late);
      expect(billBucket(due, addDays(due, late)), `bill ${late}`).toBe(BILL_BUCKETS[band].key);
      expect(invoiceBucket(late), `invoice ${late}`).toBe(INVOICE_BUCKETS[band]);
    }
  });

  it('words the bands the same on bills, invoices and statements', () => {
    expect(BILL_BUCKETS.map((bucket) => bucket.label)).toEqual([...AGE_BAND_LABELS]);
    expect(INVOICE_BUCKETS.map((bucket) => AGE_BUCKET_TEXT[bucket])).toEqual([...AGE_BAND_LABELS]);
  });
});

describe('a change against an earlier period', () => {
  it('reads the same in the report and the profit and loss PDFs', () => {
    expect(changeText(0.084)).toBe('+8.4%');
    expect(changeText(-0.1234)).toBe('−12%');
    expect(changeText(null)).toBe('—');
    expect(fractionText(-0.05)).toBe('5.0%');
  });
});
