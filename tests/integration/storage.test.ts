import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { getStorageReport } from '@/lib/reporting/storage';
import { closeDatabase } from '@/lib/db/client';

/**
 * How much space the install uses (migration 0040), as the ops scripts record
 * it and the Backups page reads it.
 *
 * The scripts are run for real, with `docker`, `df` and `msmtp` replaced by
 * the stand-ins in tests/fixtures/ops-shims: psql reaches this test database
 * instead of a container, df reports a disk of the test's choosing, and mail
 * is kept in a file instead of sent. Sizes are invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const SHIMS = resolve('tests/fixtures/ops-shims');
const GIB = 1024 ** 3;

let owner: Pool;
let app: Pool;
const runIds: number[] = [];

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
});

beforeEach(async () => {
  await owner.query('DELETE FROM storage_samples');
});

afterAll(async () => {
  await owner.query('DELETE FROM storage_samples');
  if (runIds.length > 0) {
    await owner.query('DELETE FROM backup_runs WHERE id = ANY($1::bigint[])', [runIds]);
  }
  await owner.end();
  await app.end();
  await closeDatabase();
});

async function sample(
  place: string,
  usedBytes: number,
  daysAgo: number,
  disk?: { total: number; free: number },
) {
  await owner.query(
    `INSERT INTO storage_samples (place, used_bytes, total_bytes, free_bytes, taken_at)
     VALUES ($1, $2, $3, $4, now() - make_interval(secs => $5 * 86400))`,
    [place, usedBytes, disk?.total ?? null, disk?.free ?? null, daysAgo],
  );
}

describe('storage_samples', () => {
  it('can be read by the application but never written by it', async () => {
    // The app must not be able to report room that is not there.
    const { rows } = await owner.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee='statcat_app' AND table_name='storage_samples'
       ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(['SELECT']);
    await expect(
      app.query(`INSERT INTO storage_samples (place, used_bytes) VALUES ('database', 1)`),
    ).rejects.toThrow(/permission denied/);
  });

  it('refuses a place it does not know, and a disk without its size', async () => {
    const insert = (place: string, used: number, total: number | null, free: number | null) =>
      owner.query(
        `INSERT INTO storage_samples (place, used_bytes, total_bytes, free_bytes)
         VALUES ($1, $2, $3, $4)`,
        [place, used, total, free],
      );
    await expect(insert('attic', 1, null, null)).rejects.toThrow(/storage_samples_place_valid/);
    await expect(insert('system_disk', 1, null, null)).rejects.toThrow(
      /storage_samples_disk_has_capacity/,
    );
    await expect(insert('database', 1, 10, 5)).rejects.toThrow(/storage_samples_disk_has_capacity/);
    await expect(insert('system_disk', 1, 10, 11)).rejects.toThrow(/storage_samples_bytes_valid/);
    await expect(insert('database', -1, null, null)).rejects.toThrow(/storage_samples_bytes_valid/);
  });
});

describe('storage_low', () => {
  const low = async (total: number, free: number, needed: number) =>
    (
      await app.query<{ low: boolean }>('SELECT storage_low($1, $2, $3) AS low', [
        total,
        free,
        needed,
      ])
    ).rows[0]!.low;

  it('is nearly full under 15% free', async () => {
    expect(await low(1000 * GIB, 140 * GIB, 1 * GIB)).toBe(true);
    expect(await low(1000 * GIB, 160 * GIB, 1 * GIB)).toBe(false);
  });

  it('is nearly full when the next job would leave under 5 GiB', async () => {
    // A 100 GiB database leaves a 1 TB disk with 40% free short of room for
    // the restore test's whole copy plus a margin.
    expect(await low(1000 * GIB, 104 * GIB, 100 * GIB)).toBe(true);
    expect(await low(1000 * GIB, 400 * GIB, 100 * GIB)).toBe(false);
  });
});

describe('getStorageReport', () => {
  it('reports the live database size even before anything has been measured', async () => {
    const report = await getStorageReport();
    expect(report.database.bytes).toBeGreaterThan(0);
    expect(report.database.growth).toBeNull();
    expect(report.systemDisk).toBeNull();
    expect(report.backblaze).toBeNull();
    expect(report.backupDrive).toBeNull();
    expect(report.monthsOfRoom).toBeNull();
  });

  it('measures growth over the last month and the room it leaves', async () => {
    await sample('database', 100 * 1024 ** 2, 30);
    await sample('database', 110 * 1024 ** 2, 15);
    await sample('database', 130 * 1024 ** 2, 0);
    await sample('system_disk', 40 * GIB, 0, { total: 100 * GIB, free: 60 * GIB });

    const report = await getStorageReport();
    expect(report.database.growth!.spanDays).toBeCloseTo(30, 0);
    // 30 MiB over 30 days is about 30.4 MiB a month.
    expect(report.database.growth!.perMonthBytes / 1024 ** 2).toBeCloseTo(30.4, 0);
    expect(report.systemDisk).toMatchObject({ freeBytes: 60 * GIB, low: false, stale: false });
    expect(report.monthsOfRoom).toBeGreaterThan(1000);
  });

  it('marks a nearly full disk, and a measurement that stopped arriving', async () => {
    await sample('system_disk', 95 * GIB, 3, { total: 100 * GIB, free: 5 * GIB });
    const report = await getStorageReport();
    expect(report.systemDisk).toMatchObject({ low: true, stale: true });
  });

  it('reads the latest Backblaze and backup drive measurements', async () => {
    await sample('backblaze', 1 * GIB, 7);
    await sample('backblaze', 2 * GIB, 0);
    await sample('backup_drive', 3 * GIB, 1, { total: 200 * GIB, free: 190 * GIB });
    const report = await getStorageReport();
    expect(report.backblaze!.usedBytes).toBe(2 * GIB);
    expect(report.backupDrive).toMatchObject({
      usedBytes: 3 * GIB,
      freeBytes: 190 * GIB,
      low: false,
    });
  });
});

/** Runs an ops script with the stand-ins first on PATH. */
function runScript(script: string, args: string[], env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-storage-'));
  const mail = join(dir, 'mail.txt');
  writeFileSync(join(dir, 'msmtp.conf'), '# stand-in\n');
  writeFileSync(join(dir, 'alert-email'), 'owner@example.test\n');
  const result = spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${SHIMS}:/usr/bin:/bin`,
      SHIM_DATABASE_URL: OWNER_URL,
      SHIM_DOCKER_ROOT: dir,
      SHIM_MAIL_OUT: mail,
      MSMTP_CONFIG: join(dir, 'msmtp.conf'),
      ...env,
    } as unknown as NodeJS.ProcessEnv,
  });
  return { ...result, mail: existsSync(mail) ? readFileSync(mail, 'utf8') : null };
}

describe('ops/backup/storage.sh', () => {
  it('records the database and the disk, and stays quiet while there is room', async () => {
    const result = runScript('ops/backup/storage.sh', [], {
      SHIM_DF_LINE: `${100 * GIB} ${40 * GIB} ${60 * GIB}`,
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.mail).toBeNull();

    const { rows } = await owner.query<{
      place: string;
      used_bytes: number;
      total_bytes: number | null;
      free_bytes: number | null;
    }>(`SELECT place, used_bytes, total_bytes, free_bytes FROM storage_samples ORDER BY place`);
    expect(rows.map((r) => r.place)).toEqual(['database', 'system_disk']);
    expect(rows[0]!.used_bytes).toBeGreaterThan(0);
    expect(rows[1]).toMatchObject({
      used_bytes: 40 * GIB,
      total_bytes: 100 * GIB,
      free_bytes: 60 * GIB,
    });
  });

  it('emails the owner when the disk is nearly full', () => {
    const result = runScript('ops/backup/storage.sh', [], {
      SHIM_DF_LINE: `${100 * GIB} ${96 * GIB} ${4 * GIB}`,
    });
    expect(result.status).toBe(0);
    expect(result.mail).toMatch(/^Subject: \[Statcat\] Disk nearly full/m);
    expect(result.mail).toMatch(/When the disk is nearly full/);
  });

  it('refuses a disk size it cannot read rather than recording nonsense', async () => {
    const result = runScript('ops/backup/storage.sh', [], { SHIM_DF_LINE: '38G 1G 37G' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/could not read the size/);
    const { rows } = await owner.query('SELECT 1 FROM storage_samples');
    expect(rows).toHaveLength(0);
  });
});

describe('ops/backup/backup.sh', () => {
  it('records what the backup added and everything Backblaze holds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'statcat-pgbackrest-'));
    const info = join(dir, 'info.json');
    const listing = join(dir, 'repo-ls.json');
    // The shape pgBackRest prints for --output=json; the sizes are invented.
    writeFileSync(
      info,
      JSON.stringify([
        {
          backup: [
            {
              label: '20261207-000000F',
              info: {
                delta: 52_000_000,
                repository: { delta: 7_000_000, size: 7_000_000 },
                size: 52_000_000,
              },
            },
          ],
        },
      ]),
    );
    writeFileSync(
      listing,
      JSON.stringify({
        '.': { type: 'path' },
        'archive/statcat/18-1/a.zst': { type: 'file', size: 1_000_000, time: 1 },
        'archive/statcat/18-1/b.zst': { type: 'file', size: 2_000_000, time: 2 },
        'backup/statcat/20261207-000000F/bundle/1': { type: 'file', size: 7_000_000, time: 3 },
      }),
    );

    const result = runScript('ops/backup/backup.sh', ['full'], {
      SHIM_BACKUP_LABEL: '20261207-000000F',
      SHIM_INFO_JSON: info,
      SHIM_REPO_LS_JSON: listing,
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const run = await owner.query<{ id: number; status: string; size_bytes: number | null }>(
      `SELECT id, status, size_bytes FROM backup_runs WHERE repo = 2 ORDER BY id DESC LIMIT 1`,
    );
    runIds.push(run.rows[0]!.id);
    expect(run.rows[0]).toMatchObject({ status: 'succeeded', size_bytes: 7_000_000 });

    const stored = await owner.query<{ used_bytes: number }>(
      `SELECT used_bytes FROM storage_samples WHERE place = 'backblaze'`,
    );
    expect(stored.rows.map((r) => r.used_bytes)).toEqual([10_000_000]);
  });

  it('still records a good backup as good when it cannot be measured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'statcat-pgbackrest-'));
    const empty = join(dir, 'empty.json');
    writeFileSync(empty, '');
    const result = runScript('ops/backup/backup.sh', ['full'], {
      SHIM_BACKUP_LABEL: '20261214-000000F',
      SHIM_INFO_JSON: empty,
      SHIM_REPO_LS_JSON: empty,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/could not measure what Backblaze holds/);
    const run = await owner.query<{ id: number; status: string; size_bytes: number | null }>(
      `SELECT id, status, size_bytes FROM backup_runs WHERE repo = 2 ORDER BY id DESC LIMIT 1`,
    );
    runIds.push(run.rows[0]!.id);
    expect(run.rows[0]).toMatchObject({ status: 'succeeded', size_bytes: null });
    const stored = await owner.query(`SELECT 1 FROM storage_samples WHERE place = 'backblaze'`);
    expect(stored.rows).toHaveLength(0);
  });
});
