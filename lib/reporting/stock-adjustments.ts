import { getPool } from '@/lib/db/client';
import {
  ADJUSTMENT_REASONS,
  unitCostCents,
  type AdjustmentReason,
  type UnitKind,
  type MeasureUnit,
} from '@/lib/products';
import type { GramsPerOunce } from '@/lib/settings/options';

/**
 * Stock counted up or down over a range, by why (migration 0030): what a
 * shop lost to damage, spoilage or theft, and what recounts found. Valued at
 * each product's cost now, for the owner (cost:read); a product with no cost
 * is counted but not valued. Adjustments made before reasons were kept are
 * 'unexplained'.
 */
export interface AdjustmentByReason {
  readonly reason: AdjustmentReason | 'unexplained';
  readonly entries: number;
  /** Net value at cost: negative for stock lost. Null when not asked for cost. */
  readonly valueCents: number | null;
  /** Entries of products with no cost, so not in the value. */
  readonly uncosted: number;
}

interface Row {
  reason: string | null;
  entries: number;
  amount: string;
  costCents: number | null;
  unitKind: UnitKind;
  measureUnit: MeasureUnit | null;
  costUnit: MeasureUnit | null;
}

export async function getStockAdjustments(
  shopId: number,
  from: string,
  to: string,
  { withCost, gramsPerOunce }: { withCost: boolean; gramsPerOunce: GramsPerOunce },
): Promise<AdjustmentByReason[]> {
  const { rows } = await getPool().query<Row>(
    `SELECT m.reason, count(*)::int AS entries, sum(m.amount)::text AS amount,
            p.cost_cents::float8 AS "costCents", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit"
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN product_types t ON t.id = p.product_type_id
      WHERE m.shop_id = $1 AND m.kind = 'adjustment' AND m.voided_at IS NULL
        AND m.business_date BETWEEN $2 AND $3
      GROUP BY m.reason, p.id, t.id`,
    [shopId, from, to],
  );
  const byReason = new Map<string, { entries: number; value: number; uncosted: number }>();
  for (const row of rows) {
    const key = row.reason ?? 'unexplained';
    const sum = byReason.get(key) ?? { entries: 0, value: 0, uncosted: 0 };
    sum.entries += row.entries;
    if (row.costCents === null) sum.uncosted += row.entries;
    else {
      const amount = Number(row.amount);
      const cents = unitCostCents(row.costCents, row, Math.abs(amount), gramsPerOunce);
      sum.value += amount < 0 ? -cents : cents;
    }
    byReason.set(key, sum);
  }
  const order = [...ADJUSTMENT_REASONS, 'unexplained'] as const;
  return order
    .filter((reason) => byReason.has(reason))
    .map((reason) => {
      const sum = byReason.get(reason)!;
      return {
        reason,
        entries: sum.entries,
        valueCents: withCost ? sum.value : null,
        uncosted: sum.uncosted,
      };
    });
}
