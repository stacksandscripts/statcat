import type { Client } from 'pg';

/**
 * The figures an upgrade must carry across unchanged: how many rows each table
 * and view holds, and the sum of every money and quantity column in it. Views
 * are included because they are figures too: stock on hand and loan interest
 * are worked out, not stored, so a migration that changes how they are worked
 * out changes the books without touching a row.
 */
export type Figures = Record<string, string>;

/** Columns whose sum is a figure: money, and amounts of goods. */
export function isFigureColumn(name: string): boolean {
  return (
    name.endsWith('_cents') ||
    [
      'amount',
      'on_hand',
      'quantity',
      'expected_quantity',
      'actual_quantity',
      'size_amount',
      // A stocktake's line, and what sales from a count found gone (0049).
      'expected_amount',
      'counted_amount',
      'sold_amount',
      'given_amount',
      'damaged_amount',
    ].includes(name)
  );
}

/**
 * Tables an upgrade may add rows to. The audit trail records whatever a
 * migration changes, so it may grow; it must never shrink.
 */
const MAY_GROW = new Set(['revenue_audit.rows']);

/**
 * Tables a migration dropped on purpose, named one by one. Neither held a
 * business record: migration 0034 removed licensing, and with it the stored
 * licences and the install id they referred to. Anything else that goes
 * missing is still a problem.
 */
const DROPPED = new Set(['licences', 'install_identity']);

export async function readFigures(client: Client): Promise<Figures> {
  const { rows: relations } = await client.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v')
      ORDER BY 1`,
  );
  const figures: Figures = {};
  for (const { name } of relations) {
    const { rows: columns } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
          AND data_type IN ('smallint', 'integer', 'bigint', 'numeric')
        ORDER BY ordinal_position`,
      [name],
    );
    const sums = columns.map((c) => c.column_name).filter(isFigureColumn);
    const select = [
      'count(*)::text AS rows',
      ...sums.map((column) => `coalesce(sum(${quote(column)}), 0)::text AS ${quote(column)}`),
    ].join(', ');
    const { rows } = await client.query<Record<string, string>>(
      `SELECT ${select} FROM public.${quote(name)}`,
    );
    for (const [column, value] of Object.entries(rows[0]!)) figures[`${name}.${column}`] = value;
  }
  return figures;
}

function quote(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * What changed between two readings, as sentences. Empty means the upgrade
 * kept every figure. A figure that only exists after is new and fine; one that
 * is gone, or holds another value, is a problem, except that the audit trail
 * may grow and the tables in DROPPED may go.
 */
export function compareFigures(before: Figures, after: Figures): string[] {
  const problems: string[] = [];
  for (const [key, value] of Object.entries(before)) {
    if (!(key in after)) {
      if (DROPPED.has(key.slice(0, key.indexOf('.')))) continue;
      problems.push(`${key} was ${value} and is gone after the upgrade.`);
      continue;
    }
    const now = after[key]!;
    if (now === value) continue;
    if (MAY_GROW.has(key) && BigInt(now) > BigInt(value)) continue;
    problems.push(`${key} was ${value} and is ${now} after the upgrade.`);
  }
  return problems;
}
