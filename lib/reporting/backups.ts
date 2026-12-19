/**
 * Backup health, as the dashboard reports it.
 *
 * The gap this closes: a failed backup sends an email, but a backup that never
 * ran sends nothing, because nothing failed. A stopped timer, a machine that
 * was off, a unit someone disabled while debugging — all of those are silent.
 *
 * So freshness is judged against the clock rather than against the last run:
 * the question is "how long since a backup succeeded", which has an answer even
 * when the answer is "there has never been one".
 */
import { getPool } from '@/lib/db/client';

/** Which repository a run wrote to. Matches the check constraint on the table. */
export const REPOSITORIES: Record<number, string> = {
  1: 'Backup drive',
  2: 'Backblaze B2',
};

export type BackupHealth = 'ok' | 'stale' | 'overdue' | 'failing' | 'never';

export interface RepositoryStatus {
  repo: number;
  label: string;
  health: BackupHealth;
  /** Whole hours since the last success, or null if there has never been one. */
  hoursSinceSuccess: number | null;
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  lastAttemptStatus: string | null;
  lastDetail: string | null;
  sizeBytes: number | null;
  /** Consecutive failures since the last success. */
  failuresSinceSuccess: number;
}

export interface BackupRun {
  id: number;
  repo: number;
  kind: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  detail: string | null;
  sizeBytes: number | null;
}

/**
 * Backups run weekly, so a week and a bit is normal and anything beyond two
 * weeks means a run was missed entirely rather than merely delayed.
 */
const STALE_AFTER_HOURS = 8 * 24;
const OVERDUE_AFTER_HOURS = 15 * 24;

export function healthOf(
  hoursSinceSuccess: number | null,
  failuresSinceSuccess: number,
): BackupHealth {
  if (hoursSinceSuccess === null) return 'never';
  // A failure after a good backup is the loudest state: the copy on disk is
  // still sound, but it has stopped being renewed.
  if (failuresSinceSuccess > 0) return 'failing';
  if (hoursSinceSuccess >= OVERDUE_AFTER_HOURS) return 'overdue';
  if (hoursSinceSuccess >= STALE_AFTER_HOURS) return 'stale';
  return 'ok';
}

export async function getRepositoryStatuses(): Promise<RepositoryStatus[]> {
  // 'dump' rows are logical dumps that used to be taken alongside a physical
  // backup, and are not judged on their own. The backup drive's 'snapshot'
  // rows are counted: a snapshot is that copy's whole backup, and is recorded
  // as succeeded only once it has been restored and verified.
  const { rows } = await getPool().query<{
    repo: number;
    lastSuccessAt: Date | null;
    lastAttemptAt: Date | null;
    lastAttemptStatus: string | null;
    lastDetail: string | null;
    sizeBytes: number | null;
    failuresSinceSuccess: number;
  }>(
    `WITH physical AS (
       SELECT * FROM backup_runs WHERE kind <> 'dump'
     ),
     success AS (
       SELECT DISTINCT ON (repo) repo, finished_at, size_bytes
       FROM physical
       WHERE status = 'succeeded'
       ORDER BY repo, finished_at DESC
     ),
     attempt AS (
       SELECT DISTINCT ON (repo) repo, started_at, status, detail
       FROM physical
       ORDER BY repo, started_at DESC
     )
     SELECT p.repo,
            s.finished_at AS "lastSuccessAt",
            a.started_at AS "lastAttemptAt",
            a.status AS "lastAttemptStatus",
            a.detail AS "lastDetail",
            s.size_bytes AS "sizeBytes",
            count(*) FILTER (
              WHERE p.status = 'failed'
                AND (s.finished_at IS NULL OR p.started_at > s.finished_at)
            )::int AS "failuresSinceSuccess"
     FROM physical p
     LEFT JOIN success s ON s.repo = p.repo
     LEFT JOIN attempt a ON a.repo = p.repo
     GROUP BY p.repo, s.finished_at, a.started_at, a.status, a.detail, s.size_bytes
     ORDER BY p.repo`,
  );

  const seen = new Map(rows.map((row) => [row.repo, row] as const));
  const now = Date.now();

  // Every configured repository is listed even if it has never run. A missing
  // row is exactly the case worth showing, and it cannot come from the data.
  return Object.entries(REPOSITORIES).map(([key, label]) => {
    const repo = Number(key);
    const row = seen.get(repo);
    const lastSuccessAt = row?.lastSuccessAt ?? null;
    const hoursSinceSuccess =
      lastSuccessAt === null ? null : Math.floor((now - lastSuccessAt.getTime()) / 3_600_000);

    return {
      repo,
      label,
      health: healthOf(hoursSinceSuccess, row?.failuresSinceSuccess ?? 0),
      hoursSinceSuccess,
      lastSuccessAt,
      lastAttemptAt: row?.lastAttemptAt ?? null,
      lastAttemptStatus: row?.lastAttemptStatus ?? null,
      lastDetail: row?.lastDetail ?? null,
      sizeBytes: row?.sizeBytes ?? null,
      failuresSinceSuccess: row?.failuresSinceSuccess ?? 0,
    };
  });
}

export async function getRecentRuns(limit = 20): Promise<BackupRun[]> {
  const { rows } = await getPool().query<BackupRun>(
    `SELECT id, repo, kind, status, started_at AS "startedAt", finished_at AS "finishedAt",
            detail, size_bytes AS "sizeBytes"
     FROM backup_runs
     ORDER BY started_at DESC, id DESC
     LIMIT $1`,
    [limit],
  );
  return rows;
}

/** The worst state across repositories, for a single headline. */
export function worstHealth(statuses: RepositoryStatus[]): BackupHealth {
  const order: BackupHealth[] = ['never', 'failing', 'overdue', 'stale', 'ok'];
  for (const health of order) {
    if (statuses.some((status) => status.health === health)) return health;
  }
  return 'ok';
}
