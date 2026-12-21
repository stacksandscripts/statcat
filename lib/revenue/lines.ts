import { getPool } from '@/lib/db/client';
import type { RevenueLine } from './line-amounts';

export type { CounterLineAmount, RevenueLine } from './line-amounts';

/**
 * The lines a shop counts, in the order it counts them. Empty for a shop
 * without.
 *
 * With no dates, the trading lines only: what a new day asks for. With a
 * range (one day for a single day), retired lines that recorded an amount in
 * it as well, so a day counted on a line since retired still shows, and is
 * corrected, with that line.
 */
export async function listRevenueLines(
  shopId: number,
  used?: { readonly from: string; readonly to: string },
): Promise<RevenueLine[]> {
  const { rows } = await getPool().query<{
    id: number;
    name: string;
    taxName: string | null;
    taxPercent: number | null;
    held: boolean;
  }>(
    used
      ? `SELECT l.id, l.name, t.name AS "taxName", t.percent::float8 AS "taxPercent",
                l.held_for_others AS held
           FROM revenue_lines l
           LEFT JOIN tax_rates t ON t.id = l.tax_rate_id
          WHERE l.shop_id = $1
            AND (l.is_active OR EXISTS (
                  SELECT 1 FROM counter_revenue_lines c
                   WHERE c.line_id = l.id AND c.business_date BETWEEN $2 AND $3))
          ORDER BY l.sort_order, lower(l.name), l.id`
      : `SELECT l.id, l.name, t.name AS "taxName", t.percent::float8 AS "taxPercent",
                l.held_for_others AS held
           FROM revenue_lines l
           LEFT JOIN tax_rates t ON t.id = l.tax_rate_id
          WHERE l.shop_id = $1 AND l.is_active
          ORDER BY l.sort_order, lower(l.name), l.id`,
    used ? [shopId, used.from, used.to] : [shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    ...(row.taxName !== null && row.taxPercent !== null
      ? { tax: { name: row.taxName, percent: row.taxPercent } }
      : {}),
    ...(row.held ? { held: true as const } : {}),
  }));
}
