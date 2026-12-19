import { getPool } from '@/lib/db/client';
import type { Grouping } from './queries';

/**
 * Expense analysis.
 *
 * Until now expenses could be entered and seen one day at a time, which answers
 * "what did we spend on Tuesday" and nothing else. These answer the questions
 * an owner actually asks: where the money goes, whether that is changing, and
 * what any single figure was for.
 */

export interface CategoryBreakdown {
  categoryId: number;
  categoryName: string;
  amountCents: number;
  entryCount: number;
  /** Share of total spend in the range, 0 to 1. */
  share: number;
}

export interface ExpenseEntry {
  id: number;
  businessDate: string;
  categoryName: string;
  amountCents: number;
  notes: string | null;
  recordedBy: string | null;
  /** Who a salary expense paid. Render only for pay:read. */
  staffName: string | null;
  /** Who any other expense paid (migration 0033). Anyone may see it. */
  payeeName: string | null;
}

export interface CategoryTrendPoint {
  label: string;
  bucketStart: string;
  byCategory: Record<string, number>;
  totalCents: number;
}

export async function getCategoryBreakdown(
  shopId: number,
  from: string,
  to: string,
): Promise<CategoryBreakdown[]> {
  const { rows } = await getPool().query<Omit<CategoryBreakdown, 'share'>>(
    `SELECT c.id AS "categoryId", c.name AS "categoryName",
            sum(e.amount_cents)::bigint AS "amountCents",
            count(*)::int AS "entryCount"
     FROM expenses e
     JOIN expense_categories c ON c.id = e.category_id
     WHERE e.shop_id = $1 AND e.voided_at IS NULL AND e.business_date BETWEEN $2 AND $3
     GROUP BY c.id, c.name
     ORDER BY sum(e.amount_cents) DESC, c.name`,
    [shopId, from, to],
  );

  const total = rows.reduce((sum, row) => sum + row.amountCents, 0);
  return rows.map((row) => ({
    ...row,
    share: total === 0 ? 0 : row.amountCents / total,
  }));
}

export async function getExpenseEntries(
  shopId: number,
  from: string,
  to: string,
  categoryId: number | null,
  limit = 200,
  offset = 0,
): Promise<ExpenseEntry[]> {
  const { rows } = await getPool().query<ExpenseEntry>(
    `SELECT e.id, e.business_date::text AS "businessDate", c.name AS "categoryName",
            e.amount_cents AS "amountCents", e.notes,
            coalesce(u.display_name, u.email) AS "recordedBy",
            st.name AS "staffName", p.name AS "payeeName"
     FROM expenses e
     JOIN expense_categories c ON c.id = e.category_id
     LEFT JOIN staff st ON st.id = e.staff_id
     LEFT JOIN payees p ON p.id = e.payee_id
     LEFT JOIN app_users u ON u.id = e.created_by
     WHERE e.shop_id = $1 AND e.voided_at IS NULL
       AND e.business_date BETWEEN $2 AND $3
       AND ($4::bigint IS NULL OR e.category_id = $4)
     ORDER BY e.business_date DESC, e.id DESC
     LIMIT $5 OFFSET $6`,
    [shopId, from, to, categoryId, limit, offset],
  );
  return rows;
}

const TRUNC: Record<Grouping, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
  quarter: 'quarter',
  year: 'year',
};

const LABEL: Record<Grouping, string> = {
  day: 'YYYY-MM-DD',
  week: 'IYYY-"W"IW',
  month: 'YYYY-MM',
  quarter: 'YYYY-"Q"Q',
  year: 'YYYY',
};

/** Spend per period, split by category, for the stacked trend. */
export async function getCategoryTrend(
  shopId: number,
  from: string,
  to: string,
  grouping: Grouping,
): Promise<CategoryTrendPoint[]> {
  const unit = TRUNC[grouping];
  const label = LABEL[grouping];

  const { rows } = await getPool().query<{
    bucketStart: string;
    label: string;
    categoryName: string;
    amountCents: number;
  }>(
    `WITH spine AS (
       SELECT DISTINCT date_trunc('${unit}', d)::date AS bucket_start
       FROM generate_series($2::date, $3::date, interval '1 day') d
     )
     SELECT s.bucket_start::text AS "bucketStart",
            to_char(s.bucket_start, '${label}') AS label,
            coalesce(c.name, '') AS "categoryName",
            coalesce(sum(e.amount_cents), 0)::bigint AS "amountCents"
     FROM spine s
     LEFT JOIN expenses e
       ON date_trunc('${unit}', e.business_date)::date = s.bucket_start
      AND e.shop_id = $1 AND e.voided_at IS NULL
      AND e.business_date BETWEEN $2 AND $3
     LEFT JOIN expense_categories c ON c.id = e.category_id
     GROUP BY s.bucket_start, c.name
     ORDER BY s.bucket_start`,
    [shopId, from, to],
  );

  const points = new Map<string, CategoryTrendPoint>();
  for (const row of rows) {
    const point = points.get(row.bucketStart) ?? {
      label: row.label,
      bucketStart: row.bucketStart,
      byCategory: {},
      totalCents: 0,
    };
    if (row.categoryName !== '') {
      point.byCategory[row.categoryName] = row.amountCents;
      point.totalCents += row.amountCents;
    }
    points.set(row.bucketStart, point);
  }
  return [...points.values()];
}

export interface ExpenseSummary {
  totalCents: number;
  entryCount: number;
  /** Average per period at the chosen grouping, over periods with any spend. */
  averagePerPeriodCents: number;
  largest: { amountCents: number; categoryName: string; businessDate: string } | null;
}

export async function getExpenseSummary(
  shopId: number,
  from: string,
  to: string,
  grouping: Grouping,
): Promise<ExpenseSummary> {
  const unit = TRUNC[grouping];

  const { rows } = await getPool().query<{
    totalCents: number;
    entryCount: number;
    periods: number;
  }>(
    `SELECT coalesce(sum(amount_cents), 0)::bigint AS "totalCents",
            count(*)::int AS "entryCount",
            count(DISTINCT date_trunc('${unit}', business_date))::int AS periods
     FROM expenses
     WHERE shop_id = $1 AND voided_at IS NULL AND business_date BETWEEN $2 AND $3`,
    [shopId, from, to],
  );
  const base = rows[0]!;

  const largest = await getPool().query<{
    amountCents: number;
    categoryName: string;
    businessDate: string;
  }>(
    `SELECT e.amount_cents AS "amountCents", c.name AS "categoryName",
            e.business_date::text AS "businessDate"
     FROM expenses e JOIN expense_categories c ON c.id = e.category_id
     WHERE e.shop_id = $1 AND e.voided_at IS NULL AND e.business_date BETWEEN $2 AND $3
     ORDER BY e.amount_cents DESC LIMIT 1`,
    [shopId, from, to],
  );

  return {
    totalCents: base.totalCents,
    entryCount: base.entryCount,
    // Averaged over periods that had spend, so a quiet month does not make the
    // figure look artificially low.
    averagePerPeriodCents: base.periods === 0 ? 0 : Math.round(base.totalCents / base.periods),
    largest: largest.rows[0] ?? null,
  };
}
