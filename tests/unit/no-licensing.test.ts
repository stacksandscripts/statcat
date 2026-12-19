import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Statcat is open source and every feature is free (the owner, 2026-12-15).
 *
 * It once had signed licences, paid features and a licence service the owner
 * ran. All of it was removed, and migration 0034 took the locks out of the
 * database. These checks keep it from coming back by accident: no code asks
 * whether a feature is paid for, no install enrols anywhere, and the
 * repository says under which licence it is shared.
 */

const tracked = execFileSync('git', [
  'ls-files',
  '-z',
  '--cached',
  '--others',
  '--exclude-standard',
])
  .toString()
  .split('\0')
  .filter(Boolean);

/** Where the removal itself is recorded, and where the word is someone else's. */
const EXEMPT = [
  /^drizzle\//, // migrations are history: 0007 and 0012 added it, 0034 removes it
  /^tests\/unit\/no-licensing\.test\.ts$/,
  /^tests\/integration\/free-features\.test\.ts$/,
  /^tests\/upgrade\/upgrade\.ts$/, // sets the old locks aside for a release pinned before 0034
  /^docs\/(PROJECT_CONTEXT|CODEX_UI_HANDOFF|RUNBOOK)\.md$/, // say that it is gone
  /^package-lock\.json$/,
  /^public\/fonts\//, // the fonts' own licence files
  /^(LICENSE|README\.md|CONTRIBUTING\.md|SECURITY\.md)$/, // the open-source licence
];

describe('licensing', () => {
  it('has none of its code, service or scripts', () => {
    for (const path of [
      'lib/licence',
      'services/licence',
      'ops/licence',
      'ops/licence-check',
      'ops/licence-client.ts',
      'scripts/manage-licence.ts',
      'app/settings/subscription-panel.tsx',
      'components/paid-feature-note.tsx',
      'components/subscription-banner.tsx',
      '.github/workflows/security-release.yml',
    ]) {
      expect(existsSync(path), path).toBe(false);
    }
  });

  it('is not asked about anywhere in the app, the scripts or the workflows', () => {
    const asks =
      /paidFeature|PaidFeature|getInstallLicence|feature_licensed|not_licensed|entitlement|STATCAT_LICENCE|enrol-code|ops\/licence|ops\/identity\/licence|SC048/;
    const found = tracked
      .filter((path) => !EXEMPT.some((exempt) => exempt.test(path)))
      .filter((path) => /\.(ts|tsx|mts|mjs|sql|ya?ml|sh|json|css|md)$|^ops\/[^.]+$/.test(path))
      .filter((path) => existsSync(path) && asks.test(readFileSync(path, 'utf8')));
    expect(found).toEqual([]);
  });

  it('never refuses with the retired code SC048', () => {
    expect(readFileSync('lib/revenue/errors.ts', 'utf8')).not.toMatch(/SC048/);
  });
});

describe('the open-source licence', () => {
  it('is the AGPL, version 3, in LICENSE and in package.json', () => {
    const licence = readFileSync('LICENSE', 'utf8');
    expect(licence).toMatch(/^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/);
    expect(licence).toContain(
      '13. Remote Network Interaction; Use with the GNU General Public License.',
    );
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { license?: string };
    expect(pkg.license).toBe('AGPL-3.0-only');
  });

  it('comes with how to contribute and how to report a vulnerability', () => {
    expect(readFileSync('CONTRIBUTING.md', 'utf8')).toMatch(/pull request against `development`/);
    expect(readFileSync('SECURITY.md', 'utf8')).toMatch(/Report a vulnerability/);
    const readme = readFileSync('README.md', 'utf8');
    for (const file of ['LICENSE', 'CONTRIBUTING.md', 'SECURITY.md']) {
      expect(readme, file).toContain(`](${file})`);
    }
  });
});
