import { getPool } from '@/lib/db/client';
import type { Principal } from '@/lib/auth/authorize';
import type { RequestMeta } from '@/lib/auth/service';

/**
 * Privileged actions that change no row.
 *
 * Database triggers capture every change to a table, but some actions leave no
 * trace in one: exporting the books, running an import, discarding it. Those
 * are precisely the actions someone might later need to account for, so they
 * are recorded here.
 *
 * The log is append-only, enforced by both a trigger and the absence of UPDATE
 * and DELETE privilege for the application role.
 */
export type ActivityAction =
  | 'report_exported'
  | 'invoice_exported'
  | 'statement_exported'
  | 'pay_summary_exported'
  | 'import_staged'
  | 'import_committed'
  | 'import_cancelled'
  // A question Claude asked through the MCP service with an owner's key
  // (lib/claude/tools.ts): the tool, shop, range, rows and outcome, never a figure.
  | 'claude_call';

export async function recordActivity(
  principal: Principal | null,
  action: ActivityAction,
  detail: Record<string, unknown> = {},
  meta: RequestMeta = {},
): Promise<void> {
  await getPool().query(
    `INSERT INTO activity_log (actor_id, action, detail, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      principal?.id ?? null,
      action,
      JSON.stringify(detail),
      meta.ipAddress ?? null,
      meta.userAgent ?? null,
    ],
  );
}
