import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { compareVersions, isReleaseVersion, newestVersion } from '@/lib/release/version';
import { noticeFrom, runningVersion } from '@/lib/release/notice';
import { listTags, loginFrom } from '../../scripts/release/latest-tag.ts';

/**
 * The daily "Update available" check.
 *
 * The install machine asks the registry for the newest release once a day
 * (ops/update-check) and records it; Settings compares it with the version the
 * app image was built as. It only informs the owner. These tests keep "newer"
 * meaning numeric order, keep a failed or stopped check visible, let an
 * install with no registry login ask as anyone would, and keep a login out of
 * anything but the request that needs it.
 */

describe('release versions', () => {
  it('orders by number, not by text', () => {
    expect(compareVersions('v1.10.0', 'v1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('v2.0.0', 'v10.0.0')).toBeLessThan(0);
    expect(compareVersions('v1.2.3', 'v1.2.3')).toBe(0);
  });

  it('picks the newest release tag and ignores everything else', () => {
    expect(newestVersion(['v0.9.0', 'v0.10.0', 'pr-21', 'latest', 'v1.0.0-rc1', 'v0.2.0'])).toBe(
      'v0.10.0',
    );
    expect(newestVersion(['pr-1', 'ci'])).toBeNull();
    expect(isReleaseVersion('dev')).toBe(false);
  });
});

describe('the notice', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const check = (days: number, latest: string | null, status = latest ? 'ok' : 'failed') => ({
    checkedAt: new Date(now.getTime() - days * 86_400_000),
    latestVersion: latest,
    status,
    canUpdate: true,
  });

  it('says an update is available only when the newest release is newer', () => {
    expect(noticeFrom('v1.2.0', check(1, 'v1.3.0'), check(1, 'v1.3.0'), now).available).toBe(true);
    expect(noticeFrom('v1.3.0', check(1, 'v1.3.0'), check(1, 'v1.3.0'), now).available).toBe(false);
    expect(noticeFrom('v1.4.0', check(1, 'v1.3.0'), check(1, 'v1.3.0'), now).available).toBe(false);
    // A development build is never told to update.
    expect(noticeFrom(null, check(1, 'v1.3.0'), check(1, 'v1.3.0'), now).available).toBe(false);
  });

  it('keeps the last good result through a failed check, and says the check is failing', () => {
    const notice = noticeFrom('v1.2.0', check(1, null), check(8, 'v1.3.0'), now);
    expect(notice.available).toBe(true);
    expect(notice.checks).toBe('failing');
  });

  it('notices when the daily check has stopped, or never ran', () => {
    // Three missed days in a row means the timer has stopped, not a machine
    // that was off for a weekend (Persistent=true catches up on start).
    expect(noticeFrom('v1.2.0', check(4, 'v1.2.0'), check(4, 'v1.2.0'), now).checks).toBe('stale');
    expect(noticeFrom('v1.2.0', check(2, 'v1.2.0'), check(2, 'v1.2.0'), now).checks).toBe('ok');
    expect(noticeFrom('v1.2.0', null, null, now).checks).toBe('never');
  });

  it('offers the Update button only where the last good check saw the updater running', () => {
    const good = check(1, 'v1.3.0');
    expect(noticeFrom('v1.2.0', good, good, now).canUpdate).toBe(true);
    const without = { ...good, canUpdate: false };
    expect(noticeFrom('v1.2.0', without, without, now).canUpdate).toBe(false);
    expect(noticeFrom('v1.2.0', null, null, now).canUpdate).toBe(false);
  });

  it('reads the running version from the image, treating anything else as development', () => {
    expect(runningVersion({ STATCAT_VERSION: 'v1.2.3' })).toBe('v1.2.3');
    expect(runningVersion({ STATCAT_VERSION: 'dev' })).toBeNull();
    expect(runningVersion({})).toBeNull();
  });
});

describe('scripts/release/latest-tag.ts', () => {
  const auth = Buffer.from('statcat-pull:not-a-real-token').toString('base64');

  it("takes the registry login from Docker's config, and explains a credential helper", () => {
    expect(loginFrom(JSON.stringify({ auths: { 'ghcr.io': { auth } } }))).toBe(auth);
    expect(() => loginFrom(JSON.stringify({ auths: {}, credsStore: 'secretservice' }))).toThrow(
      /credential helper/,
    );
  });

  it('asks as anyone would when the machine has no login for the registry', async () => {
    expect(loginFrom(JSON.stringify({ auths: { 'docker.io': { auth } } }))).toBeNull();
    expect(loginFrom('{}')).toBeNull();

    const calls: { url: string; authorization: string | undefined }[] = [];
    const fake = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, authorization: init?.headers?.Authorization });
      if (url.includes('/token?')) return Response.json({ token: 'anonymous-token' });
      return Response.json({ tags: ['v0.1.0', 'v0.3.0'] });
    };
    expect(newestVersion(await listTags(null, fake))).toBe('v0.3.0');
    expect(calls[0]!.authorization).toBeUndefined();
    expect(calls[1]!.authorization).toBe('Bearer anonymous-token');
  });

  it('says so when the registry wants a login the machine does not have', async () => {
    const refuse = async () => new Response('', { status: 401 });
    await expect(listTags(null, refuse)).rejects.toThrow(/asks for a login \(HTTP 401\)/);
  });

  it('sends the login only to the token endpoint, and follows tag pages', async () => {
    const calls: { url: string; authorization: string | undefined }[] = [];
    const fake = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, authorization: init?.headers?.Authorization });
      if (url.includes('/token?')) return Response.json({ token: 'pull-token' });
      if (url.includes('last=v0.2.0')) return Response.json({ tags: ['v0.10.0', 'pr-3'] });
      return Response.json(
        { tags: ['v0.1.0', 'v0.2.0'] },
        {
          headers: {
            link: '</v2/stacksandscripts/statcat-bundle/tags/list?last=v0.2.0&n=1000>; rel="next"',
          },
        },
      );
    };
    const tags = await listTags(auth, fake);
    expect(newestVersion(tags)).toBe('v0.10.0');
    expect(calls[0]!.url).toBe(
      'https://ghcr.io/token?service=ghcr.io&scope=repository:stacksandscripts/statcat-bundle:pull',
    );
    expect(calls[0]!.authorization).toBe(`Basic ${auth}`);
    for (const call of calls.slice(1)) {
      expect(
        call.url.startsWith('https://ghcr.io/v2/stacksandscripts/statcat-bundle/tags/list'),
      ).toBe(true);
      expect(call.authorization).toBe('Bearer pull-token');
    }
  });

  it('fails clearly when the registry refuses the login', async () => {
    const refuse = async () => new Response('', { status: 401 });
    await expect(listTags(auth, refuse)).rejects.toThrow(/refused the login \(HTTP 401\)/);
  });
});

describe('ops/update-check and its timer', () => {
  const script = readFileSync('ops/update-check', 'utf8');

  it('is executable, runs as the owner of /opt/statcat, and only records', () => {
    expect(statSync('ops/update-check').mode & 0o111).not.toBe(0);
    expect(script).toMatch(/exec runuser -u "\$owner"/);
    // It never runs an update itself: no line calls ops/update.
    expect(script).not.toMatch(/^\s*(exec\s+)?(\.\/)?ops\/update\s/m);
    expect(script).toMatch(/INSERT INTO release_checks/);
  });

  it('records only validated versions and fixed failure reasons, never raw error text', () => {
    const inserts = script
      .split('\n')
      .filter((line) => line.includes('INSERT INTO release_checks'));
    expect(inserts).toHaveLength(2);
    expect(script.indexOf('if [[ $latest =~ $VERSION_RE ]]; then')).toBeLessThan(
      script.indexOf(inserts[0]!),
    );
    expect(inserts[1]).toContain("'$reason'");
    expect(inserts[1]).not.toContain('$detail');
  });

  it('records whether the updater runs, and tells the owner to use Settings only then', () => {
    expect(script).toMatch(/if systemctl is-active --quiet statcat-updater\.service/);
    expect(script.match(/\$can_update\)"/g)).toHaveLength(2);
    expect(script).toMatch(/open Settings and choose Update/);
  });

  it('runs daily once the install enables it', () => {
    const timer = readFileSync('ops/systemd/statcat-update-check.timer', 'utf8');
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 04:00:00$/m);
    expect(timer).toMatch(/Persistent=true/);
    const service = readFileSync('ops/systemd/statcat-update-check.service', 'utf8');
    expect(service).toMatch(/ExecStart=\/opt\/statcat\/ops\/update-check/);
    expect(readFileSync('docs/RUNBOOK.md', 'utf8')).toMatch(
      /systemctl enable --now [^\n]*statcat-update-check\.timer/,
    );
  });

  it('knows which release the app image is', () => {
    expect(readFileSync('Dockerfile', 'utf8')).toMatch(
      /ARG STATCAT_VERSION=dev\nENV STATCAT_VERSION=\$STATCAT_VERSION/,
    );
    expect(readFileSync('.github/workflows/release-images.yml', 'utf8')).toMatch(
      /build-args: STATCAT_VERSION=\$\{\{ env\.VERSION \}\}/,
    );
  });
});
