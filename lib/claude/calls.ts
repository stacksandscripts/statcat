import type { Pool, PoolClient } from 'pg';

/**
 * What Claude has asked, read back from the activity log for the owner's
 * AI access page (app/ai). Each call is one row (action 'claude_call', written by
 * lib/claude/tools.ts and app/mcp/route.ts): the key, the tool, the shop, the
 * range, how many rows went back and how it ended. Never a figure.
 */

type Db = Pool | PoolClient;

export type CallOutcome = 'ok' | 'refused' | 'error' | 'limited';

export interface ClaudeCall {
  readonly id: number;
  readonly at: Date;
  readonly keyId: number | null;
  readonly keyLabel: string | null;
  readonly tool: string | null;
  readonly shopId: number | null;
  readonly shopName: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly rows: number | null;
  readonly outcome: CallOutcome | null;
}

export const RECENT_CALLS = 50;

const OUTCOMES: readonly CallOutcome[] = ['ok', 'refused', 'error', 'limited'];

/** The newest calls first, at most `limit`. */
export async function listClaudeCalls(db: Db, limit = RECENT_CALLS): Promise<ClaudeCall[]> {
  const { rows } = await db.query<{
    id: string;
    occurred_at: Date;
    key_id: string | null;
    key_label: string | null;
    tool: string | null;
    shop_id: string | null;
    shop_name: string | null;
    range_from: string | null;
    range_to: string | null;
    row_count: string | null;
    outcome: string | null;
  }>(
    `SELECT a.id, a.occurred_at,
            k.id AS key_id, k.label AS key_label,
            a.detail->>'tool' AS tool,
            s.id AS shop_id, s.name AS shop_name,
            a.detail->>'from' AS range_from, a.detail->>'to' AS range_to,
            a.detail->>'rows' AS row_count,
            a.detail->>'outcome' AS outcome
       FROM activity_log a
       LEFT JOIN claude_keys k
              ON a.detail->>'key_id' ~ '^[0-9]+$' AND k.id = (a.detail->>'key_id')::bigint
       LEFT JOIN shops s
              ON a.detail->>'shop_id' ~ '^[0-9]+$' AND s.id = (a.detail->>'shop_id')::bigint
      WHERE a.action = 'claude_call'
      ORDER BY a.occurred_at DESC, a.id DESC
      LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    at: row.occurred_at,
    keyId: row.key_id === null ? null : Number(row.key_id),
    keyLabel: row.key_label,
    tool: row.tool,
    shopId: row.shop_id === null ? null : Number(row.shop_id),
    shopName: row.shop_name,
    from: row.range_from,
    to: row.range_to,
    rows: row.row_count === null ? null : Number(row.row_count),
    outcome: OUTCOMES.includes(row.outcome as CallOutcome) ? (row.outcome as CallOutcome) : null,
  }));
}

export interface ClaudeCallSummary {
  /** Calls in the last seven days, refused and limited ones included. */
  readonly lastWeek: number;
  readonly lastAt: Date | null;
  /** When each key was last used, by key id. */
  readonly lastUsed: ReadonlyMap<number, Date>;
}

export async function summariseClaudeCalls(db: Db): Promise<ClaudeCallSummary> {
  // Each question reads only what an index hands it, however long the log
  // has grown: the last week by time, and each key's newest call from the
  // index on a key's calls (migration 0038). Calls are never pruned, so
  // nothing here may read them all.
  const [week, perKey] = await Promise.all([
    db.query<{ last_week: string }>(
      `SELECT count(*) AS last_week
         FROM activity_log
        WHERE action = 'claude_call' AND occurred_at > now() - interval '7 days'`,
    ),
    db.query<{ key_id: string; last_at: Date }>(
      `SELECT k.id AS key_id, used.last_at
         FROM claude_keys k
        CROSS JOIN LATERAL (
          SELECT a.occurred_at AS last_at
            FROM activity_log a
           WHERE a.action = 'claude_call' AND a.detail ->> 'key_id' = k.id::text
           ORDER BY a.occurred_at DESC
           LIMIT 1
        ) used`,
    ),
  ]);
  const lastUsed = new Map(perKey.rows.map((row) => [Number(row.key_id), row.last_at]));
  // Every call is some key's, and keys are never deleted, so the newest call
  // of all is the newest of these.
  let lastAt: Date | null = null;
  for (const at of lastUsed.values()) if (!lastAt || at > lastAt) lastAt = at;
  return { lastWeek: Number(week.rows[0]?.last_week ?? 0), lastAt, lastUsed };
}
