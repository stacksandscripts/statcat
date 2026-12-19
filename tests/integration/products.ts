import { randomUUID } from 'node:crypto';
import type { Principal } from '@/lib/auth/authorize';
import { addProduct, addProductSize, addProductType, receiveStock } from '@/lib/revenue/products';
import type { UnitKind } from '@/lib/products';

/**
 * Product types and stocked products, for tests whose subject
 * is the sale rather than the catalog. A new bulk or credit sale names a
 * product and one of its type's sizes, and the database refuses one that would
 * take more than is on hand.
 */

export interface TestType {
  readonly id: number;
  /** Each size's id, by its label in lower case: `qp`, `hp`, `lb`, or `each`. */
  readonly sizes: Readonly<Record<string, number>>;
}

/** The wholesale sizes a weight type is sold in, in grams. */
export const WEIGHT_SIZES = { QP: '112', HP: '224', LB: '448' } as const;

/**
 * A type for tests, created once and found again after: sold by weight with
 * the wholesale sizes, or by count with the "Each" the database gives it.
 */
export async function testType(
  principal: Principal,
  unitKind: UnitKind = 'weight',
  name = unitKind === 'weight' ? 'Test Coffee' : 'Test Soap',
): Promise<TestType> {
  const { id } = await addProductType(principal, { name, unitKind });
  const sizes: Record<string, number> = {};
  if (unitKind === 'weight') {
    for (const [label, amount] of Object.entries(WEIGHT_SIZES)) {
      const size = await addProductSize(principal, { typeId: id, label, amount });
      sizes[label.toLowerCase()] = size.id;
    }
  } else {
    // The count type's "Each", which the database added as the type was made.
    const each = await addProductSize(principal, { typeId: id, label: 'Each', amount: '1' });
    sizes.each = each.id;
  }
  return { id, sizes };
}

/**
 * A product with stock to sell from: by default of the weight test type, with
 * 100 kg on hand.
 */
export async function stockedProduct(
  principal: Principal,
  shopId: number,
  businessDate: string,
  brandName: string,
  varietyName: string,
  amount = '100000',
  unitKind: UnitKind = 'weight',
): Promise<number> {
  const type = await testType(principal, unitKind);
  const { id } = await addProduct(principal, {
    typeId: type.id,
    brandName,
    varietyName,
    costCents: null,
  });
  await receiveStock(principal, shopId, {
    businessDate,
    productId: id,
    amount,
    costCents: null,
    notes: null,
    idempotencyKey: randomUUID(),
  });
  return id;
}

/** Removes far-future stock entries. They refuse deletes, so the guard comes off. */
export async function clearTestStock(owner: {
  query: (sql: string) => Promise<unknown>;
}): Promise<void> {
  await clearReturnsAndCounts(owner);
  await owner.query('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_delete');
  try {
    await owner.query(`DELETE FROM stock_movements WHERE business_date >= '2099-01-01'`);
  } finally {
    await owner.query('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_delete');
  }
}

/**
 * Removes far-future returns (migration 0029) and stocktakes (migration
 * 0030), which point at sales and stock entries, so those can go after
 * them. The end-to-end suite shares this database and leaves its own behind.
 */
export async function clearReturnsAndCounts(owner: {
  query: (sql: string) => Promise<unknown>;
}): Promise<void> {
  const guarded = ['stocktake_lines', 'stock_movements', 'sale_returns', 'stocktakes'];
  for (const table of guarded) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
  }
  try {
    const returns = `SELECT r.id FROM sale_returns r
        LEFT JOIN bulk_sales b ON b.id = r.bulk_sale_id
        LEFT JOIN deferred_sales d ON d.id = r.deferred_sale_id
       WHERE r.business_date >= '2099-01-01' OR b.business_date >= '2099-01-01'
          OR d.business_date >= '2099-01-01'`;
    const counts = `SELECT id FROM stocktakes WHERE business_date >= '2099-01-01'`;
    await owner.query(`DELETE FROM stocktake_lines WHERE stocktake_id IN (${counts})`);
    await owner.query(
      `DELETE FROM stock_movements
        WHERE sale_return_id IN (${returns}) OR stocktake_id IN (${counts})`,
    );
    await owner.query(`DELETE FROM sale_returns WHERE id IN (${returns})`);
    await owner.query(`DELETE FROM stocktakes WHERE id IN (${counts})`);
  } finally {
    for (const table of guarded) {
      await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
    }
  }
}

/**
 * A product to receive packs of, with no stock: a pack
 * receipt names a product and one of its type's sizes and leaves stock alone.
 */
export async function packProduct(
  principal: Principal,
  brandName: string,
  varietyName: string,
  unitKind: UnitKind = 'weight',
): Promise<{ readonly productId: number; readonly sizes: TestType['sizes'] }> {
  const type = await testType(principal, unitKind);
  const { id } = await addProduct(principal, {
    typeId: type.id,
    brandName,
    varietyName,
    costCents: null,
  });
  return { productId: id, sizes: type.sizes };
}
