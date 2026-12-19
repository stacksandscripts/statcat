import { getPool } from '@/lib/db/client';
import { getBusinessSettings } from '@/lib/settings/business';
import { KIND_TABLE, type EntryKind } from './kinds';
import type { Change } from './fields';
import { auditChanges, TABLE_LABEL, wasVoided, type AuditRow, type Names } from './log-format';

/**
 * The corrections and voids made in a shop, newest first, from the audit
 * trail: who, when, what it was before and after, and why.
 *
 * A correction is an update that carried a reason (every one made since
 * migration 0029 does). A void is recognised by the entry becoming voided, so
 * voids from before then are listed too, with the reason the row kept.
 */
export interface CorrectionLogEntry {
  readonly id: number;
  readonly kind: 'corrected' | 'voided';
  readonly what: string;
  readonly businessDate: string | null;
  readonly occurredAt: Date;
  readonly actorName: string | null;
  readonly reason: string | null;
  readonly changes: Change[];
}

const TABLES = Object.keys(TABLE_LABEL);

export interface CorrectionLogFilters {
  readonly query?: string;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly kind?: EntryKind | null;
  readonly offset?: number;
}

export async function listCorrections(
  shopId: number,
  limit = 100,
  /** Whether the reader may see who salary expenses paid: the owner. */
  viewer: { readonly seesPay: boolean } = { seesPay: false },
  filters: CorrectionLogFilters = {},
): Promise<CorrectionLogEntry[]> {
  const pool = getPool();
  const business = await getBusinessSettings();
  const tables = filters.kind
    ? filters.kind === 'counter'
      ? ['daily_revenue', 'counter_revenue_lines']
      : [KIND_TABLE[filters.kind]]
    : TABLES;

  // A corrected counter total and its line changes are one audit entry.
  // Page the grouped IDs first so no page boundary can split those changes.
  // Search only the displayed actor and reason, never the private audit JSON.
  const { rows } = await pool.query<{
    id: number;
    group_id: string;
    table_name: string;
    occurred_at: Date;
    actor_name: string | null;
    business_date: string | null;
    row_before: AuditRow | null;
    row_after: AuditRow | null;
    reason: string | null;
  }>(
    `WITH eligible AS (
       SELECT a.id, a.table_name, a.actor_id, a.occurred_at, a.row_before, a.row_after,
              coalesce(u.display_name, u.email) AS actor_name,
              coalesce(a.row_after ->> 'business_date', a.row_before ->> 'business_date') AS business_date,
              coalesce(a.reason, a.row_after ->> 'void_reason') AS reason,
              a.row_before ->> 'voided_at' IS NULL AND a.row_after ->> 'voided_at' IS NOT NULL AS voided,
              CASE WHEN a.table_name = 'counter_revenue_lines' THEN 'daily_revenue'
                   ELSE a.table_name END AS entry_type,
              CASE WHEN a.table_name = 'counter_revenue_lines'
                   THEN coalesce(a.row_after ->> 'daily_revenue_id', a.row_before ->> 'daily_revenue_id')
                   ELSE a.row_id::text END AS entry_id
       FROM revenue_audit a
       LEFT JOIN app_users u ON u.id = a.actor_id
       WHERE a.operation = 'UPDATE'
         AND a.table_name = ANY($2)
         AND coalesce(a.row_after ->> 'shop_id', a.row_before ->> 'shop_id') = $1::text
         AND (a.reason IS NOT NULL
              OR (a.row_before ->> 'voided_at' IS NULL AND a.row_after ->> 'voided_at' IS NOT NULL))
         AND ($5::date IS NULL OR a.occurred_at >= ($5::date::timestamp AT TIME ZONE $7))
         AND ($6::date IS NULL OR a.occurred_at < (($6::date + 1)::timestamp AT TIME ZONE $7))
         AND ($4 = '' OR strpos(lower(coalesce(u.display_name, u.email, '')), lower($4)) > 0
              OR strpos(lower(coalesce(a.reason, a.row_after ->> 'void_reason', '')), lower($4)) > 0)
     ), grouped AS (
       SELECT eligible.*,
              CASE WHEN entry_type = 'daily_revenue' AND NOT voided AND entry_id IS NOT NULL
                   THEN max(id) OVER (PARTITION BY entry_type, entry_id, occurred_at, actor_id,
                                                     business_date, reason, voided)
                   ELSE id END AS group_id
       FROM eligible
     ), page AS (
       SELECT DISTINCT group_id FROM grouped ORDER BY group_id DESC LIMIT $3 OFFSET $8
     )
     SELECT grouped.id::int, grouped.group_id::text, grouped.table_name, grouped.occurred_at,
            grouped.actor_name, grouped.business_date, grouped.row_before, grouped.row_after, grouped.reason
     FROM grouped JOIN page USING (group_id)
     ORDER BY page.group_id DESC, grouped.id DESC`,
    [
      shopId,
      tables,
      limit,
      filters.query ?? '',
      filters.from ?? null,
      filters.to ?? null,
      business.timezone,
      filters.offset ?? 0,
    ],
  );

  const ids = (column: string) => [
    ...new Set(
      rows.flatMap((row) =>
        [row.row_before?.[column], row.row_after?.[column]]
          .filter((value) => value !== null && value !== undefined)
          .map(Number),
      ),
    ),
  ];
  const lookup = async (sql: string, list: number[]) =>
    new Map(
      list.length === 0
        ? []
        : (await pool.query<{ id: number; name: string }>(sql, [list])).rows.map((row) => [
            Number(row.id),
            row.name,
          ]),
    );
  const names: Names = {
    money: business,
    categories: await lookup(
      'SELECT id, name FROM expense_categories WHERE id = ANY($1)',
      ids('category_id'),
    ),
    brands: await lookup('SELECT id, name FROM brands WHERE id = ANY($1)', ids('brand_id')),
    varieties: await lookup(
      'SELECT id, canonical_name AS name FROM varieties WHERE id = ANY($1)',
      ids('variety_id'),
    ),
    buyers: await lookup('SELECT id, name FROM buyers WHERE id = ANY($1)', ids('buyer_id')),
    lines: await lookup('SELECT id, name FROM revenue_lines WHERE id = ANY($1)', ids('line_id')),
    payees: await lookup('SELECT id, name FROM payees WHERE id = ANY($1)', ids('payee_id')),
    ...(viewer.seesPay
      ? { staff: await lookup('SELECT id, name FROM staff WHERE id = ANY($1)', ids('staff_id')) }
      : {}),
  };

  const entries: CorrectionLogEntry[] = [];
  let previousGroup: string | undefined;
  for (const row of rows) {
    const voided = wasVoided(row.row_before, row.row_after);
    const entry: CorrectionLogEntry = {
      id: row.id,
      kind: voided ? 'voided' : 'corrected',
      what: TABLE_LABEL[row.table_name] ?? row.table_name,
      businessDate: row.business_date,
      occurredAt: row.occurred_at,
      actorName: row.actor_name,
      reason: row.reason,
      changes: voided ? [] : auditChanges(row.table_name, row.row_before, row.row_after, names),
    };
    // Grouped rows arrive with the individual lines first and the total last.
    const previous = entries.at(-1);
    if (previous && previousGroup === row.group_id) {
      entries[entries.length - 1] = {
        ...previous,
        changes: [...previous.changes, ...entry.changes],
      };
      continue;
    }
    entries.push(entry);
    previousGroup = row.group_id;
  }
  return entries;
}
