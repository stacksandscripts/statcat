import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The backup drive's script, run for real.
 *
 * These are the decisions snapshot.sh makes before it touches the database, so
 * they run anywhere, CI included. The part that needs a database — dumping,
 * restoring into a throwaway container, comparing the figures — was run against
 * the development stack when it was written, and is re-proved on the install machine
 * every time the drive is plugged in.
 */

let drive: string;

beforeEach(() => {
  drive = mkdtempSync(join(tmpdir(), 'statcat-drive-'));
});

afterEach(() => {
  rmSync(drive, { recursive: true, force: true });
});

function snapshot(env: Record<string, string> = {}) {
  return spawnSync('bash', ['ops/backup/snapshot.sh', drive], {
    encoding: 'utf8',
    // No docker compose file to find, so a script that got as far as the
    // database would fail loudly rather than touch anything.
    env: {
      ...process.env,
      COMPOSE_FILE: '/nonexistent/compose.yaml',
      STATCAT_DB_WAIT_SECONDS: '0',
      ...env,
    },
  });
}

describe('a drive that is not actually mounted', () => {
  it('is refused, and nothing is written to it', () => {
    // An unplugged drive leaves its mount point as an empty folder on the
    // install machine's own disk. A snapshot written there would report success while
    // sitting beside the database it is meant to outlive.
    const result = snapshot();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/is not a mounted drive, so nothing was written/);
    expect(readdirSync(drive)).toEqual([]);
  });
});

describe('plugging the drive in twice on one day', () => {
  it('takes one snapshot, not two', () => {
    mkdirSync(join(drive, 'statcat'));
    writeFileSync(join(drive, 'statcat', 'statcat-20260924T100000Z.dump.enc'), 'earlier today');

    const result = snapshot({ STATCAT_SNAPSHOT_UNMOUNTED_OK: '1' });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/already has a snapshot from the last 24 hours/);
    expect(readdirSync(join(drive, 'statcat'))).toEqual(['statcat-20260924T100000Z.dump.enc']);
  });

  it('does take one when the last is older than a day', () => {
    mkdirSync(join(drive, 'statcat'));
    const old = join(drive, 'statcat', 'statcat-20260917T100000Z.dump.enc');
    writeFileSync(old, 'last week');
    const lastWeek = new Date(Date.now() - 7 * 24 * 3_600_000);
    utimesSync(old, lastWeek, lastWeek);

    // It gets past the check and on to the database, which this environment
    // deliberately does not have.
    const result = snapshot({ STATCAT_SNAPSHOT_UNMOUNTED_OK: '1' });
    expect(result.stdout).not.toMatch(/already has a snapshot/);
    expect(result.status).not.toBe(0);
  });

  it('does not count a snapshot that never finished', () => {
    // A .partial file is one that failed its restore check; it is not a backup.
    mkdirSync(join(drive, 'statcat'));
    writeFileSync(join(drive, 'statcat', 'statcat-20260924T100000Z.dump.enc.partial'), 'failed');

    const result = snapshot({ STATCAT_SNAPSHOT_UNMOUNTED_OK: '1' });
    expect(result.stdout).not.toMatch(/already has a snapshot/);
  });
});

describe('notify.sh', () => {
  it('never fails the job that called it, even with no mail configured', () => {
    // It often runs because something already went wrong, and failing here
    // would only obscure that.
    const result = spawnSync('sh', ['ops/backup/notify.sh', 'Test subject'], {
      input: 'body',
      encoding: 'utf8',
      env: { ...process.env, MSMTP_CONFIG: join(drive, 'missing.conf') },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/cannot send "Test subject"/);
  });
});
