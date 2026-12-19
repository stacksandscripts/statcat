import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Statcat's public home is stacksandscripts/statcat. Every place that names the
// repository (the registry releases are pushed to and pulled from, the signing
// identity an install trusts, the links in the docs and the docs site) must name
// it, or releases cannot be published, installs refuse every release, and the
// docs point at a repository nobody can open.
const REPOSITORY = 'stacksandscripts/statcat';
const OWNER = REPOSITORY.split('/')[0];

const read = (path: string) => readFileSync(path, 'utf8');

// Tracked text files. Migrations are pinned by hash and never edited, and the
// lockfile only names other projects.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .toString()
  .split('\0')
  .filter(
    (path) =>
      path &&
      !path.startsWith('drizzle/') &&
      path !== 'package-lock.json' &&
      /\.(ts|tsx|mts|mjs|md|ya?ml|sh|json)$|^ops\/[^.]+$|^Dockerfile$/.test(path) &&
      existsSync(path),
  );

// Any path to a Statcat repository or image: github.com/<owner>/statcat,
// raw.githubusercontent.com/<owner>/statcat, ghcr.io/<owner>/statcat-*,
// <owner>.github.io/statcat, the registry API's /v2/<owner>/statcat-* and
// scope=repository:<owner>/statcat-*. Escaped dots (as in a regex) count too.
const REFERENCE =
  /(?:github\\?\.com\/|githubusercontent\\?\.com\/|ghcr\\?\.io\/|\/v2\/|repository:)([A-Za-z0-9_.-]+)\/statcat\b|\b([A-Za-z0-9-]+)\\?\.github\\?\.io\/statcat\b/g;

const INVENTED = new Set(['x', 'someone']);

describe('the repository owner', () => {
  it('finds files to scan', () => {
    expect(files).toContain('ops/verify-release');
    expect(files.length).toBeGreaterThan(300);
  });

  it('is the only owner any file names for a Statcat repository or image', () => {
    const others: string[] = [];
    let seen = 0;
    for (const path of files) {
      read(path)
        .split('\n')
        .forEach((line, index) => {
          for (const match of line.matchAll(REFERENCE)) {
            const owner = match[1] ?? match[2] ?? '';
            if (owner === '<owner>') continue; // a placeholder in a comment
            // Tests prove a stranger's path is refused with invented owners.
            if (path.startsWith('tests/') && INVENTED.has(owner)) continue;
            seen += 1;
            if (owner !== OWNER) others.push(`${path}:${index + 1} ${owner}`);
          }
        });
    }
    expect(others).toEqual([]);
    expect(seen).toBeGreaterThan(20);
  });

  it('is the registry the release dry run falls back to', () => {
    expect(read('.github/workflows/release-dry-run.yml')).toContain(
      `'ghcr.io/${OWNER}/statcat-ci'`,
    );
  });

  it('is the registry releases are pushed to and installs pull from', () => {
    expect(read('.github/workflows/release.yml')).toContain(
      `image-prefix: ghcr.io/${OWNER}/statcat\n`,
    );
    expect(read('ops/update')).toContain(`readonly BUNDLE_REPO=ghcr.io/${OWNER}/statcat-bundle\n`);
    expect(read('scripts/release/latest-tag.ts')).toContain(
      `export const BUNDLE_REPOSITORY = '${OWNER}/statcat-bundle';`,
    );
  });

  it('is the only workflow identity an install trusts for a release', () => {
    const identity = read('ops/verify-release').match(/^readonly RELEASE_IDENTITY='(.+)'$/m);
    expect(identity?.[1]).toBe(
      `^https://github\\.com/${OWNER}/statcat/\\.github/workflows/release-images\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$`,
    );
  });

  it('is where the docs site links its source', () => {
    expect(read('scripts/docs-site/site.ts')).toContain(
      `export const REPOSITORY_URL = 'https://github.com/${REPOSITORY}';`,
    );
  });

  it('is not given a personal account as the commit author in the guides', () => {
    for (const path of ['docs/PROJECT_CONTEXT.md', 'docs/CODEX_UI_HANDOFF.md']) {
      expect(read(path)).not.toMatch(/authored as `/i);
    }
  });
});
