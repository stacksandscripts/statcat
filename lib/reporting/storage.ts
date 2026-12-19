/**
 * How much space the install uses, as the Backups page reports it.
 *
 * Read from storage_samples, which only the ops scripts on the install machine
 * write (see drizzle/0040_storage_samples.sql), plus the database's own size,
 * which the app can read live. A full disk stops the database, and with it
 * every backup, without any job failing first; this is what makes that
 * visible before it happens.
 *
 * Measurements are judged against the clock, like backups: a daily measurement
 * that stopped arriving says so rather than showing an old figure as current.
 */
import { getPool } from '@/lib/db/client';

/** The daily check runs every day; two days without one means it stopped. */
export const SAMPLE_STALE_AFTER_HOURS = 48;

/** Growth is shown only once the measurements span at least this long. */
export const MIN_GROWTH_SPAN_DAYS = 7;

/** How far back growth is measured from, when the history allows. */
export const GROWTH_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;
const MONTH_DAYS = 365.25 / 12;

export interface DiskReading {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  /** Nearly full, by storage_low in the database (the email's rule too). */
  low: boolean;
  measuredAt: Date;
  hoursSince: number;
}

export interface Growth {
  /** Bytes added per month, at the rate over the measured span. */
  perMonthBytes: number;
  /** Days between the two measurements the rate is taken from. */
  spanDays: number;
}

export interface StorageReport {
  database: {
    /** The size now, read live. Null only if the database would not say. */
    bytes: number | null;
    growth: Growth | null;
  };
  systemDisk: (DiskReading & { stale: boolean }) | null;
  /** Months until the system disk fills at the database's rate, if it grows. */
  monthsOfRoom: number | null;
  backblaze: { usedBytes: number; measuredAt: Date } | null;
  backupDrive: (DiskReading & { snapshotBytes: number }) | null;
}

export interface Sample {
  takenAt: Date;
  usedBytes: number;
}

/**
 * The rate of growth between the latest sample and the one nearest to
 * GROWTH_WINDOW_DAYS before it. Null until the samples span a week, because
 * a day or two of entries says little about a month. Shrinking (after a
 * restore onto a fresh volume, say) is reported as no growth, not as negative
 * room.
 */
export function growthOf(samples: Sample[]): Growth | null {
  if (samples.length < 2) return null;
  const sorted = [...samples].sort((a, b) => a.takenAt.getTime() - b.takenAt.getTime());
  const latest = sorted[sorted.length - 1]!;
  const target = latest.takenAt.getTime() - GROWTH_WINDOW_DAYS * DAY_MS;
  // The earlier sample nearest the target, so daily samples a few seconds
  // either side of it make no difference.
  let from = sorted[0]!;
  for (const sample of sorted.slice(0, -1)) {
    if (Math.abs(sample.takenAt.getTime() - target) < Math.abs(from.takenAt.getTime() - target)) {
      from = sample;
    }
  }
  const spanDays = (latest.takenAt.getTime() - from.takenAt.getTime()) / DAY_MS;
  if (spanDays < MIN_GROWTH_SPAN_DAYS) return null;
  const grown = Math.max(0, latest.usedBytes - from.usedBytes);
  return { perMonthBytes: Math.round((grown / spanDays) * MONTH_DAYS), spanDays };
}

/**
 * Months until `freeBytes` is used up at `perMonthBytes`. Null when nothing is
 * growing, so the page says nothing rather than "forever".
 */
export function monthsOfRoom(freeBytes: number, perMonthBytes: number): number | null {
  if (perMonthBytes <= 0) return null;
  return freeBytes / perMonthBytes;
}

/** Bytes in the units people read, for the page and the emails alike. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** "About 3 years", "About 8 months", "Under a month". */
export function formatRoom(months: number): string {
  if (months < 1) return 'Under a month';
  if (months < 24) {
    const whole = Math.floor(months);
    return `About ${whole} month${whole === 1 ? '' : 's'}`;
  }
  if (months >= 120) return 'More than 10 years';
  return `About ${Math.floor(months / 12)} years`;
}

interface DiskRow {
  takenAt: Date;
  usedBytes: number;
  totalBytes: number;
  freeBytes: number;
  low: boolean;
}

function reading(row: DiskRow, now: number): DiskReading {
  return {
    totalBytes: row.totalBytes,
    freeBytes: row.freeBytes,
    usedBytes: row.usedBytes,
    low: row.low,
    measuredAt: row.takenAt,
    hoursSince: Math.max(0, Math.floor((now - row.takenAt.getTime()) / 3_600_000)),
  };
}

export async function getStorageReport(): Promise<StorageReport> {
  const pool = getPool();
  const now = Date.now();

  const [size, history, disk, backblaze, drive] = await Promise.all([
    pool.query<{ bytes: number }>(`SELECT pg_database_size(current_database()) AS bytes`),
    // Enough history for the growth window and a little before it.
    pool.query<Sample>(
      `SELECT taken_at AS "takenAt", used_bytes AS "usedBytes"
       FROM storage_samples
       WHERE place = 'database'
         AND taken_at >= now() - make_interval(days => $1)
       ORDER BY taken_at`,
      [GROWTH_WINDOW_DAYS + 7],
    ),
    // The restore test needs room for a whole copy of the database, which is
    // why the database's size is what the system disk is checked against.
    pool.query<DiskRow>(
      `SELECT s.taken_at AS "takenAt", s.used_bytes AS "usedBytes",
              s.total_bytes AS "totalBytes", s.free_bytes AS "freeBytes",
              storage_low(s.total_bytes, s.free_bytes, pg_database_size(current_database())) AS low
       FROM storage_samples s
       WHERE s.place = 'system_disk'
       ORDER BY s.taken_at DESC, s.id DESC
       LIMIT 1`,
    ),
    pool.query<{ takenAt: Date; usedBytes: number }>(
      `SELECT taken_at AS "takenAt", used_bytes AS "usedBytes"
       FROM storage_samples
       WHERE place = 'backblaze'
       ORDER BY taken_at DESC, id DESC
       LIMIT 1`,
    ),
    // The drive needs room for the next snapshot, which will be about the
    // size of the last one.
    pool.query<DiskRow & { snapshotBytes: number }>(
      `SELECT s.taken_at AS "takenAt", s.used_bytes AS "usedBytes",
              s.total_bytes AS "totalBytes", s.free_bytes AS "freeBytes",
              coalesce(last.size_bytes, 0) AS "snapshotBytes",
              storage_low(s.total_bytes, s.free_bytes, coalesce(last.size_bytes, 0)) AS low
       FROM storage_samples s
       LEFT JOIN LATERAL (
         SELECT size_bytes FROM backup_runs
         WHERE repo = 1 AND kind = 'snapshot' AND status = 'succeeded'
         ORDER BY finished_at DESC LIMIT 1
       ) last ON true
       WHERE s.place = 'backup_drive'
       ORDER BY s.taken_at DESC, s.id DESC
       LIMIT 1`,
    ),
  ]);

  const growth = growthOf(history.rows);
  const diskRow = disk.rows[0];
  const systemDisk = diskRow
    ? {
        ...reading(diskRow, now),
        stale: now - diskRow.takenAt.getTime() >= SAMPLE_STALE_AFTER_HOURS * 3_600_000,
      }
    : null;
  const driveRow = drive.rows[0];

  return {
    database: { bytes: size.rows[0]?.bytes ?? null, growth },
    systemDisk,
    monthsOfRoom:
      systemDisk && growth ? monthsOfRoom(systemDisk.freeBytes, growth.perMonthBytes) : null,
    backblaze: backblaze.rows[0]
      ? { usedBytes: backblaze.rows[0].usedBytes, measuredAt: backblaze.rows[0].takenAt }
      : null,
    backupDrive: driveRow
      ? { ...reading(driveRow, now), snapshotBytes: driveRow.snapshotBytes }
      : null,
  };
}
