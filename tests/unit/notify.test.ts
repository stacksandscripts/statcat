import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Backup mail goes to the owner of the install it runs on.
 *
 * notify.sh used to fall back to one fixed address written in the script.
 * Each install now names its own recipient in ops/mail/alert-email, beside
 * the mail credentials and ignored by Git, and nothing is sent without one.
 */

/** Runs notify.sh with mail settings in `dir`, which holds no msmtp.conf. */
function notify(dir: string) {
  const env = { PATH: '/usr/bin:/bin', MSMTP_CONFIG: join(dir, 'msmtp.conf') };
  return spawnSync('sh', ['ops/backup/notify.sh', 'Subject'], {
    input: 'body',
    encoding: 'utf8',
    env: env as unknown as NodeJS.ProcessEnv,
  });
}

describe('notify.sh', () => {
  it('writes no email address into the script', () => {
    expect(readFileSync('ops/backup/notify.sh', 'utf8')).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });

  it('sends nothing, and says why, when the install names no recipient', () => {
    const result = notify(mkdtempSync(join(tmpdir(), 'statcat-notify-')));
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/no recipient/);
  });

  it('reads the recipient from alert-email beside the mail settings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'statcat-notify-'));
    writeFileSync(join(dir, 'alert-email'), 'owner@example.test\n');
    const result = notify(dir);
    expect(result.status).toBe(0);
    // Past the recipient check: it stops at the missing mail settings instead.
    expect(result.stderr).not.toMatch(/no recipient/);
    expect(result.stderr).toMatch(/msmtp\.conf is missing/);
  });
});
