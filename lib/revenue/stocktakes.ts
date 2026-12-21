import { withActor } from '@/lib/db/tx';
import { getPool } from '@/lib/db/client';
import { require_, type Principal } from '@/lib/auth/authorize';
import type { UnitKind, MeasureUnit } from '@/lib/products';
import { EntryNotFoundAfterRetryError, translateDatabaseError } from './errors';
import { baseAmount, productForSale } from './product-cost';
import type { StocktakeInput } from './schemas';

/**
 * Stocktakes (migration 0030): the shelf counted in one shop. The database
 * keeps what the books expected as each line is saved, under the product's
 * lock, and writes the adjustment that brings the books to the count, with
 * the reason 'count'. A stocktake is fixed once saved.
 */

/** Records a count. Anyone who records stock may. Returns the stocktake's id. */
export async function recordStocktake(
  principal: Principal,
  shopId: number,
  input: StocktakeInput,
): Promise<number> {
  require_(principal, 'revenue:write');
  return withActor(principal, async (client) => {
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO stocktakes (shop_id, business_date, notes, created_by, updated_by,
                                 idempotency_key)
         VALUES ($1, $2, $3, $4, $4, $5)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id::int`,
        [shopId, input.businessDate, input.notes, principal.id, input.idempotencyKey],
      );
      if (!rows[0]) {
        const existing = await client.query<{ id: number }>(
          'SELECT id::int FROM stocktakes WHERE idempotency_key = $1 AND shop_id = $2',
          [input.idempotencyKey, shopId],
        );
        if (!existing.rows[0]) throw new EntryNotFoundAfterRetryError('count');
        return existing.rows[0].id;
      }
      const id = rows[0].id;
      // In product order, so two counts lock products in the same order.
      const lines = [...input.lines].sort(
        (a, b) => a.productId - b.productId || (a.variantId ?? 0) - (b.variantId ?? 0),
      );
      for (const line of lines) {
        const product = await productForSale(client, line.productId, { allowRetired: true });
        await client.query(
          `INSERT INTO stocktake_lines
             (stocktake_id, product_id, variant_id, expected_amount, counted_amount,
              created_by, updated_by)
           VALUES ($1, $2, $3, 0, $4, $5, $5)`,
          [
            id,
            line.productId,
            line.variantId ?? null,
            await baseAmount(client, line.counted, product),
            principal.id,
          ],
        );
      }
      return id;
    } catch (error) {
      if (error instanceof EntryNotFoundAfterRetryError) throw error;
      translateDatabaseError(error, input.businessDate);
    }
  });
}

export interface StocktakeSummary {
  readonly id: number;
  readonly businessDate: string;
  readonly notes: string | null;
  /** 'count' for a stocktake, 'sales' for sales from a count (migration 0049). */
  readonly kind: 'count' | 'sales';
  readonly createdByName: string | null;
  readonly lineCount: number;
  /** Lines whose count differed from the books. */
  readonly differences: number;
}

/**
 * What the books held in a shop at the end of a day, by "productId" or
 * "productId:variantId" for a variant (a product's total is under its id), from
 * the same dated stock effects the database compares a count with
 * (migration 0041). Entries dated later are left out, so a count dated
 * today or earlier is shown the figure it will be saved against.
 */
export async function stockOnHandOn(shopId: number, date: string): Promise<Map<string, number>> {
  const { rows } = await getPool().query<{ key: string; amount: string }>(
    `SELECT CASE WHEN grouping(variant_id) = 1 THEN product_id::text
                 ELSE product_id || ':' || variant_id END AS key,
            sum(amount)::text AS amount
       FROM dated_stock_effects
      WHERE shop_id = $1 AND business_date <= $2::date
      GROUP BY GROUPING SETS ((product_id), (product_id, variant_id))
     HAVING grouping(variant_id) = 1 OR variant_id IS NOT NULL`,
    [shopId, date],
  );
  const onHand = new Map<string, number>();
  for (const row of rows) onHand.set(row.key, Number(row.amount));
  return onHand;
}

/** A shop's counts, newest first. */
export async function listStocktakes(shopId: number, limit = 20): Promise<StocktakeSummary[]> {
  const { rows } = await getPool().query<StocktakeSummary>(
    `SELECT s.id::int, s.business_date::text AS "businessDate", s.notes, s.kind,
            coalesce(u.display_name, u.email) AS "createdByName",
            count(l.id)::int AS "lineCount",
            count(l.id) FILTER (WHERE l.counted_amount <> l.expected_amount
                                 OR l.sold_amount + l.given_amount + l.damaged_amount <> 0)::int
              AS differences
       FROM stocktakes s
       LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id
       LEFT JOIN app_users u ON u.id = s.created_by
      WHERE s.shop_id = $1
      GROUP BY s.id, u.display_name, u.email
      ORDER BY s.business_date DESC, s.id DESC
      LIMIT $2`,
    [shopId, limit],
  );
  return rows;
}

export interface StocktakeLine {
  readonly productLabel: string;
  readonly unitKind: UnitKind;
  readonly measureUnit: MeasureUnit | null;
  readonly costUnit: MeasureUnit | null;
  /** In the product's base unit. */
  readonly expected: number;
  readonly counted: number;
  /** Sales from a count (migration 0049): what of the rest was sold, given away, damaged. */
  readonly sold: number;
  readonly given: number;
  readonly damaged: number;
  /** Whether the adjustment it wrote still stands (it may have been voided since). */
  readonly settled: boolean;
}

/** One count's lines, the differences first. Null if it is not this shop's. */
export async function getStocktake(
  shopId: number,
  id: number,
): Promise<(StocktakeSummary & { lines: StocktakeLine[] }) | null> {
  const head = (await listStocktakesById(shopId, id))[0];
  if (!head) return null;
  const { rows } = await getPool().query<
    Omit<StocktakeLine, 'expected' | 'counted' | 'sold' | 'given' | 'damaged'> & {
      expected: string;
      counted: string;
      sold: string;
      given: string;
      damaged: string;
    }
  >(
    `SELECT concat_ws(' · ', b.name, v.canonical_name) || ' (' || t.name || ')'
              || coalesce(' · ' || pv.label, '') AS "productLabel",
            t.unit_kind AS "unitKind", t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit",
            l.expected_amount::text AS expected, l.counted_amount::text AS counted,
            l.sold_amount::text AS sold, l.given_amount::text AS given,
            l.damaged_amount::text AS damaged,
            (m.id IS NOT NULL AND m.voided_at IS NULL) AS settled
       FROM stocktake_lines l
       JOIN products p ON p.id = l.product_id
       JOIN product_types t ON t.id = p.product_type_id
       JOIN brands b ON b.id = p.brand_id
       JOIN varieties v ON v.id = p.variety_id
       LEFT JOIN product_variants pv ON pv.id = l.variant_id
       LEFT JOIN stock_movements m ON m.id = l.movement_id
      WHERE l.stocktake_id = $1
      ORDER BY l.counted_amount = l.expected_amount,
               l.sold_amount + l.given_amount + l.damaged_amount = 0,
               b.name, v.canonical_name, pv.label`,
    [id],
  );
  return {
    ...head,
    lines: rows.map((row) => ({
      ...row,
      expected: Number(row.expected),
      counted: Number(row.counted),
      sold: Number(row.sold),
      given: Number(row.given),
      damaged: Number(row.damaged),
    })),
  };
}

async function listStocktakesById(shopId: number, id: number): Promise<StocktakeSummary[]> {
  const { rows } = await getPool().query<StocktakeSummary>(
    `SELECT s.id::int, s.business_date::text AS "businessDate", s.notes, s.kind,
            coalesce(u.display_name, u.email) AS "createdByName",
            (SELECT count(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id)::int AS "lineCount",
            (SELECT count(*) FROM stocktake_lines l
              WHERE l.stocktake_id = s.id AND (l.counted_amount <> l.expected_amount
                     OR l.sold_amount + l.given_amount + l.damaged_amount <> 0))::int
              AS differences
       FROM stocktakes s
       LEFT JOIN app_users u ON u.id = s.created_by
      WHERE s.shop_id = $1 AND s.id = $2`,
    [shopId, id],
  );
  return rows;
}
