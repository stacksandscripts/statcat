import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

/**
 * ops/update, the one command that moves an install to a newer release.
 *
 * Its whole run needs Docker and /opt/statcat, so CI's update job proves it
 * end to end: a broken release rolls back with the data intact, then a good
 * one goes through. These tests keep the order of its steps, which is what
 * makes it safe: nothing changes until the release is verified and its images
 * are pulled, a backup comes before any migration, and an automatic rollback
 * happens only when no migration was applied.
 */

const SCRIPT = resolve('ops/update');
const text = readFileSync(SCRIPT, 'utf8');
const at = (needle: string) => {
  const index = text.indexOf(needle);
  expect(index, needle).toBeGreaterThan(-1);
  return index;
};

function run(args: string[]) {
  return spawnSync(SCRIPT, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

describe('ops/update', () => {
  it('is committed and executable, and explains itself', () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
    const { status, stdout } = run(['--help']);
    expect(status).toBe(0);
    expect(stdout).toMatch(/ops\/update v1\.2\.3/);
    expect(stdout).not.toMatch(/whole script is one block/);
  });

  it('refuses a target that is not a release tag, and a checkout outside /opt/statcat', () => {
    expect(run(['main']).stderr).toMatch(/not a release tag/);
    expect(run(['v1.2.3']).stderr).toMatch(/run this from \/opt\/statcat/);
    expect(run([]).status).toBe(64);
  });

  it('is read whole before it runs, because it replaces its own file', () => {
    const lines = text.split('\n');
    const open = lines.indexOf('{');
    expect(open).toBeGreaterThan(-1);
    expect(lines.slice(0, open).every((line) => line === '' || line.startsWith('#'))).toBe(true);
    expect(text.trimEnd().endsWith('\n}')).toBe(true);
  });

  it('verifies and pulls before anything changes, and backs up before migrating', () => {
    const verify = at('ops/verify-release "$BUNDLE_REPO:$target" "$new"');
    const pull = at('docker pull -q');
    const backup = at('sudo systemctl start statcat-backup.service');
    const keep = at('copy_release . "$PREVIOUS"');
    const put = at('put_release "$new"');
    const migrate = at('ops/statcat-tool npx drizzle-kit migrate');
    expect(verify).toBeLessThan(pull);
    expect(pull).toBeLessThan(backup);
    expect(backup).toBeLessThan(keep);
    expect(keep).toBeLessThan(put);
    expect(put).toBeLessThan(migrate);
  });

  it('refuses downgrades and an unchanged version unless told', () => {
    expect(text).toContain('sort -V');
    expect(text).toMatch(/--allow-downgrade/);
    expect(text).toMatch(/this install already runs \$current/);
  });

  it('rolls back on its own only when no migration was applied', () => {
    const compare = at('if [ "$applied_after" != "$applied_before" ]; then');
    const rollback = at('put_release "$PREVIOUS"');
    expect(compare).toBeLessThan(rollback);
    const refusal = text.slice(compare, rollback);
    expect(refusal).toMatch(/nothing was rolled back/);
    expect(refusal).toMatch(/BACKUP\.md, section 8/);
  });

  it('says so, and rolls nothing back, when the migrations cannot be counted afterwards', () => {
    // An unreadable count is not a different count. It used to be taken for
    // one, so a database that was merely down was reported as migrated.
    const unknown = at('if ! [[ $applied_after =~ ^[0-9]+$ ]]; then');
    const compare = at('if [ "$applied_after" != "$applied_before" ]; then');
    const rollback = at('put_release "$PREVIOUS"');
    expect(unknown).toBeLessThan(compare);
    const refusal = text.slice(unknown, compare);
    expect(refusal).toMatch(/could not be counted/);
    expect(refusal).toMatch(/nothing was\s+rolled back/);
    expect(refusal).toMatch(/\bfail "/);
    expect(refusal).not.toMatch(/applied migrations and then failed/);
    expect(compare).toBeLessThan(rollback);
    expect(readFileSync('docs/RUNBOOK.md', 'utf8')).toMatch(/When it could not tell/);
  });

  it('can stop with the release ready and nothing changed, before the backup', () => {
    const stop = at('if [ "$download_only" -eq 1 ]; then');
    expect(at('docker pull -q')).toBeLessThan(stop);
    expect(stop).toBeLessThan(at('sudo systemctl start statcat-backup.service'));
  });

  it('refuses to run beside another update', () => {
    expect(at('flock -n 9 || fail')).toBeLessThan(at('rm -rf "$new"'));
  });

  it('tells its caller a rollback from a failure someone has to look at', () => {
    // ops/updater turns these into what the owner reads in Settings. The trap
    // is set before anything is put in place, so no way out after that says
    // "nothing changed" (1).
    const trap = text.slice(at("trap 'status=$?"), at('if apply; then'));
    expect(trap).toContain('0 | 10) ;; *) exit 11 ;;');
    const run = (body: string) =>
      spawnSync('bash', ['-c', `set -euo pipefail\n${trap}\n${body}`]).status;
    expect(run('exit 0')).toBe(0);
    expect(run('exit 10')).toBe(10);
    expect(run('exit 1')).toBe(11);
    expect(run('cp /no/such/file /tmp')).toBe(11);
    expect(text.slice(at('rolled back. This install runs'))).toMatch(/^[^\n]*\n\s*exit 10\n/);
  });

  it('never touches the files no release holds', () => {
    // put_release only removes or copies what a SHA256SUMS lists.
    expect(text).toMatch(/listed\(\) \{ awk '\{ print \$2 \}' "\$1\/SHA256SUMS" \| sort; \}/);
    expect(text).not.toMatch(/rm -rf? [^\n]*(\.env|ops\/secrets|ops\/mail)/);
  });
});

describe('CI proves an update and a rollback', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
  };
  const steps = ci.jobs.update?.steps ?? [];
  const run = (name: string) => steps.find((step) => step.name === name)?.run ?? '';

  it('installs one release, fails to a broken one and rolls back, then updates', () => {
    expect(run('Write three bundles')).toMatch(/bundle v0\.0\.2 "\$TOOL_REF"/);
    expect(run('A broken release rolls back')).toMatch(/STATCAT_VERSION=v0\.0\.1/);
    expect(run('A good release updates')).toMatch(/STATCAT_VERSION=v0\.0\.3/);
    expect(run('A good release updates')).toMatch(/Update Drill Shop/);
  });
});

describe('the repository', () => {
  it('tracks no node_modules, not even a symlink to one', () => {
    // A worktree's node_modules symlink was committed once: `node_modules/` in
    // .gitignore matches only a directory. It broke every checkout's npm ci.
    const tracked = spawnSync('git', ['ls-files', 'node_modules'], { encoding: 'utf8' }).stdout;
    expect(tracked).toBe('');
    expect(readFileSync('.gitignore', 'utf8').split('\n')).toContain('node_modules');
  });
});
