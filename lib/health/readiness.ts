import { getPool } from '@/lib/db/client';
import { getRepositoryStatuses, type BackupHealth } from '@/lib/reporting/backups';
import { getStorageReport } from '@/lib/reporting/storage';

/**
 * Readiness, as distinct from liveness.
 *
 * `/api/health` answers whether the web process is up, and nothing more. That
 * is what a restart policy should act on. This answers whether the thing behind
 * it is in good order, which is what a person or a monitor should act on.
 *
 * Keeping them apart is the point. If a database outage made the liveness probe
 * fail, the container would be restarted repeatedly for a fault that restarting
 * cannot fix, and the logs of the restart would bury the logs of the cause. So
 * only an unreachable database is reported as unavailable here, and a backup
 * that has gone stale is reported as degraded — a state worth an alert and
 * never worth a restart.
 *
 * **WAL archive health is deliberately absent.** The liveness route's comment
 * promised it, and it cannot honestly be provided: nothing records archiving in
 * the database. `backup_runs` holds one row per backup or dump written by
 * ops/backup/backup.sh, and pgBackRest's own `check` is a command run against
 * the container rather than anything SQL can observe. A check reading a table
 * nothing writes would report "never" forever, which is worse than admitting
 * the gap.
 */

export type ReadinessState = 'ready' | 'degraded' | 'unavailable';
export type CheckState = 'ok' | 'warn' | 'fail';

export interface ReadinessCheck {
  name: string;
  state: CheckState;
  detail: string;
}

export interface Readiness {
  state: ReadinessState;
  checks: ReadinessCheck[];
}

export interface ReadinessInput {
  /** False when a trivial query could not be run at all. */
  databaseReachable: boolean;
  /**
   * Null when backup status could not be read at all — which is itself a
   * warning, not an absence of one.
   */
  backups: { label: string; health: BackupHealth; hoursSinceSuccess: number | null }[] | null;
  /**
   * The install machine's disk, as ops/backup/storage.sh last measured it.
   * Absent when it has not been measured: that is the Backups page's to say.
   */
  disk?: { low: boolean; freeBytes: number } | null | undefined;
}

/** How a backup's health reads as a check, and why none of them is fatal. */
function backupCheck(backup: NonNullable<ReadinessInput['backups']>[number]): ReadinessCheck {
  const age =
    backup.hoursSinceSuccess === null
      ? 'no successful backup on record'
      : `last succeeded ${backup.hoursSinceSuccess}h ago`;

  const state: CheckState =
    backup.health === 'ok' ? 'ok' : backup.health === 'stale' ? 'warn' : 'warn';

  return { name: `backup:${backup.label}`, state, detail: `${backup.health} — ${age}` };
}

/**
 * Turns the gathered facts into a verdict.
 *
 * Pure, so the rules can be tested without a database — the same shape as
 * `healthOf` in the backups module, which this leans on.
 */
export function evaluateReadiness(input: ReadinessInput): Readiness {
  const checks: ReadinessCheck[] = [
    {
      name: 'database',
      state: input.databaseReachable ? 'ok' : 'fail',
      detail: input.databaseReachable ? 'reachable' : 'unreachable',
    },
    // An unreadable backup status used to leave only the database check, which
    // passed — so the probe said "ready" at exactly the moment it could not
    // tell whether backups were running. It is a warning in its own right.
    ...(input.backups === null
      ? [{ name: 'backups', state: 'warn' as const, detail: 'backup status unavailable' }]
      : input.backups.map(backupCheck)),
    // A nearly full disk is a warning, never a failure: the shop can still
    // read its figures, and a restart frees nothing. When it fills, the
    // database itself stops, and the database check fails on its own.
    ...(input.disk
      ? [
          {
            name: 'disk',
            state: input.disk.low ? ('warn' as const) : ('ok' as const),
            detail: `${input.disk.low ? 'nearly full' : 'room to spare'} — ${input.disk.freeBytes} bytes free`,
          },
        ]
      : []),
  ];

  // Only a failed check makes the service unavailable, and only the database
  // can fail. Everything else degrades: a stale backup is a real problem and
  // not a reason to stop serving a shop its own figures.
  const state: ReadinessState = checks.some((check) => check.state === 'fail')
    ? 'unavailable'
    : checks.some((check) => check.state === 'warn')
      ? 'degraded'
      : 'ready';

  return { state, checks };
}

/** Gathers the facts. Never throws: an outage is an answer, not an error. */
export async function getReadiness(): Promise<Readiness> {
  let databaseReachable = false;
  let backups: ReadinessInput['backups'] = [];

  try {
    await getPool().query('SELECT 1');
    databaseReachable = true;
  } catch {
    // Reported as a failed check below rather than as a thrown error, so the
    // probe always receives a body it can read.
    return evaluateReadiness({ databaseReachable: false, backups: [] });
  }

  try {
    backups = (await getRepositoryStatuses()).map((status) => ({
      label: status.label,
      health: status.health,
      hoursSinceSuccess: status.hoursSinceSuccess,
    }));
  } catch {
    // The database answered but the backup query did not. That is worth
    // knowing — so it degrades the verdict — and is not a reason to call the
    // service unavailable.
    return evaluateReadiness({ databaseReachable, backups: null });
  }

  let disk: ReadinessInput['disk'] = null;
  try {
    const { systemDisk } = await getStorageReport();
    disk = systemDisk ? { low: systemDisk.low, freeBytes: systemDisk.freeBytes } : null;
  } catch {
    // Storage is reported on the Backups page; a query that failed here is
    // not a reason to change the verdict.
  }

  return evaluateReadiness({ databaseReachable, backups, disk });
}

/**
 * What the readiness route answers, and to whom.
 *
 * Anyone who can reach the route gets the verdict alone: enough for an uptime
 * check or a container probe, which only act on ready, degraded or unavailable.
 * Which checks exist, and how long since each backup succeeded, says how an
 * install is backed up and when it last was, which is nobody's business but the
 * people who look after it. So the checks go only to a signed-in account that
 * may read the Backups page, which shows the same thing.
 *
 * It used to give everyone the checks, on the grounds that only the tailnet
 * could reach it. That holds for an install behind Tailscale Serve, and stops
 * holding the moment one is put anywhere more public.
 */
export function readinessBody(readiness: Readiness, detailed: boolean, now: Date = new Date()) {
  return {
    status: readiness.state,
    time: now.toISOString(),
    ...(detailed ? { service: 'statcat', checks: readiness.checks } : {}),
  };
}
