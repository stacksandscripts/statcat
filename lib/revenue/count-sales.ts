import type { PoolClient } from 'pg';
import { withActor } from '@/lib/db/tx';
import { getPool } from '@/lib/db/client';
import { require_, type Principal } from '@/lib/auth/authorize';
import { readBusinessSettings } from '@/lib/settings/business';
import { EntryNotFoundAfterRetryError, LedgerRefusalError, translateDatabaseError } from './errors';
import { insertBulkSaleLine } from './mutations';
import {
  baseAmount,
  productForSale,
  saleLine,
  weighedLine,
  type ProductForSale,
} from './product-cost';
import type { CountSalesInput } from './schemas';

/**
 * Sales from a count (migration 0049): for a shop that counts what is left
 * at the end of the day rather than entering each sale as it happens, such
 * as a bar at closing, a market stall or a shop that sells by the crate.
 *
 * For each product counted, what is gone since the books (as they stood at
 * the end of the day) was sold, given away or damaged:
 *
 *   sold = books − left − given away − damaged
 *
 * In one transaction, under each product's lock: what sold is a product sale
 * at the price typed, what was given away a sale at no price (its cost still
 * counts in profit), what was damaged an adjustment with the reason
 * "Damaged", and then the count itself, which the database checks the
 * entries bring the books to (SC092). A count sells by the type's "Each"
 * size, or by weight for a weight type.
 */

/** Thousandths of a unit: what the amount columns hold, as a whole number. */
function milli(amount: string): number {
  return Math.round(Number(amount) * 1000);
}

function fromMilli(amount: number): string {
  return (amount / 1000).toFixed(3);
}

/** The "Each" size of a counted type, which a count sells by. */
async function eachSizeOf(client: PoolClient, product: ProductForSale): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `SELECT id::int FROM product_sizes
      WHERE product_type_id = $1 AND amount = 1 AND is_active
      ORDER BY sort_order, id LIMIT 1`,
    [product.typeId],
  );
  if (!rows[0]) throw new LedgerRefusalError('count_no_each');
  return rows[0].id;
}

/** What the books held of a product (or variant) at the end of a day, in thousandths. */
async function booksOn(
  client: PoolClient,
  shopId: number,
  productId: number,
  variantId: number | null,
  date: string,
): Promise<number> {
  const { rows } = await client.query<{ amount: string }>(
    `SELECT coalesce(sum(amount), 0)::text AS amount FROM dated_stock_effects
      WHERE shop_id = $1 AND product_id = $2
        AND ($3::bigint IS NULL OR variant_id = $3) AND business_date <= $4::date`,
    [shopId, productId, variantId, date],
  );
  return milli(rows[0]!.amount);
}

/** Records sales from a count. Anyone who records the day may. Returns the count's id. */
export async function recordSalesFromCount(
  principal: Principal,
  shopId: number,
  input: CountSalesInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO stocktakes (shop_id, business_date, notes, kind, created_by, updated_by,
                                 idempotency_key)
         VALUES ($1, $2, $3, 'sales', $4, $4, $5)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [shopId, input.businessDate, input.notes, principal.id, input.idempotencyKey],
      );
      if (!rows[0]) {
        // The same form sent twice is the count it already saved.
        const existing = await client.query<{ id: number }>(
          'SELECT id::int FROM stocktakes WHERE idempotency_key = $1 AND shop_id = $2',
          [input.idempotencyKey, shopId],
        );
        if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('count');
        return existing.rows[0].id;
      }
      const id = rows[0].id;
      const { gramsPerOunce } = await readBusinessSettings(client);

      // In product order, so two counts lock products in the same order.
      const lines = [...input.lines].sort(
        (a, b) => a.productId - b.productId || (a.variantId ?? 0) - (b.variantId ?? 0),
      );
      for (const line of lines) {
        const product = await productForSale(client, line.productId);
        const variantId = line.variantId ?? null;
        // The lock a sale takes, so nothing is sold between reading the books and writing.
        await client.query('SELECT 1 FROM products WHERE id = $1 FOR NO KEY UPDATE', [product.id]);
        if (variantId !== null) {
          await client.query('SELECT 1 FROM product_variants WHERE id = $1 FOR NO KEY UPDATE', [
            variantId,
          ]);
        }
        const left = milli(await baseAmount(client, line.left, product));
        const given = milli(await baseAmount(client, line.given, product));
        const damaged = milli(await baseAmount(client, line.damaged, product));
        if (
          product.unitKind === 'count' &&
          [left, given, damaged].some((amount) => amount % 1000 !== 0)
        ) {
          throw new LedgerRefusalError('whole_units');
        }
        const books = await booksOn(client, shopId, product.id, variantId, input.businessDate);
        const sold = books - left - given - damaged;
        if (sold < 0) throw new LedgerRefusalError('count_more_than_books');
        if (sold > 0 && line.priceCents === null) {
          throw new LedgerRefusalError('count_needs_price');
        }

        // What the line's sales came to, as the database will add them up:
        // at a price, or given away at none (a weighed price can round to it).
        let soldAt = 0;
        let givenAway = 0;
        const write = async (amount: number, priceCents: number) => {
          const goods =
            product.unitKind === 'count'
              ? await saleLine(client, product, {
                  sizeId: await eachSizeOf(client, product),
                  quantity: amount / 1000,
                  unitPriceCents: priceCents,
                  variantId,
                  discount: null,
                })
              : weighedLine(
                  product,
                  fromMilli(amount),
                  { pricePerUnitCents: priceCents, variantId, discount: null },
                  gramsPerOunce,
                );
          if (goods.unitPriceCents > 0) soldAt += amount;
          else givenAway += amount;
          await insertBulkSaleLine(client, {
            shopId,
            businessDate: input.businessDate,
            product,
            line: goods,
            actorId: principal.id,
            idempotencyKey: null,
            invoiceId: null,
            stocktakeId: id,
          });
        };
        if (sold > 0) await write(sold, line.priceCents ?? 0);
        if (given > 0) await write(given, 0);
        if (damaged > 0) {
          await client.query(
            `INSERT INTO stock_movements
               (shop_id, business_date, product_id, variant_id, kind, amount, reason,
                stocktake_id, notes, created_by, updated_by)
             VALUES ($1, $2, $3, $4, 'adjustment', $5::numeric, 'damaged', $6, $7, $8, $8)`,
            [
              shopId,
              input.businessDate,
              product.id,
              variantId,
              `-${fromMilli(damaged)}`,
              id,
              input.notes ?? 'Damaged, from sales from a count',
              principal.id,
            ],
          );
        }
        await client.query(
          `INSERT INTO stocktake_lines
             (stocktake_id, product_id, variant_id, expected_amount, counted_amount,
              sold_amount, given_amount, damaged_amount, created_by, updated_by)
           VALUES ($1, $2, $3, 0, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8, $8)`,
          [
            id,
            product.id,
            variantId,
            fromMilli(left),
            fromMilli(soldAt),
            fromMilli(givenAway),
            fromMilli(damaged),
            principal.id,
          ],
        );
      }
      return id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError || error instanceof LedgerRefusalError) {
        throw error;
      }
      translateDatabaseError(error, input.businessDate);
    }
  });
}

/** What a count from sales recorded: what sold, and what it came to. */
export interface CountSalesSummary {
  /** Standing sales at a price, and what they came to. */
  readonly sales: number;
  readonly takingsCents: number;
  /** Standing sales at no price. */
  readonly given: number;
}

/** What a count's sales came to, as they stand now (any may have been voided since). */
export async function countSalesSummary(stocktakeId: number): Promise<CountSalesSummary> {
  const { rows } = await getPool().query<CountSalesSummary>(
    `SELECT count(*) FILTER (WHERE unit_price_cents > 0)::int AS sales,
            coalesce(sum(line_total_cents), 0)::float8 AS "takingsCents",
            count(*) FILTER (WHERE unit_price_cents = 0)::int AS given
       FROM bulk_sales WHERE stocktake_id = $1 AND voided_at IS NULL`,
    [stocktakeId],
  );
  return rows[0]!;
}
