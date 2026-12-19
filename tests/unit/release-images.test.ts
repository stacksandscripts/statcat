import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  assertInput,
  pinCompose,
  releaseEnv,
  writeBundle,
  type BundleInput,
} from '../../scripts/release/bundle.ts';

/**
 * Releases are built once, in CI, and installs pull them.
 *
 * Until now every install built its own images from floating tags
 * (node:24-alpine, postgres:18-alpine, an unversioned `apk add pgbackrest`),
 * so two installs of one release could run different PostgreSQL minors, ICU
 * collations, pgBackRest and Node. These tests keep the base images pinned,
 * keep the release bundle pinned to the signed images, and keep the
 * signature check an install runs strict.
 */

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const IMAGES = {
  app: `ghcr.io/stacksandscripts/statcat-app@${digest('a')}`,
  tool: `ghcr.io/stacksandscripts/statcat-tool@${digest('b')}`,
  postgres: `ghcr.io/stacksandscripts/statcat-postgres@${digest('c')}`,
};
const INPUT: BundleInput = { version: 'v1.2.3', commit: 'f'.repeat(40), images: IMAGES };

const PINNED_FROM = /@sha256:[0-9a-f]{64}$/;

describe('base images', () => {
  it('the app and tool build from one Node image pinned by digest', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const arg = /^ARG NODE_IMAGE=(\S+)$/m.exec(dockerfile)?.[1];
    expect(arg).toMatch(/^node:\d+\.\d+\.\d+-alpine\d+\.\d+@sha256:[0-9a-f]{64}$/);
    const froms = [...dockerfile.matchAll(/^FROM\s+(?:--platform=\S+\s+)?(\S+)/gm)].map(
      (m) => m[1],
    );
    expect(froms.length).toBeGreaterThanOrEqual(5);
    for (const from of froms) expect(from).toBe('${NODE_IMAGE}');
  });

  it('the database builds from a pinned PostgreSQL with a pinned pgBackRest', () => {
    const dockerfile = readFileSync('ops/postgres/Dockerfile', 'utf8');
    const froms = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]!);
    expect(froms).toHaveLength(1);
    expect(froms[0]).toMatch(/^postgres:18\.\d+-alpine\d+\.\d+/);
    expect(froms[0]).toMatch(PINNED_FROM);
    expect(dockerfile).toMatch(/apk add[^\n]*'pgbackrest~\d+\.\d+'/);
  });

  it('the tool image carries migrations and the admin commands, and no .env', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const tool = dockerfile.slice(dockerfile.indexOf(' AS tool\n'));
    expect(tool).toMatch(/COPY drizzle \.\/drizzle/);
    expect(tool).toMatch(/COPY lib \.\/lib/);
    expect(tool).toMatch(/COPY scripts \.\/scripts/);
    expect(tool).toMatch(/USER node/);
    expect(readFileSync('.dockerignore', 'utf8').split('\n')).toContain('.env');
    // The arm64 tool must not run npm under emulation.
    expect(dockerfile).toMatch(/AS tool-deps/);
    expect(dockerfile).toMatch(/npm ci [^\n]*--cpu=/);
  });
});

describe('the release bundle', () => {
  const compose = readFileSync('compose.prod.yaml', 'utf8');

  it('pins every service that builds to its signed image', () => {
    const pinned = parse(pinCompose(compose, IMAGES, 'v1.2.3')) as {
      services: Record<string, { build?: unknown; image?: string; pull_policy?: string }>;
    };
    expect(pinned.services.app!.image).toBe(IMAGES.app);
    // The Claude service is the app image, started as the Claude service.
    expect(pinned.services.mcp!.image).toBe(IMAGES.app);
    expect(pinned.services.db!.image).toBe(IMAGES.postgres);
    for (const service of Object.values(pinned.services)) {
      expect(service.build).toBeUndefined();
      expect(service.image).toMatch(PINNED_FROM);
      expect(service.pull_policy).toBe('missing');
    }
  });

  it('keeps the comments that explain the production stack', () => {
    const out = pinCompose(compose, IMAGES, 'v1.2.3');
    expect(out).toMatch(/Statcat v1\.2\.3/);
    expect(out).toMatch(/No ports section/);
  });

  it('refuses a service it has no image for', () => {
    const extra = `${compose}\n`.replace(
      /^services:\n/m,
      'services:\n  worker:\n    build:\n      context: .\n',
    );
    expect(() => pinCompose(extra, IMAGES, 'v1')).toThrow(/worker/);
  });

  it('refuses an image that is not pinned, or a version that is not a release', () => {
    expect(() =>
      assertInput({ ...INPUT, images: { ...IMAGES, app: 'ghcr.io/x/statcat-app:v1.2.3' } }),
    ).toThrow(/pinned by digest/);
    expect(() => assertInput({ ...INPUT, version: 'main' })).toThrow(/v1\.2\.3/);
    expect(() => assertInput({ ...INPUT, version: 'pr-7', dryRun: true })).not.toThrow();
    expect(() => assertInput({ ...INPUT, commit: 'abc' })).toThrow(/SHA/);
  });

  it('names the release and its images in release.env', () => {
    const env = releaseEnv(INPUT);
    expect(env).toContain('STATCAT_VERSION=v1.2.3\n');
    expect(env).toContain(`STATCAT_TOOL_IMAGE=${IMAGES.tool}\n`);
  });

  it('holds only tracked files, with their modes, and a checksum for each', () => {
    // A throwaway repository with an untracked secret beside tracked ops files.
    const repo = mkdtempSync(join(tmpdir(), 'statcat-bundle-repo-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q');
    mkdirSync(join(repo, 'ops/secrets'), { recursive: true });
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'ops/install'), '#!/bin/sh\n');
    chmodSync(join(repo, 'ops/install'), 0o755);
    writeFileSync(join(repo, 'ops/README.md'), 'ops\n');
    writeFileSync(join(repo, 'docs/RUNBOOK.md'), 'runbook\n');
    writeFileSync(join(repo, 'compose.prod.yaml'), compose);
    git('add', 'ops/install', 'ops/README.md', 'docs/RUNBOOK.md', 'compose.prod.yaml');
    writeFileSync(join(repo, 'ops/secrets/credentials.conf'), 'not tracked\n');

    const out = join(mkdtempSync(join(tmpdir(), 'statcat-bundle-')), 'b');
    writeBundle(repo, out, INPUT);

    expect(existsSync(join(out, 'ops/secrets'))).toBe(false);
    expect(statSync(join(out, 'ops/install')).mode & 0o111).not.toBe(0);
    expect(statSync(join(out, 'ops/README.md')).mode & 0o111).toBe(0);
    expect(readFileSync(join(out, 'release.env'), 'utf8')).toBe(releaseEnv(INPUT));

    const sums = readFileSync(join(out, 'SHA256SUMS'), 'utf8').trimEnd().split('\n');
    const listed = sums.map((line) => line.split('  ')[1]);
    expect(listed.sort()).toEqual(
      [
        'compose.prod.yaml',
        'docs/RUNBOOK.md',
        'ops/README.md',
        'ops/install',
        'release.env',
      ].sort(),
    );
    for (const line of sums) {
      const [hash, rel] = line.split('  ');
      const actual = createHash('sha256')
        .update(readFileSync(join(out, rel!)))
        .digest('hex');
      expect(actual).toBe(hash);
    }
  });
});

const VERIFY = resolve('ops/verify-release');
const BUNDLE_REPO = 'ghcr.io/stacksandscripts/statcat-bundle';

/**
 * Runs ops/verify-release with a fake `docker` that serves `fixture` as the
 * bundle image, and a fake `cosign` that fails for any ref containing
 * `failOn`. Returns cosign's calls and what was unpacked.
 */
function runVerify(fixture: string, failOn = '', withCosign = true) {
  const bin = mkdtempSync(join(tmpdir(), 'statcat-verify-bin-'));
  const log = join(bin, 'cosign.log');
  writeFileSync(log, '');
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
case "$1" in
  pull) exit 0 ;;
  image) echo "${BUNDLE_REPO}@${digest('d')}" ;;
  create) echo fake-container ;;
  cp) cp -a "${fixture}/." "$3" ;;
  rm) exit 0 ;;
  run) printf '%s\\n' "docker $*" >> "${log}" ;;
  *) echo "unexpected docker $*" >&2; exit 99 ;;
esac
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  if (withCosign) {
    writeFileSync(
      join(bin, 'cosign'),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
if [ -n "${failOn}" ] && [[ "$*" == *"${failOn}"* ]]; then exit 1; fi
`,
    );
    chmodSync(join(bin, 'cosign'), 0o755);
  }
  const dir = join(mkdtempSync(join(tmpdir(), 'statcat-verify-out-')), 'release');
  const result = spawnSync(VERIFY, [`${BUNDLE_REPO}:v1.2.3`, dir], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const calls = readFileSync(log, 'utf8').trimEnd().split('\n').filter(Boolean);
  const unpacked = existsSync(dir) ? readdirSync(dir) : [];
  return { status: result.status, stderr: result.stderr, calls, unpacked };
}

function bundleFixture(): string {
  const out = join(mkdtempSync(join(tmpdir(), 'statcat-fixture-')), 'b');
  writeBundle(process.cwd(), out, INPUT);
  return out;
}

describe('ops/verify-release', () => {
  const script = readFileSync(VERIFY, 'utf8');
  const identity = new RegExp(/^readonly RELEASE_IDENTITY='(.+)'$/m.exec(script)![1]!);
  const workflow =
    'https://github.com/stacksandscripts/statcat/.github/workflows/release-images.yml';

  it('accepts only the release workflow run for a release tag', () => {
    expect(identity.test(`${workflow}@refs/tags/v1.2.3`)).toBe(true);
    expect(identity.test(`${workflow}@refs/tags/v10.0.12`)).toBe(true);
    for (const ref of [
      'refs/heads/main',
      'refs/pull/7/merge',
      'refs/tags/v1.2.3-rc1',
      'refs/tags/x',
    ]) {
      expect(identity.test(`${workflow}@${ref}`)).toBe(false);
    }
    expect(identity.test(`${workflow.replace('release-images', 'ci')}@refs/tags/v1.2.3`)).toBe(
      false,
    );
    expect(
      identity.test(
        `https://github.com/someone/statcat/.github/workflows/release-images.yml@refs/tags/v1.2.3`,
      ),
    ).toBe(false);
  });

  it('checks the bundle by digest, then every image it names', () => {
    const { status, stderr, calls, unpacked } = runVerify(bundleFixture());
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(unpacked).toContain('compose.prod.yaml');
    const refs = calls.map((call) => call.split(' ').at(-1));
    expect(refs).toEqual([
      `${BUNDLE_REPO}@${digest('d')}`,
      IMAGES.app,
      IMAGES.tool,
      IMAGES.postgres,
    ]);
    for (const call of calls) {
      expect(call).toMatch(/^verify /);
      expect(call).toContain(
        '--certificate-identity-regexp ^https://github\\.com/stacksandscripts/statcat/',
      );
      expect(call).toContain(
        '--certificate-oidc-issuer https://token.actions.githubusercontent.com',
      );
    }
  });

  it('runs the pinned cosign image when cosign is not installed', () => {
    // Found on the first CI run: `command -v cosign` inside the cosign()
    // function found the function itself, so a machine with no cosign failed.
    const script = readFileSync(VERIFY, 'utf8');
    const pinned = /^readonly COSIGN_IMAGE=(\S+)$/m.exec(script)![1]!;
    expect(pinned).toMatch(/@sha256:[0-9a-f]{64}$/);
    const { status, stderr, calls } = runVerify(bundleFixture(), '', false);
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call).toMatch(/^docker run --rm /);
      expect(call).toContain(` ${pinned} verify `);
    }
  });

  it('unpacks nothing when the bundle signature fails', () => {
    const { status, stderr, unpacked } = runVerify(bundleFixture(), 'statcat-bundle@');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/no valid release signature/);
    expect(unpacked).toEqual([]);
  });

  it('fails when an image the bundle names is not signed', () => {
    const { status, stderr } = runVerify(bundleFixture(), 'statcat-postgres@');
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/statcat-postgres/);
  });

  it('fails when a file does not match its checksum', () => {
    const fixture = bundleFixture();
    appendFileSync(join(fixture, 'compose.prod.yaml'), '\n# changed\n');
    const { status, stderr } = runVerify(fixture);
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/SHA256SUMS/);
  });
});

describe('the release workflows', () => {
  type Workflow = { on: Record<string, unknown>; jobs: Record<string, Record<string, unknown>> };
  const load = (name: string) =>
    parse(readFileSync(`.github/workflows/${name}`, 'utf8')) as Workflow;

  it('publish only for a v* tag on main, after every CI check passes again', () => {
    const release = load('release.yml');
    expect(release.on).toEqual({ push: { tags: ['v*'] } });
    const text = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(text).toMatch(/merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/);
    expect(release.jobs.ci!.uses).toBe('./.github/workflows/ci.yml');
    expect(release.jobs.images!.needs).toBe('ci');
    expect(release.jobs.images!.uses).toBe('./.github/workflows/release-images.yml');
    expect(load('ci.yml').on).toHaveProperty('workflow_call');
  });

  it('sign every image and the bundle, then verify them as an install does', () => {
    const text = readFileSync('.github/workflows/release-images.yml', 'utf8');
    expect(text.match(/cosign sign --yes/g)).toHaveLength(2);
    expect(text).toMatch(
      /platforms: linux\/amd64,linux\/arm64|PLATFORMS: linux\/amd64,linux\/arm64/,
    );
    expect(text).toMatch(/ops\/verify-release /);
  });

  it('tell the app and the tool which release they are, so neither trusts development licence keys', () => {
    const steps = load('release-images.yml').jobs.publish as unknown as {
      steps: { with?: { target?: string; 'build-args'?: string } }[];
    };
    for (const target of ['runner', 'tool']) {
      const step = steps.steps.find((s) => s.with?.target === target);
      expect(step?.with?.['build-args'], target).toBe('STATCAT_VERSION=${{ env.VERSION }}');
    }
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const tool = dockerfile.slice(dockerfile.indexOf('AS tool\n'), dockerfile.indexOf('AS runner'));
    expect(tool).toContain('ENV STATCAT_VERSION=$STATCAT_VERSION');
  });

  type Called = { uses?: string; needs?: string; with: Record<string, unknown> };
  const images = (name: string) => load(name).jobs.images as unknown as Called;

  it('publish releases to GHCR under the names an install looks for, with no stored keys', () => {
    expect(images('release.yml').with).toMatchObject({
      'image-prefix': 'ghcr.io/stacksandscripts/statcat',
    });
    // ops/update downloads <prefix>-bundle.
    expect(readFileSync('ops/update', 'utf8')).toContain(
      'readonly BUNDLE_REPO=ghcr.io/stacksandscripts/statcat-bundle',
    );
    const text = readFileSync('.github/workflows/release-images.yml', 'utf8');
    // The run's own token and nothing else: no cloud account, no stored secret.
    expect(text).not.toMatch(/aws|AWS|\.dkr\.ecr\./);
    expect(text.match(/password: \$\{\{ secrets\.GITHUB_TOKEN \}\}/g)).toHaveLength(2);
    expect(text.match(/secrets\.(?!GITHUB_TOKEN)/g)).toBeNull();
  });

  it('dry-runs pull requests under a prefix installs never use', () => {
    const called = images('release-dry-run.yml');
    expect(called.with['image-prefix']).toBe('ghcr.io/stacksandscripts/statcat-ci');
    expect(called.with['dry-run']).toBe(true);
  });
});
