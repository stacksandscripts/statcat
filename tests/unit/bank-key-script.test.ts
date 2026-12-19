import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * ops/bank-key adds the key that seals a bank connection to an install's
 * .env, once, without printing it; ops/install and ops/update run it.
 */

const SCRIPT = resolve('ops/bank-key');

function run(env: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-bank-key-'));
  if (env !== null) writeFileSync(join(dir, '.env'), env, { mode: 0o644 });
  const result = spawnSync(SCRIPT, [], { cwd: dir, encoding: 'utf8' });
  const file = join(dir, '.env');
  return { ...result, file };
}

const keyIn = (text: string) => /^BANK_LINK_KEY=([0-9a-f]{64})$/m.exec(text)?.[1];

describe('ops/bank-key', () => {
  it('is executable', () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
  });

  it('adds a key generated on the machine, keeps the rest, and never prints it', () => {
    const { status, stdout, stderr, file } = run('NODE_ENV=production\n');
    expect(status).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text.startsWith('NODE_ENV=production\n')).toBe(true);
    const key = keyIn(text);
    expect(key).toBeDefined();
    expect(stdout + stderr).not.toContain(key!);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('never replaces a key already there', () => {
    const first = run('NODE_ENV=production\n');
    const before = readFileSync(first.file, 'utf8');
    const again = spawnSync(SCRIPT, [], { cwd: join(first.file, '..'), encoding: 'utf8' });
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/already set/);
    expect(readFileSync(first.file, 'utf8')).toBe(before);
  });

  it('refuses a malformed key rather than adding a second', () => {
    const { status, stderr, file } = run('BANK_LINK_KEY=short\n');
    expect(status).toBe(1);
    expect(stderr).toMatch(/not 64 hexadecimal/);
    expect(readFileSync(file, 'utf8')).toBe('BANK_LINK_KEY=short\n');
  });

  it('refuses to run where there is no .env', () => {
    expect(run(null).status).toBe(1);
  });

  it('runs from ops/install before the app starts, and from ops/update', () => {
    const install = readFileSync('ops/install', 'utf8');
    expect(install.indexOf('ops/bank-key')).toBeGreaterThan(-1);
    expect(install.indexOf('ops/bank-key')).toBeLessThan(install.indexOf("say 'Starting the app'"));
    expect(readFileSync('ops/update', 'utf8')).toContain('ops/bank-key');
    expect(readFileSync('compose.prod.yaml', 'utf8')).toMatch(
      /BANK_LINK_KEY: \$\{BANK_LINK_KEY:-\}/,
    );
  });
});
