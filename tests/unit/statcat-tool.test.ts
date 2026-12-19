import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

/**
 * The deploy runs migrations through ops/statcat-tool.
 *
 * For a while the tool existed only as a shell function in an unsaved editor
 * swap file. The project notes told the owner to run `statcat-tool` mid-deploy,
 * and a fresh shell answered "command not found". These tests keep the tool in
 * the repository and keep it pointed at the network production really has.
 *
 * Since releases are built in CI, it runs the release's signed tool image,
 * pinned by digest in release.env, with only .env mounted: nothing is
 * installed on the machine, and that network cannot reach the internet anyway.
 */

const TOOL = resolve('ops/statcat-tool');
const IMAGE = `ghcr.io/stacksandscripts/statcat-tool@sha256:${'b'.repeat(64)}`;

interface Compose {
  name: string;
  networks: Record<string, { internal?: boolean } | null>;
  services: Record<string, { networks?: string[] }>;
}

const prod = parse(readFileSync('compose.prod.yaml', 'utf8')) as Compose;

/** Run the tool with a fake `docker` first on PATH, and return its argv. */
function runWithFakeDocker(args: string[], image: string = IMAGE) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-tool-'));
  const argvFile = join(dir, 'argv');
  const fake = join(dir, 'docker');
  writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argvFile}"\n`);
  chmodSync(fake, 0o755);
  const result = spawnSync(TOOL, args, {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STATCAT_TOOL_IMAGE: image },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  let argv: string[] = [];
  try {
    argv = readFileSync(argvFile, 'utf8').trimEnd().split('\n');
  } catch {
    // docker was never called
  }
  return { status: result.status, stderr: result.stderr, argv };
}

describe('ops/statcat-tool', () => {
  it('is committed and executable, so a fresh shell can run it', () => {
    expect(statSync(TOOL).mode & 0o111).not.toBe(0);
  });

  it("joins production's internal network, where the database is", () => {
    const network = `${prod.name}_backend`;
    expect(prod.networks.backend?.internal).toBe(true);
    expect(prod.services.db!.networks).toContain('backend');

    const { status, argv } = runWithFakeDocker(['npx', 'drizzle-kit', 'migrate']);
    expect(status).toBe(0);
    expect(argv[argv.indexOf('--network') + 1]).toBe(network);
  });

  it("runs the release's tool image with only .env mounted, read-only", () => {
    const { argv } = runWithFakeDocker(['npx', 'drizzle-kit', 'migrate']);
    expect(argv[0]).toBe('run');
    expect(argv).toContain('--rm');
    const mounts = argv.flatMap((arg, i) => (argv[i - 1] === '-v' ? [arg] : []));
    expect(mounts).toEqual(['/opt/statcat/.env:/app/.env:ro']);
    expect(argv[argv.indexOf('-w') + 1]).toBe('/app');
    expect(argv.slice(-4)).toEqual([IMAGE, 'npx', 'drizzle-kit', 'migrate']);
  });

  it('refuses a tool image that is not pinned by digest', () => {
    for (const image of ['node:24', 'ghcr.io/stacksandscripts/statcat-tool:v1.2.3']) {
      const { status, stderr, argv } = runWithFakeDocker(['true'], image);
      expect(status).toBe(1);
      expect(stderr).toMatch(/pinned by digest/);
      expect(argv).toEqual([]);
    }
  });

  it('reads the tool image from the release, not from a stock Node image', () => {
    const tool = readFileSync(TOOL, 'utf8');
    expect(tool).toMatch(/\^STATCAT_TOOL_IMAGE=.*\$PROD_DIR\/release\.env/);
    expect(tool).not.toMatch(/node:\d+/);
  });

  it('passes no credential on the command line', () => {
    const { argv } = runWithFakeDocker(['npx', 'drizzle-kit', 'migrate']);
    expect(argv.join(' ')).not.toMatch(/PASSWORD|DATABASE_URL|postgres:\/\//);
  });

  it('refuses to start a container with no command', () => {
    const { status, stderr, argv } = runWithFakeDocker([]);
    expect(status).toBe(64);
    expect(stderr).toMatch(/usage/);
    expect(argv).toEqual([]);
  });
});

describe('docs/RUNBOOK.md', () => {
  const runbook = readFileSync('docs/RUNBOOK.md', 'utf8');
  const lines = runbook.split('\n');

  it('runs migrations through the committed tool', () => {
    expect(runbook).toContain('ops/statcat-tool npx drizzle-kit migrate');
  });

  it('never installs dependencies or builds on the install machine', () => {
    expect(lines.filter((line) => /npm ci|--build|docker build|git checkout/.test(line))).toEqual(
      [],
    );
  });
});
