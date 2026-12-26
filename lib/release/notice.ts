/**
 * Whether a newer Statcat release is waiting, for the Settings page.
 *
 * The install machine checks daily (ops/update-check) and records each check
 * in release_checks. This reads the latest one and compares it with the
 * version this app was built as. It only informs; asking for an update is
 * lib/release/request.ts.
 */
import { getPool } from '@/lib/db/client';
import { compareVersions, isReleaseVersion } from './version';

/**
 * A check older than this means the daily timer has stopped running. Three
 * days, so a machine that was off for a weekend is not reported (the timer is
 * Persistent and catches up when the machine starts).
 */
const STALE_AFTER_DAYS = 3;

export interface ReleaseCheckRow {
  checkedAt: Date;
  latestVersion: string | null;
  status: string;
  /** Whether the machine ran the updater when it checked (ops/updater). */
  canUpdate: boolean;
}

export interface UpdateNotice {
  /** The version this app was built as, or null for a development build. */
  running: string | null;
  /** The newest release seen by the last successful check. */
  latest: string | null;
  /** True when that release is newer than the one running. */
  available: boolean;
  /** Whether the owner can install it from Settings. */
  canUpdate: boolean;
  /** When the last check ran, successful or not. */
  lastCheckedAt: Date | null;
  /** When the last successful check ran. */
  lastSucceededAt: Date | null;
  /** 'ok', 'failing' (the last check failed), 'stale' (none recently), 'never'. */
  checks: 'ok' | 'failing' | 'stale' | 'never';
}

/** The version built into the app image by the release workflow. */
export function runningVersion(env: Partial<Record<string, string>> = process.env): string | null {
  const value = env.STATCAT_VERSION;
  return isReleaseVersion(value) ? value : null;
}

export function noticeFrom(
  running: string | null,
  lastCheck: ReleaseCheckRow | null,
  lastSuccess: ReleaseCheckRow | null,
  now: Date,
): UpdateNotice {
  const latest = lastSuccess?.latestVersion ?? null;
  const available =
    running !== null && isReleaseVersion(latest) && compareVersions(latest, running) > 0;
  let checks: UpdateNotice['checks'];
  if (!lastCheck) checks = 'never';
  else if (lastCheck.status !== 'ok') checks = 'failing';
  else if (now.getTime() - lastCheck.checkedAt.getTime() > STALE_AFTER_DAYS * 86_400_000)
    checks = 'stale';
  else checks = 'ok';
  return {
    running,
    latest,
    available,
    canUpdate: lastSuccess?.canUpdate ?? false,
    lastCheckedAt: lastCheck?.checkedAt ?? null,
    lastSucceededAt: lastSuccess?.checkedAt ?? null,
    checks,
  };
}

export async function getUpdateNotice(now: Date = new Date()): Promise<UpdateNotice> {
  const pool = getPool();
  const { rows } = await pool.query<{
    checked_at: Date;
    latest_version: string | null;
    status: string;
    can_update: boolean;
    kind: 'last' | 'success';
  }>(
    `(SELECT checked_at, latest_version, status, can_update, 'last' AS kind
        FROM release_checks ORDER BY checked_at DESC, id DESC LIMIT 1)
     UNION ALL
     (SELECT checked_at, latest_version, status, can_update, 'success' AS kind
        FROM release_checks WHERE status = 'ok' ORDER BY checked_at DESC, id DESC LIMIT 1)`,
  );
  const pick = (kind: 'last' | 'success') => {
    const row = rows.find((r) => r.kind === kind);
    return row
      ? {
          checkedAt: row.checked_at,
          latestVersion: row.latest_version,
          status: row.status,
          canUpdate: row.can_update,
        }
      : null;
  };
  return noticeFrom(runningVersion(), pick('last'), pick('success'), now);
}
