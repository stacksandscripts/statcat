import { getPool } from '@/lib/db/client';
import type { UnitKind, MeasureUnit } from '@/lib/products';

/**
 * Inventory analysis.
 *
 * The Packs sheet exists because deliveries arrive short. A flat list of
 * receipts records that; it does not answer the question the shortfalls raise,
 * which is who keeps short-shipping.
 */

export interface BrandPerformance {
  brandName: string;
  receipts: number;
  expectedUnits: number;
  actualUnits: number;
  shortUnits: number;
  shortReceipts: number;
  /** Units received as a share of units expected, 0 to 1. */
  fillRate: number;
}

export interface PackTotals {
  receipts: number;
  expectedUnits: number;
  actualUnits: number;
  shortUnits: number;
  shortReceipts: number;
  fillRate: number | null;
}

export async function getBrandPerformance(
  shopId: number,
  from: string,
  to: string,
): Promise<BrandPerformance[]> {
  const { rows } = await getPool().query<Omit<BrandPerformance, 'fillRate'>>(
    `SELECT b.name AS "brandName",
            count(*)::int AS receipts,
            sum(p.expected_quantity)::int AS "expectedUnits",
            sum(p.actual_quantity)::int AS "actualUnits",
            sum(greatest(p.expected_quantity - p.actual_quantity, 0))::int AS "shortUnits",
            count(*) FILTER (WHERE p.actual_quantity < p.expected_quantity)::int AS "shortReceipts"
     FROM pack_receipts p
     JOIN brands b ON b.id = p.brand_id
     WHERE p.shop_id = $1 AND p.voided_at IS NULL AND p.business_date BETWEEN $2 AND $3
     GROUP BY b.name
     -- Worst offender first: that is the reason to look at this table.
     ORDER BY sum(greatest(p.expected_quantity - p.actual_quantity, 0)) DESC, b.name`,
    [shopId, from, to],
  );

  return rows.map((row) => ({
    ...row,
    fillRate: row.expectedUnits === 0 ? 1 : row.actualUnits / row.expectedUnits,
  }));
}

export async function getPackTotals(shopId: number, from: string, to: string): Promise<PackTotals> {
  const { rows } = await getPool().query<Omit<PackTotals, 'fillRate'>>(
    `SELECT count(*)::int AS receipts,
            coalesce(sum(expected_quantity), 0)::int AS "expectedUnits",
            coalesce(sum(actual_quantity), 0)::int AS "actualUnits",
            coalesce(sum(greatest(expected_quantity - actual_quantity, 0)), 0)::int AS "shortUnits",
            count(*) FILTER (WHERE actual_quantity < expected_quantity)::int AS "shortReceipts"
     FROM pack_receipts
     WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3`,
    [shopId, from, to],
  );
  const base = rows[0]!;
  return {
    ...base,
    fillRate: base.expectedUnits === 0 ? null : base.actualUnits / base.expectedUnits,
  };
}

export interface PackReceiptRow {
  id: number;
  businessDate: string;
  brandName: string;
  varietyName: string;
  typeName: string;
  unitKind: UnitKind;
  measureUnit?: MeasureUnit | null;
  costUnit?: MeasureUnit | null;
  sizeLabel: string;
  /** One pack's amount in the product's base unit: grams, or units. */
  sizeAmount: number;
  expectedQuantity: number;
  actualQuantity: number;
  notes: string | null;
  version: number;
}

export async function getPackReceipts(
  shopId: number,
  from: string,
  to: string,
  limit = 200,
  offset = 0,
): Promise<PackReceiptRow[]> {
  const { rows } = await getPool().query<PackReceiptRow>(
    `SELECT p.id, p.business_date::text AS "businessDate", b.name AS "brandName",
            v.canonical_name AS "varietyName", t.name AS "typeName",
            t.unit_kind AS "unitKind", t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit", p.size_label AS "sizeLabel",
            p.size_amount::float8 AS "sizeAmount", p.expected_quantity AS "expectedQuantity",
            p.actual_quantity AS "actualQuantity", p.notes, p.version
     FROM pack_receipts p
     JOIN brands b ON b.id = p.brand_id
     JOIN varieties v ON v.id = p.variety_id
     JOIN products pr ON pr.id = p.product_id
     JOIN product_types t ON t.id = pr.product_type_id
     WHERE p.shop_id = $1 AND p.voided_at IS NULL AND p.business_date BETWEEN $2 AND $3
     ORDER BY p.business_date DESC, p.id DESC
     LIMIT $4 OFFSET $5`,
    [shopId, from, to, limit, offset],
  );
  return rows;
}
