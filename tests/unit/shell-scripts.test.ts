import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Every shell script in the repository parses.
 *
 * The backup scripts run unattended from systemd, so nothing exercises them
 * until the timer fires. Moving the figures query into figures.sh left the
 * body of the old definition behind in restore-test.sh, and the weekly
 * restore test died on line 41 with a syntax error before doing anything. The
 * test guarding that move checked only that the definition's first line was
 * gone, which is exactly what the broken edit did.
 *
 * Each script is checked with the interpreter its shebang names (`sh -n`
 * reads without running), so a bash-only script is not judged by dash.
 * A sourced file with no shebang is checked as sh, as the scripts source it.
 */

const scripts = execFileSync('git', ['ls-files', '*.sh'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

function interpreterOf(file: string): string {
  const first = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
  if (!first.startsWith('#!')) return '/bin/sh';
  const [program, argument] = first.slice(2).trim().split(/\s+/);
  // `#!/usr/bin/env bash` names bash, not env.
  return program!.endsWith('/env') && argument ? argument : program!;
}

describe('shell scripts', () => {
  it('include the backup scripts systemd runs', () => {
    expect(scripts).toContain('ops/backup/restore-test.sh');
    expect(scripts).toContain('ops/backup/backup.sh');
  });

  it.each(scripts)('%s parses', (file) => {
    const result = spawnSync(interpreterOf(file), ['-n', file], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

/**
 * `head -n 1` exits after one line. When more output follows, the writer
 * fails on the closed pipe: `docker compose exec` exits 255. snapshot.sh runs
 * under pipefail, so its very first query (an INSERT … RETURNING, where psql
 * also prints the command tag) killed the snapshot whenever the tag came
 * after head had gone. CI's backup and restore drill failed on it.
 */
describe('a query piped from docker compose exec', () => {
  it.each(scripts)('%s never cuts it short with head', (file) => {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (/^\s*#/.test(line)) continue;
      expect(line, line).not.toMatch(/(\$COMPOSE|docker compose) exec[^|]*\|\s*head\b/);
    }
  });
});
