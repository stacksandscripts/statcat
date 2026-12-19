/**
 * The release bundle: what an install needs besides the images.
 *
 * CI builds this for each release tag (.github/workflows/release-images.yml)
 * and publishes it as its own signed image, so a machine needs nothing but
 * Docker and a registry token to install or update. The bundle holds:
 *
 * - compose.prod.yaml, with every `build:` replaced by a signed image pinned by
 *   digest, so the machine pulls exactly what CI built and tested;
 * - ops/ as tracked in Git (install and backup scripts, systemd units, the
 *   pgBackRest config) and docs/RUNBOOK.md;
 * - release.env, which names the version, the commit and the three images;
 * - SHA256SUMS over every other file.
 *
 * Only files Git tracks are copied, so nothing untracked in a checkout (a
 * secret under ops/secrets/, ops/mail/) can reach a bundle.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';

/** An image reference pinned by digest: `registry/name@sha256:<64 hex>`. */
const PINNED = /^[a-z0-9][a-z0-9._\-/:]*@sha256:[0-9a-f]{64}$/;

/** `v1.2.3`, the only tag shape a release may have. */
export const RELEASE_VERSION = /^v\d+\.\d+\.\d+$/;

export interface ReleaseImages {
  app: string;
  tool: string;
  postgres: string;
}

export interface BundleInput {
  /** A release tag, or any label for a dry run (see `dryRun`). */
  version: string;
  commit: string;
  images: ReleaseImages;
  /** Allows a version that is not a release tag, for CI's pull request runs. */
  dryRun?: boolean;
}

function assertPinned(name: string, ref: string): void {
  if (!PINNED.test(ref)) {
    throw new Error(`${name} image must be pinned by digest (name@sha256:...), got: ${ref}`);
  }
}

export function assertInput(input: BundleInput): void {
  if (!input.dryRun && !RELEASE_VERSION.test(input.version)) {
    throw new Error(`version must look like v1.2.3, got: ${input.version}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(input.version)) {
    throw new Error(`version has characters a tag cannot have: ${input.version}`);
  }
  if (!/^[0-9a-f]{40}$/.test(input.commit)) {
    throw new Error(`commit must be a full 40-character SHA, got: ${input.commit}`);
  }
  assertPinned('app', input.images.app);
  assertPinned('tool', input.images.tool);
  assertPinned('postgres', input.images.postgres);
}

/**
 * compose.prod.yaml with each service that builds an image switched to the
 * published one. Comments are kept. A service the release does not know about
 * fails rather than shipping a `build:` no machine can run.
 */
export function pinCompose(source: string, images: ReleaseImages, version: string): string {
  const doc = parseDocument(source);
  // The Claude service (profile claude) is the app image started differently.
  const byService: Record<string, string> = {
    app: images.app,
    mcp: images.app,
    db: images.postgres,
  };
  const services = doc.get('services') as { items: { key: { value: string } }[] } | undefined;
  if (!services) throw new Error('compose file has no services');

  for (const item of services.items) {
    const name = item.key.value;
    const building = doc.hasIn(['services', name, 'build']);
    const image = byService[name];
    if (!image) {
      if (building) throw new Error(`service ${name} builds an image the release does not publish`);
      continue;
    }
    doc.deleteIn(['services', name, 'build']);
    doc.setIn(['services', name, 'image'], image);
    // Never fall back to building or to a newer tag: the digest is the release.
    doc.setIn(['services', name, 'pull_policy'], 'missing');
  }

  doc.commentBefore =
    ` Statcat ${version}. Written by the release workflow from compose.prod.yaml:\n` +
    ' every image is the signed one CI built for this release, pinned by digest.\n' +
    ' Do not edit on an install machine; update to a new release instead.\n' +
    (doc.commentBefore ? `\n${doc.commentBefore}` : '');
  return doc.toString();
}

export function releaseEnv(input: BundleInput): string {
  return [
    '# Written by the release workflow. Read by ops/verify-release and the install scripts.',
    `STATCAT_VERSION=${input.version}`,
    `STATCAT_COMMIT=${input.commit}`,
    `STATCAT_APP_IMAGE=${input.images.app}`,
    `STATCAT_TOOL_IMAGE=${input.images.tool}`,
    `STATCAT_POSTGRES_IMAGE=${input.images.postgres}`,
    '',
  ].join('\n');
}

/** Tracked files under these paths go into the bundle as they are. */
const COPIED = ['ops', 'docs/RUNBOOK.md'];

function trackedFiles(repo: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--', ...COPIED], { cwd: repo });
  return out.toString('utf8').split('\0').filter(Boolean).sort();
}

/** Writes the bundle into `outDir` (which must not exist yet). Returns its files. */
export function writeBundle(repo: string, outDir: string, input: BundleInput): string[] {
  assertInput(input);
  mkdirSync(outDir, { recursive: false });

  const files: string[] = [];
  const put = (rel: string, content: Buffer | string, mode: number) => {
    const dest = path.join(outDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, content);
    chmodSync(dest, mode);
    files.push(rel);
  };

  for (const rel of trackedFiles(repo)) {
    const src = path.join(repo, rel);
    // Keep the executable bit, so ops/install still runs after extraction.
    const mode = statSync(src).mode & 0o111 ? 0o755 : 0o644;
    put(rel, readFileSync(src), mode);
  }
  const compose = readFileSync(path.join(repo, 'compose.prod.yaml'), 'utf8');
  put('compose.prod.yaml', pinCompose(compose, input.images, input.version), 0o644);
  put('release.env', releaseEnv(input), 0o644);

  const sums = files
    .slice()
    .sort()
    .map((rel) => {
      const hash = createHash('sha256')
        .update(readFileSync(path.join(outDir, rel)))
        .digest('hex');
      return `${hash}  ${rel}`;
    });
  put('SHA256SUMS', `${sums.join('\n')}\n`, 0o644);
  return files;
}
