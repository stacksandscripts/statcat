import { getPool } from '@/lib/db/client';

/**
 * Profit on product sales over a range: price less the cost each sale copied
 * from its product when it was made. Money has no unit, so sales of weighed
 * and counted products add up here as anywhere else.
 *
 * Only sales with a cost count. A sale of a product the owner has not costed
 * yet has none, and is counted separately
 * rather than treated as free. Credit sales are left out: their revenue is
 * counted when it is paid, not when the goods leave.
 *
 * The owner's figure (cost:read); the reports page shows it to no one else.
 */
export interface BulkProfit {
  /** Revenue from the sales that have a cost. */
  readonly costedRevenueCents: number;
  readonly costCents: number;
  readonly profitCents: number;
  /** Sales in the range with no cost, so not in the figures above. */
  readonly uncostedSales: number;
}

export async function getBulkProfit(shopId: number, from: string, to: string): Promise<BulkProfit> {
  // Returns of costed sales come off on the day they came back (migration
  // 0029): the refund off the revenue, and the cost of what went back on the
  // shelf off the cost. Goods not restocked were lost, so their cost stays.
  const { rows } = await getPool().query<BulkProfit>(
    `WITH sold AS (
       SELECT coalesce(sum(line_total_cents) FILTER (WHERE unit_cost_cents IS NOT NULL), 0)
                AS revenue,
              coalesce(sum(unit_cost_cents * quantity), 0) AS cost,
              count(*) FILTER (WHERE unit_cost_cents IS NULL AND charge_label IS NULL) AS uncosted
         FROM bulk_sales
        WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3
     ),
     back AS (
       SELECT coalesce(sum(r.refund_cents), 0) AS revenue,
              coalesce(sum(b.unit_cost_cents * r.quantity) FILTER (WHERE r.restock), 0) AS cost
         FROM sale_returns r
         JOIN bulk_sales b ON b.id = r.bulk_sale_id
        WHERE r.shop_id = $1 AND r.voided_at IS NULL AND b.unit_cost_cents IS NOT NULL
          AND r.business_date BETWEEN $2 AND $3
     )
     SELECT (sold.revenue - back.revenue)::bigint AS "costedRevenueCents",
            (sold.cost - back.cost)::bigint AS "costCents",
            (sold.revenue - back.revenue - sold.cost + back.cost)::bigint AS "profitCents",
            sold.uncosted::int AS "uncostedSales"
       FROM sold, back`,
    [shopId, from, to],
  );
  return rows[0]!;
}
