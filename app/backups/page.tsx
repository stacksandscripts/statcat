import { requireCapability } from '@/lib/auth/current';
import { getBusinessSettings } from '@/lib/settings/business';
import { shopTime } from '@/lib/reporting/today';
import {
  getRecentRuns,
  getRepositoryStatuses,
  REPOSITORIES,
  type BackupHealth,
  type RepositoryStatus,
} from '@/lib/reporting/backups';
import {
  formatBytes,
  formatRoom,
  getStorageReport,
  type StorageReport,
} from '@/lib/reporting/storage';
import { AppShell } from '@/components/app-shell';
import { Stat } from '@/components/stat';
import { DataTable, type Column } from '@/components/data-table';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Backups' };

const RUN_COLUMNS: Column[] = [
  { key: 'started', header: 'Started', lead: true },
  { key: 'repo', header: 'Repository', slip: 'eyebrow' },
  { key: 'kind', header: 'Kind', fold: true },
  { key: 'status', header: 'Status', slip: 'state' },
  { key: 'took', header: 'Took', numeric: true, fold: true },
  { key: 'size', header: 'Size', numeric: true },
  { key: 'detail', header: 'Detail', slip: 'note', fold: true },
];

/** What each state means in words, so the colour is never the only signal. */
const HEALTH_TEXT: Record<BackupHealth, string> = {
  ok: 'Current',
  stale: 'Overdue',
  overdue: 'Badly overdue',
  failing: 'Failing',
  never: 'Never run',
};

const HEALTH_BADGE: Record<BackupHealth, string> = {
  ok: 'badge is-good',
  stale: 'badge is-warn',
  overdue: 'badge is-critical',
  failing: 'badge is-critical',
  never: 'badge is-critical',
};

function formatAge(hours: number | null): string {
  if (hours === null) return 'never';
  if (hours < 1) return 'under an hour ago';
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

function formatStamp(at: Date | null, timeZone: string): string {
  return at === null ? '—' : shopTime(at, timeZone);
}

function describe(status: RepositoryStatus): string {
  if (status.health === 'never') return 'No backup has ever completed here.';
  if (status.health === 'failing') {
    return `${status.failuresSinceSuccess} failed attempt${
      status.failuresSinceSuccess === 1 ? '' : 's'
    } since the last good one. The stored copy is still intact.`;
  }
  if (status.health === 'ok') return 'Backed up on schedule.';
  return 'A scheduled run appears to have been missed.';
}

export default async function BackupsPage() {
  const user = await requireCapability('backups:read', '/backups');
  const [statuses, runs, business, storage] = await Promise.all([
    getRepositoryStatuses(),
    getRecentRuns(25),
    getBusinessSettings(),
    getStorageReport(),
  ]);

  const unhealthy = statuses.filter((status) => status.health !== 'ok');

  return (
    <AppShell user={user}>
      <main className="page">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Admin</p>
            <h1>Backups</h1>
            <p>
              Backblaze takes a full backup every Monday at midnight and every change within fifteen
              minutes. The backup drive takes a verified snapshot whenever it is plugged in, and is
              meant to be kept away from this machine. Nothing is ever deleted.
            </p>
          </div>
        </div>

        {/* The reason this page exists. A failed backup sends an email; a backup
            that never ran sends nothing, because nothing failed. Age is measured
            against the clock so an absence is as visible as a failure. */}
        {unhealthy.length > 0 ? (
          <p className="notice" role="status">
            <strong>
              {unhealthy.length === statuses.length
                ? 'No repository is up to date.'
                : `${unhealthy.length} of ${statuses.length} repositories needs attention.`}
            </strong>{' '}
            See ops/BACKUP.md for what to do.
          </p>
        ) : null}

        {storage.systemDisk?.low ? (
          <p className="notice" role="status">
            <strong>This machine&rsquo;s disk is nearly full.</strong> When it fills, the database
            stops and so do the backups. See ops/BACKUP.md, &ldquo;When the disk is nearly
            full&rdquo;.
          </p>
        ) : null}

        <section className="stats" aria-label="Backup freshness by repository">
          {statuses.map((status) => (
            <Stat
              key={status.repo}
              label={status.label}
              value={HEALTH_TEXT[status.health]}
              lead={status.health !== 'ok'}
              note={`Last good backup ${formatAge(status.hoursSinceSuccess)}`}
            />
          ))}
        </section>

        <section>
          <div className="panel">
            <div className="panel-head">
              <h2>Repositories</h2>
              <span className="small muted">Every attempt is listed below</span>
            </div>
            <div className="panel-body">
              <dl className="detail-list">
                {statuses.map((status) => (
                  <div key={status.repo} className="detail-row">
                    <dt>
                      {status.label}{' '}
                      <span className={HEALTH_BADGE[status.health]}>
                        {HEALTH_TEXT[status.health]}
                      </span>
                    </dt>
                    <dd>
                      <p>{describe(status)}</p>
                      {status.lastSuccessAt || status.lastAttemptAt ? (
                        <p className="muted small">
                          Last success {formatStamp(status.lastSuccessAt, business.timezone)} ·{' '}
                          {formatBytes(status.sizeBytes)} · last attempt{' '}
                          {formatStamp(status.lastAttemptAt, business.timezone)} (
                          {status.lastAttemptStatus ?? 'none'})
                        </p>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <StoragePanel storage={storage} timeZone={business.timezone} />

        <section>
          <DataTable
            title="Recent runs"
            caption="Every recorded backup attempt, newest first"
            columns={RUN_COLUMNS}
            empty="No backup has been recorded yet. Backups run every Monday at 12:00am once whoever installed this machine has set them up; see Backups in the runbook."
            rows={runs.map((run) => {
              const took =
                run.finishedAt === null
                  ? null
                  : Math.round((run.finishedAt.getTime() - run.startedAt.getTime()) / 1000);
              return {
                key: String(run.id),
                quiet: run.status === 'running',
                cells: {
                  started: formatStamp(run.startedAt, business.timezone),
                  repo: REPOSITORIES[run.repo] ?? `Repository ${run.repo}`,
                  kind: run.kind,
                  status: (
                    <span
                      className={
                        run.status === 'succeeded'
                          ? 'badge is-good'
                          : run.status === 'failed'
                            ? 'badge is-critical'
                            : 'badge'
                      }
                    >
                      {run.status}
                    </span>
                  ),
                  took: took === null ? '—' : `${took}s`,
                  size: formatBytes(run.sizeBytes),
                  detail: run.detail ?? <span className="muted">—</span>,
                },
              };
            })}
          />
        </section>
      </main>
    </AppShell>
  );
}

function percentUsed(totalBytes: number, freeBytes: number): number {
  return Math.round(((totalBytes - freeBytes) / totalBytes) * 100);
}

/**
 * What the install takes up, and whether it has room to keep going. A full
 * disk stops the database and every backup at once, and no job fails first to
 * say so, so the room left is shown beside the backups it would stop.
 */
function StoragePanel({ storage, timeZone }: { storage: StorageReport; timeZone: string }) {
  const { database, systemDisk, backblaze, backupDrive } = storage;
  const growth = database.growth;

  const diskBadge =
    systemDisk === null
      ? { className: 'badge is-warn', text: 'Not measured' }
      : systemDisk.low
        ? { className: 'badge is-critical', text: 'Nearly full' }
        : systemDisk.stale
          ? { className: 'badge is-warn', text: 'Not measured lately' }
          : { className: 'badge is-good', text: 'Room to spare' };

  return (
    <section aria-labelledby="storage-heading">
      <div className="panel">
        <div className="panel-head">
          <h2 id="storage-heading">Storage</h2>
          <span className="small muted">How much space the books and their backups take</span>
        </div>
        <div className="panel-body">
          <dl className="detail-list">
            <div className="detail-row">
              <dt>Database</dt>
              <dd>
                <p>
                  {formatBytes(database.bytes)}
                  {growth === null
                    ? '.'
                    : `, growing about ${formatBytes(growth.perMonthBytes)} a month.`}
                </p>
                <p className="muted small">
                  {growth === null
                    ? 'Growth shows once the daily measurements cover a week.'
                    : `Measured over the last ${Math.round(growth.spanDays)} days. Most of it is the audit trail, which keeps every change.`}
                </p>
              </dd>
            </div>

            <div className="detail-row">
              <dt>
                This machine&rsquo;s disk{' '}
                <span className={diskBadge.className}>{diskBadge.text}</span>
              </dt>
              <dd>
                {systemDisk === null ? (
                  <p>
                    Not measured yet. The daily storage check records it; see ops/BACKUP.md,
                    &ldquo;Schedule&rdquo;.
                  </p>
                ) : (
                  <>
                    <p>
                      {formatBytes(systemDisk.freeBytes)} free of{' '}
                      {formatBytes(systemDisk.totalBytes)} (
                      {percentUsed(systemDisk.totalBytes, systemDisk.freeBytes)}% used).
                      {/* Hidden when nearly full: the next restore test can run
                          out of room long before the database's growth would. */}
                      {storage.monthsOfRoom !== null && !systemDisk.low
                        ? ` ${formatRoom(storage.monthsOfRoom)} of room at the database’s current rate.`
                        : ''}
                    </p>
                    <p className="muted small">
                      {systemDisk.low
                        ? 'Under 15% free, or too little room for the weekly restore test’s copy of the database. The owner is emailed daily until there is room. '
                        : systemDisk.stale
                          ? 'The daily storage check has not reported for over two days. '
                          : ''}
                      Measured {shopTime(systemDisk.measuredAt, timeZone)}
                    </p>
                  </>
                )}
              </dd>
            </div>

            <div className="detail-row">
              <dt>Backblaze B2</dt>
              <dd>
                {backblaze === null ? (
                  <p>Measured after each weekly backup. None has been measured yet.</p>
                ) : (
                  <>
                    <p>
                      {formatBytes(backblaze.usedBytes)} stored: every weekly backup and every
                      change since the first.
                    </p>
                    <p className="muted small">
                      Measured after the backup of {shopTime(backblaze.measuredAt, timeZone)}
                    </p>
                  </>
                )}
              </dd>
            </div>

            <div className="detail-row">
              <dt>
                Backup drive
                {backupDrive?.low ? (
                  <>
                    {' '}
                    <span className="badge is-critical">Nearly full</span>
                  </>
                ) : null}
              </dt>
              <dd>
                {backupDrive === null ? (
                  <p>Measured each time a snapshot is taken. None has been measured yet.</p>
                ) : (
                  <>
                    <p>
                      {formatBytes(backupDrive.usedBytes)} of snapshots;{' '}
                      {formatBytes(backupDrive.freeBytes)} free of{' '}
                      {formatBytes(backupDrive.totalBytes)} (
                      {percentUsed(backupDrive.totalBytes, backupDrive.freeBytes)}% used).
                    </p>
                    <p className="muted small">
                      {backupDrive.low
                        ? 'Replace it with a larger drive before the next snapshot, and keep this one. '
                        : ''}
                      Measured when it was last plugged in,{' '}
                      {shopTime(backupDrive.measuredAt, timeZone)}
                    </p>
                  </>
                )}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}
