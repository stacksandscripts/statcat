import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

/**
 * ops/install, the script that sets up a new install.
 *
 * Its whole run needs Docker and /opt/statcat, so CI's install job is what
 * proves it end to end (tests/unit/ci.test.ts keeps that job in place). These
 * tests cover what can go wrong before anything starts, and keep the .env it
 * writes in step with what the production compose file refuses to start
 * without.
 */

const SCRIPT = resolve('ops/install');
const text = existsSync(SCRIPT) ? readFileSync(SCRIPT, 'utf8') : '';

/** Run the script from this checkout with a `docker` that records any call. */
function run(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-install-'));
  const called = join(dir, 'called');
  const fake = join(dir, 'docker');
  writeFileSync(fake, `#!/usr/bin/env bash\necho "$@" >> "${called}"\n`);
  chmodSync(fake, 0o755);
  const result = spawnSync(SCRIPT, args, {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  return { ...result, dockerCalled: existsSync(called) };
}

/** The keys in the .env the script writes for a new install. */
function writtenKeys(): string[] {
  const block = /cat >>\.env\.partial <<ENV\n([\s\S]*?)\nENV\n/.exec(text)?.[1] ?? '';
  return block
    .split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => line.split('=')[0]!);
}

describe('ops/install', () => {
  it('is committed and executable', () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
  });

  it('explains itself with --help', () => {
    const { status, stdout } = run(['--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('/opt/statcat');
    expect(stdout).toContain('--timezone');
  });

  it('refuses an unknown option', () => {
    const { status, dockerCalled } = run(['--yes-to-everything']);
    expect(status).toBe(64);
    expect(dockerCalled).toBe(false);
  });

  it('refuses a timezone that does not exist, before touching anything', () => {
    const { status, stderr, dockerCalled } = run(['--timezone', 'Nowhere/Special']);
    expect(status).toBe(1);
    expect(stderr).toMatch(/not a timezone/);
    expect(dockerCalled).toBe(false);
  });

  it('refuses to run anywhere but /opt/statcat, where production lives', () => {
    // This checkout is never /opt/statcat in a test run.
    const { status, stderr, dockerCalled } = run(['--timezone', 'America/New_York']);
    expect(status).toBe(1);
    expect(stderr).toMatch(/run this from \/opt\/statcat/);
    expect(dockerCalled).toBe(false);
  });

  it('writes every key the production stack refuses to start without', () => {
    const compose = readFileSync('compose.prod.yaml', 'utf8');
    const required = [...compose.matchAll(/\$\{([A-Z_]+):\?/g)].map((match) => match[1]!);
    expect(required.length).toBeGreaterThan(0);
    const keys = writtenKeys();
    for (const key of new Set(required)) expect(keys).toContain(key);
    // Migrations and the setup code read this one from .env themselves.
    expect(keys).toContain('MIGRATION_DATABASE_URL');
    expect(keys).toContain('COMPOSE_FILE');
  });

  it('checks an existing .env for the same keys it would write', () => {
    const list = /REQUIRED_KEYS=\(([^)]*)\)/.exec(text)?.[1] ?? '';
    expect(list.split(/\s+/).filter(Boolean).sort()).toEqual(writtenKeys().sort());
  });

  it('generates the passwords and never prints them', () => {
    expect(text).toMatch(/owner_password=\$\(openssl rand -hex \d+\)/);
    expect(text).toMatch(/app_password=\$\(openssl rand -hex \d+\)/);
    // Outside the heredoc that writes .env, a password variable is only
    // assigned or unset: never echoed, printed or passed to a command.
    const outside = text.replace(/cat >>\.env\.partial <<ENV\n[\s\S]*?\nENV\n/, '');
    for (const line of outside.split('\n')) {
      if (!/\$\{?(owner|app)_password/.test(line)) continue;
      expect(line).toMatch(/^\s*(owner|app)_password=\$\(openssl rand/);
    }
    expect(outside).toMatch(/unset owner_password app_password/);
  });

  it('writes .env readable by its owner only, and only once it is complete', () => {
    expect(text).toMatch(/umask 077\n/);
    // The umask alone left .env at 666 on CI's runner (a default ACL on the
    // directory takes precedence over the umask). The mode is set on the empty file, before any
    // secret is written into it.
    expect(text).toMatch(
      /: >\.env\.partial\n\s*(#.*\n\s*)*chmod 600 \.env\.partial\n\s*cat >>\.env\.partial/,
    );
    expect(text).toMatch(/mv \.env\.partial \.env/);
  });

  it('pulls the release images instead of building, then migrates through statcat-tool', () => {
    expect(text).not.toMatch(/npm ci|--build|docker build|\bgit\b/);
    const pull = text.indexOf('compose pull');
    expect(pull).toBeGreaterThan(text.indexOf(': >.env.partial'));
    expect(pull).toBeLessThan(text.indexOf("say 'Starting the database'"));
    expect(text).toContain('docker pull -q "$tool_image"');
    expect(text.indexOf('ops/statcat-tool npx drizzle-kit migrate')).toBeGreaterThan(pull);
  });

  it('installs only an unpacked release bundle, never a source checkout', () => {
    expect(text).toMatch(/\[ -f release\.env \] \|\| fail/);
    expect(text).toMatch(/grep -qE '\^\\s\*build:' "\$COMPOSE_FILE_NAME"/);
    // A version that is not vX.Y.Z needs --allow-untagged, as in CI.
    expect(text).toMatch(/\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);
  });

  it('refuses a database volume it has no .env for, before writing one', () => {
    // Development and production were both project "statcat" until compose.yaml
    // became statcat-dev, so a dev machine can hold statcat_db_data from dev.
    // CI's install job proves the refusal; this keeps it ahead of the .env.
    const prod = parse(readFileSync('compose.prod.yaml', 'utf8')) as {
      name: string;
      volumes: Record<string, unknown>;
    };
    expect(Object.keys(prod.volumes)).toContain('db_data');
    expect(text).toContain(`readonly DB_VOLUME=${prod.name}_db_data`);
    const check = text.indexOf('docker volume inspect "$DB_VOLUME"');
    expect(check).toBeGreaterThan(text.indexOf('if [ -f .env ]; then'));
    expect(check).toBeLessThan(text.indexOf(': >.env.partial'));
    expect(check).toBeLessThan(text.indexOf("say 'Starting the database'"));
  });

  it('uses the production compose file and issues the setup code only on an install with no accounts', () => {
    expect(text).toMatch(/docker compose -f "\$COMPOSE_FILE_NAME"/);
    expect(text).toMatch(/COMPOSE_FILE_NAME=compose\.prod\.yaml/);
    expect(text).toMatch(/select count\(\*\) from app_users/);
    expect(text).toContain('ops/statcat-tool npm run --silent setup -- code');
  });
});

describe('docs/RUNBOOK.md, new install', () => {
  const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');
  const section = runbook.slice(
    runbook.indexOf('## New install'),
    runbook.indexOf('\n## ', runbook.indexOf('## New install') + 1),
  );

  it('runs the install script instead of the steps it replaced', () => {
    expect(section).toMatch(/```sh\nops\/install\n```/);
    expect(section).not.toMatch(/planned/);
    expect(section).not.toMatch(/cp \.env\.example \.env/);
  });

  it('has a step for every step the script leaves to do by hand', () => {
    const printed = [...text.matchAll(/^ {2}Step (\d+)\. ([A-Z][a-z]+)/gm)];
    expect(printed.length).toBeGreaterThanOrEqual(4);
    for (const [, number, topic] of printed) {
      expect(section).toMatch(new RegExp(`### ${number}\\. [^\\n]*${topic!.slice(0, 5)}`, 'i'));
    }
  });
});
