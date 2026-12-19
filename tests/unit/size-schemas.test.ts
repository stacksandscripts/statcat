import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  correctBulkSaleInput,
  correctPackReceiptInput,
  deferredSaleInput,
  packReceiptInput,
  bulkSaleInput,
} from '@/lib/revenue/schemas';

/**
 * What a sale or pack is of, enforced on the server.
 *
 * Finding 2. The restriction to the three wholesale sizes lived in the
 * `<select>` and nowhere else, so a crafted POST could store any fifty-character
 * string as a weight. A bulk or credit sale names a size
 * by its id, one of its product's type's, which the database holds it to
 * (SC020); there is no label to craft. Packs still take a wholesale weight.
 *
 * Pack corrections deliberately are not strict: historical rows carry retail
 * labels, and the correction form re-offers whatever the row was stored with,
 * so requiring a wholesale size would make those rows uncorrectable.
 */

const entry = {
  businessDate: '2026-03-01',
  productId: '7',
  quantity: '2',
  unitPriceCents: '35.00',
  idempotencyKey: randomUUID(),
};

describe('a size on a new sale', () => {
  it('is a size id', () => {
    expect(bulkSaleInput.safeParse({ ...entry, sizeId: '3' }).success).toBe(true);
  });

  it.each(['qp', '1/8 oz', 'whatever I type', '0', '-1', '1.5'])(
    'refuses %s, which names no size',
    (sizeId) => {
      expect(bulkSaleInput.safeParse({ ...entry, sizeId }).success).toBe(false);
    },
  );

  it('applies to credit sales and corrections too', () => {
    const sale = {
      businessDate: '2026-03-01',
      buyerId: '1',
      productId: '7',
      quantity: '1',
      unitPriceCents: '900.00',
      dueDate: '',
      idempotencyKey: randomUUID(),
    };
    expect(deferredSaleInput.safeParse({ ...sale, sizeId: '4' }).success).toBe(true);
    expect(deferredSaleInput.safeParse({ ...sale, sizeId: 'hp' }).success).toBe(false);

    const correction = {
      id: '1',
      version: '1',
      productId: '7',
      quantity: '2',
      unitPriceCents: '35',
    };
    expect(correctBulkSaleInput.safeParse({ ...correction, sizeId: '4' }).success).toBe(true);
    expect(correctBulkSaleInput.safeParse({ ...correction, sizeId: '1/8' }).success).toBe(false);
  });
});

describe('a pack', () => {
  const pack = {
    businessDate: '2026-03-01',
    productId: '7',
    expectedQuantity: '10',
    actualQuantity: '8',
    idempotencyKey: randomUUID(),
  };

  it("is one of the product's sizes, by id, on a new receipt", () => {
    expect(packReceiptInput.safeParse({ ...pack, sizeId: '4' }).success).toBe(true);
    // The fixed wholesale weights are gone: a label is not a size.
    expect(packReceiptInput.safeParse({ ...pack, sizeId: 'lb' }).success).toBe(false);
    expect(packReceiptInput.safeParse({ ...pack, weightLabel: 'lb' }).success).toBe(false);
  });

  it('is a size by id on a correction too', () => {
    const correction = {
      id: '1',
      version: '1',
      productId: '7',
      expectedQuantity: '10',
      actualQuantity: '8',
    };
    expect(correctPackReceiptInput.safeParse({ ...correction, sizeId: '4' }).success).toBe(true);
    expect(correctPackReceiptInput.safeParse({ ...correction, sizeId: '1/8' }).success).toBe(false);
  });
});

describe('a quantity the database cannot store', () => {
  // Second review, M7. The columns are integer; a larger quantity passed
  // validation and failed at the column, which reached people as an error page.
  it('is refused with a message, not stored', () => {
    const result = bulkSaleInput.safeParse({ ...entry, sizeId: '3', quantity: '3000000000' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('That quantity is too large.');
  });

  it('still accepts a quantity at the limit', () => {
    // At a cent each: at the entry's 35.00 that many come to more than one
    // line holds, which is refused for its own reason.
    expect(
      bulkSaleInput.safeParse({
        ...entry,
        sizeId: '3',
        quantity: '2147483647',
        unitPriceCents: '0.01',
      }).success,
    ).toBe(true);
  });
});
