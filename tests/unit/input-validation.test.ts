import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { unplacedMessages } from '@/components/form-message';
import { checkImport } from '@/lib/import/check';
import {
  bulkSaleInput,
  counterRevenueInput,
  invoiceInput,
  packReceiptInput,
  saleReturnInput,
  stocktakeInput,
  voidInput,
  billScheduleInput,
  buyerDetailsInput,
  invoiceNumberingInput,
  expenseInput,
} from '@/lib/revenue/schemas';
import { LIST_NAME_MAX, NOTES_MAX } from '@/lib/text-limits';
import { openingTag } from './jsx-scan';

/**
 * The input validation audit (2026-12-18): each gap it found, held shut. Every
 * figure and name here is invented.
 */

const key = () => randomUUID();
const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? [] : result.error!.issues.map((issue) => issue.message);

describe('a refusal the form has no place for', () => {
  it('is shown by the form message', () => {
    expect(unplacedMessages({ amountCents: 'Use a point before the cents.' }, [])).toEqual([
      'Use a point before the cents.',
    ]);
  });

  it('is not shown twice when the form places it beside its field', () => {
    expect(
      unplacedMessages(
        { amountCents: 'Enter an amount.', notes: 'Notes must be 2,000 characters or fewer.' },
        ['Enter an amount.'],
      ),
    ).toEqual(['Notes must be 2,000 characters or fewer.']);
  });

  it('is not repeated when it is also the form-wide error', () => {
    expect(
      unplacedMessages({ name: 'Give the shop a name.' }, [], 'Give the shop a name.'),
    ).toEqual([]);
  });
});

/** Every FormMessage under a form whose state carries field messages is given them. */
describe('the form message under every form', () => {
  const files = execFileSync('git', ['ls-files', 'app', 'components'], { encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.endsWith('.tsx'));

  it('is handed the field messages, so none is dropped', () => {
    const missing: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/<FormMessage\b/g)) {
        const tag = openingTag(source, match.index);
        // {...message} from useEntryForm carries fieldErrors; an ok-only
        // message under a saved entry has nothing to refuse.
        if (/\{\.\.\.message\}/.test(tag) || !/\berror=/.test(tag)) continue;
        if (!/\bfieldErrors=/.test(tag)) {
          missing.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('sits beside notes and reason fields that say their limits', () => {
    const unhinted: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/<(input|textarea)\b/g)) {
        const tag = openingTag(source, match.index);
        if (/type="hidden"/.test(tag)) continue;
        const name = /\bname="(notes|note|reason)"/.exec(tag)?.[1];
        if (name && !/\bmaxLength=/.test(tag)) {
          unhinted.push(`${file}:${source.slice(0, match.index).split('\n').length} ${name}`);
        }
      }
    }
    expect(unhinted).toEqual([]);
  });
});

describe('an invoice charge line', () => {
  const invoice = (quantity: string, price: string) =>
    invoiceInput.safeParse({
      businessDate: '2026-12-01',
      kind: 'cash',
      dueDate: '',
      lines: [{ charge: 'Delivery', quantity, unitPriceCents: price }],
      idempotencyKey: key(),
    });

  it('is refused when quantity times price passes the one-line limit', () => {
    expect(messages(invoice('100000', '1000000000.00'))).toContain(
      'That quantity at that price comes to more than can be recorded on one line.',
    );
  });

  it('is taken up to the limit', () => {
    expect(invoice('10', '100000000.00').success).toBe(true);
  });
});

describe('a whole number typed into a form', () => {
  const sale = (quantity: string) =>
    bulkSaleInput.safeParse({
      businessDate: '2026-12-01',
      productId: '1',
      sizeId: '2',
      quantity,
      unitPriceCents: '1.00',
      idempotencyKey: key(),
    });

  it('is refused as hex or with an exponent, not read as 16 or 1,000', () => {
    expect(sale('0x10').success).toBe(false);
    expect(sale('1e3').success).toBe(false);
    expect(sale('2.5').success).toBe(false);
    expect(sale(' 12 ').success).toBe(true);
  });

  it('is held to the same rule on deliveries, terms, schedules and numbering', () => {
    const delivery = packReceiptInput.safeParse({
      businessDate: '2026-12-01',
      productId: '1',
      sizeId: '2',
      expectedQuantity: '0x10',
      actualQuantity: '1e1',
      notes: '',
      idempotencyKey: key(),
    });
    expect(delivery.success).toBe(false);
    expect(
      buyerDetailsInput.safeParse({ id: '1', version: '1', paymentTermsDays: '0x1e' }).success,
    ).toBe(false);
    expect(
      billScheduleInput.safeParse({
        categoryId: '1',
        payeeId: '1',
        cycle: 'monthly',
        firstDate: '2026-12-01',
        endsOn: '',
        dueDays: '1e1',
        amountVaries: 'on',
        amountCents: '',
        paidAutomatically: '',
        notes: '',
        idempotencyKey: key(),
      }).success,
    ).toBe(false);
    expect(
      invoiceNumberingInput.safeParse({ invoicePrefix: 'INV-', invoiceStart: '1e3' }).success,
    ).toBe(false);
  });

  it('is refused above what a return can hold, in words', () => {
    expect(
      messages(
        saleReturnInput.safeParse({
          saleKind: 'bulk',
          saleId: '1',
          businessDate: '2026-12-01',
          quantity: '3000000000',
          refundMethod: 'cash',
          restock: false,
          reason: 'Invented reason',
          idempotencyKey: key(),
        }),
      ),
    ).toEqual(['That is more than was sold.']);
  });
});

describe('typed text', () => {
  it('is refused with a control character in it', () => {
    const result = counterRevenueInput.safeParse({
      businessDate: '2026-12-01',
      amountCents: '5.00',
      notes: 'Invented\u0000note',
      idempotencyKey: key(),
    });
    expect(messages(result)[0]).toMatch(/invisible control character/);
  });

  it('keeps line breaks and tabs in notes', () => {
    const result = counterRevenueInput.safeParse({
      businessDate: '2026-12-01',
      amountCents: '5.00',
      notes: 'First line\nSecond\tline',
      idempotencyKey: key(),
    });
    expect(result.success).toBe(true);
  });

  it('says its limit in words, not zod’s', () => {
    expect(messages(voidInput.safeParse({ id: 1, version: 1, reason: 'x'.repeat(501) }))).toEqual([
      'Keep the reason to 500 characters or fewer.',
    ]);
    expect(
      new Set(
        messages(
          expenseInput.safeParse({
            businessDate: '2026-12-01',
            amountCents: '5',
            categoryId: '1e20',
            staffId: '',
            payeeId: '',
            notes: '',
            idempotencyKey: key(),
          }),
        ),
      ),
    ).toEqual(new Set(['Choose a category.']));
  });

  it('in a CSV file is refused with a control character in its notes', () => {
    const checked = checkImport('revenue', `Date,Amount,Notes\n2026-12-01,5.00,Bad\u0000note\n`, {
      lines: [],
      categories: [],
      payees: [],
      staff: [],
      recordedDays: new Set(),
    });
    expect(checked.problems.map((problem) => problem.message).join(' ')).toMatch(
      /control character/,
    );
  });

  it('shares one limit per kind of field', () => {
    expect(NOTES_MAX).toBe(2000);
    expect(LIST_NAME_MAX).toBe(200);
  });
});

describe('a stocktake', () => {
  it('is refused with the same product counted twice', () => {
    const result = stocktakeInput.safeParse({
      businessDate: '2026-12-01',
      notes: '',
      lines: [
        { productId: 1, counted: '1' },
        { productId: 1, counted: '2' },
      ],
      idempotencyKey: key(),
    });
    expect(messages(result)).toEqual([
      'A product is counted twice. Reload the count page and enter each product once.',
    ]);
  });

  it('takes two variants of one product', () => {
    const result = stocktakeInput.safeParse({
      businessDate: '2026-12-01',
      notes: '',
      lines: [
        { productId: 1, variantId: 1, counted: '1' },
        { productId: 1, variantId: 2, counted: '2' },
      ],
      idempotencyKey: key(),
    });
    expect(result.success).toBe(true);
  });
});
