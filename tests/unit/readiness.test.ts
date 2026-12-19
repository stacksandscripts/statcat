import { describe, expect, it } from 'vitest';
import { evaluateReadiness, readinessBody } from '@/lib/health/readiness';
import type { BackupHealth } from '@/lib/reporting/backups';

/**
 * Readiness rules, with no database involved.
 *
 * The rule that matters most is the negative one: nothing about a backup may
 * make the service report itself unavailable. A readiness probe that fails on a
 * stale backup would have the container restarted for a fault restarting cannot
 * fix, and would take the shop's figures away while it tried — which is the
 * exact reason this endpoint is separate from the liveness one.
 */

const ok = { label: 'Backup drive', health: 'ok' as BackupHealth, hoursSinceSuccess: 3 };

describe('evaluateReadiness', () => {
  it('is ready when the database answers and backups are current', () => {
    const result = evaluateReadiness({ databaseReachable: true, backups: [ok] });
    expect(result.state).toBe('ready');
    expect(result.checks.every((check) => check.state === 'ok')).toBe(true);
  });

  it('is unavailable only when the database cannot be reached', () => {
    const result = evaluateReadiness({ databaseReachable: false, backups: [] });
    expect(result.state).toBe('unavailable');
    expect(result.checks[0]).toMatchObject({ name: 'database', state: 'fail' });
  });

  it.each<BackupHealth>(['stale', 'overdue', 'failing', 'never'])(
    'degrades but stays serving when a backup is %s',
    (health) => {
      const result = evaluateReadiness({
        databaseReachable: true,
        backups: [
          { label: 'Backblaze B2', health, hoursSinceSuccess: health === 'never' ? null : 400 },
        ],
      });
      // Degraded, never unavailable. This is the assertion that stops a stale
      // backup from restarting the container.
      expect(result.state).toBe('degraded');
      expect(result.checks.some((check) => check.state === 'fail')).toBe(false);
    },
  );

  it('reports every repository separately, so one good copy does not hide a bad one', () => {
    const result = evaluateReadiness({
      databaseReachable: true,
      backups: [ok, { label: 'Backblaze B2', health: 'never', hoursSinceSuccess: null }],
    });
    expect(result.state).toBe('degraded');
    expect(result.checks.map((check) => check.name)).toEqual([
      'database',
      'backup:Backup drive',
      'backup:Backblaze B2',
    ]);
  });

  it('says how long it has been rather than only that it is late', () => {
    const result = evaluateReadiness({
      databaseReachable: true,
      backups: [{ label: 'Backup drive', health: 'overdue', hoursSinceSuccess: 512 }],
    });
    expect(result.checks[1]!.detail).toContain('512h');
  });

  it('says so plainly when a backup has never succeeded', () => {
    // Distinct from "late": there is no copy at all, and the message should not
    // imply there is an old one.
    const result = evaluateReadiness({
      databaseReachable: true,
      backups: [{ label: 'Backup drive', health: 'never', hoursSinceSuccess: null }],
    });
    expect(result.checks[1]!.detail).toMatch(/no successful backup on record/);
  });

  it('degrades when backup status cannot be read at all', () => {
    // Second review. An unreadable backup status left only the database check,
    // so the probe said "ready" exactly when it could not tell whether backups
    // were running. Unknown is a warning, not an all-clear.
    const result = evaluateReadiness({ databaseReachable: true, backups: null });
    expect(result.state).toBe('degraded');
    expect(result.checks).toContainEqual({
      name: 'backups',
      state: 'warn',
      detail: 'backup status unavailable',
    });
  });

  it('is ready when the database answers and no repository is configured', () => {
    // Nothing to report is not the same as something wrong.
    expect(evaluateReadiness({ databaseReachable: true, backups: [] }).state).toBe('ready');
  });
});

describe('readinessBody', () => {
  const readiness = evaluateReadiness({ databaseReachable: true, backups: [ok] });
  const now = new Date('2026-12-05T00:00:00Z');

  it('gives an anonymous caller the verdict alone, nothing about the backups', () => {
    const body = readinessBody(readiness, false, now);
    expect(body).toEqual({ status: 'ready', time: '2026-12-05T00:00:00.000Z' });
    expect(JSON.stringify(body)).not.toMatch(/backup|database|\dh ago/i);
  });

  it('gives the checks to someone who may read the Backups page', () => {
    const body = readinessBody(readiness, true, now);
    expect(body).toMatchObject({ status: 'ready', service: 'statcat' });
    expect(body.checks).toEqual(readiness.checks);
  });
});

describe('evaluateReadiness and the disk', () => {
  const ok = { label: 'Backup drive', health: 'ok' as BackupHealth, hoursSinceSuccess: 3 };

  it('degrades, and stays serving, when the disk is nearly full', () => {
    // A full disk stops the database; nearly full is the warning before it.
    const result = evaluateReadiness({
      databaseReachable: true,
      backups: [ok],
      disk: { low: true, freeBytes: 1024 },
    });
    expect(result.state).toBe('degraded');
    expect(result.checks).toContainEqual(expect.objectContaining({ name: 'disk', state: 'warn' }));
  });

  it('stays ready while the disk has room, and adds no check before it is measured', () => {
    const roomy = evaluateReadiness({
      databaseReachable: true,
      backups: [ok],
      disk: { low: false, freeBytes: 1024 ** 4 },
    });
    expect(roomy.state).toBe('ready');
    const unmeasured = evaluateReadiness({ databaseReachable: true, backups: [ok], disk: null });
    expect(unmeasured.checks.map((check) => check.name)).not.toContain('disk');
  });
});
