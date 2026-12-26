import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Every release has an entry on GitHub's Releases page.
 *
 * The workflow only ever published images, so v0.1.1 and v0.2.0 went out with
 * a tag and no entry, and the page still showed v0.1.0 as the latest. The
 * notes are docs/releases/<tag>.md, written with the release, and the workflow
 * adds the entry once the images are published and verified.
 */

interface Job {
  needs?: string | string[];
  permissions?: Record<string, string>;
  steps?: { name?: string; run?: string; env?: Record<string, string> }[];
}
const { jobs } = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
  jobs: Record<string, Job>;
};
const versions = Object.keys(
  JSON.parse(readFileSync('drizzle/released.json', 'utf8')) as Record<string, unknown>,
);

describe('release notes', () => {
  // drizzle/released.json names a release before it is tagged, so a release
  // with no notes fails here, on the pull request that pins it.
  it.each(versions)('%s has notes', (version) => {
    const file = `docs/releases/${version}.md`;
    expect(existsSync(file), `Write ${file}: it becomes the entry on the Releases page.`).toBe(
      true,
    );
    expect(readFileSync(file, 'utf8').trim()).not.toBe('');
  });

  it.each(versions)(
    '%s links by full address, since the page is not in the repository',
    (version) => {
      const file = `docs/releases/${version}.md`;
      const links = existsSync(file)
        ? [...readFileSync(file, 'utf8').matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1])
        : [];
      for (const link of links) expect(link).toMatch(/^https:\/\//);
    },
  );
});

/** Runs a workflow step's script in a scratch checkout, with a fake `gh`. */
function runStep(script: string, options: { notes?: boolean; entryExists?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'statcat-release-page-'));
  const log = join(dir, 'gh.log');
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'docs/releases'), { recursive: true });
  if (options.notes) writeFileSync(join(dir, 'docs/releases/v1.2.3.md'), 'Notes\n');
  writeFileSync(
    join(dir, 'bin/gh'),
    `#!/bin/sh\necho "$*" >> '${log}'\n[ "$2" != view ] || exit ${options.entryExists ? 0 : 1}\n`,
  );
  chmodSync(join(dir, 'bin/gh'), 0o755);
  const result = spawnSync('bash', ['-e', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, TAG: 'v1.2.3' },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { status: result.status, output: result.stdout + result.stderr, calls };
}

describe('the release workflow', () => {
  const page = jobs.page;
  const publish = page?.steps?.find((step) => step.run?.includes('gh release'))?.run ?? '';

  it('adds the entry only after the images are published and verified', () => {
    expect(page?.needs).toBe('images');
    expect(page?.permissions).toEqual({ contents: 'write' });
  });

  it('adds an entry for the tag, with its notes', () => {
    const { status, calls } = runStep(publish, { notes: true });
    expect(status).toBe(0);
    expect(calls.at(-1)).toBe(
      'release create v1.2.3 --verify-tag --title v1.2.3 --notes-file docs/releases/v1.2.3.md',
    );
  });

  it('leaves an entry that is already there, so a run can be repeated', () => {
    const { status, calls } = runStep(publish, { notes: true, entryExists: true });
    expect(status).toBe(0);
    expect(calls).toEqual(['release view v1.2.3']);
  });

  it('refuses a tag with no notes before anything is built', () => {
    const check = jobs.tag?.steps?.find((step) => step.run?.includes('docs/releases'))?.run ?? '';
    expect(runStep(check, { notes: true }).status).toBe(0);
    const refused = runStep(check, {});
    expect(refused.status).toBe(1);
    expect(refused.output).toContain('docs/releases/v1.2.3.md');
  });
});
