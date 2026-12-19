import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * README.md is the front page of the repository and the first thing on the
 * default branch. Its Commands table must list every npm script, and every
 * relative link and backticked path in it must point at something that exists.
 */

const text = readFileSync('README.md', 'utf8');
const scripts = Object.keys(
  (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts,
);

/** Paths it names that are, by design, not in the repository. */
const NOT_IN_REPO = ['.env', '.env.test', '/opt/statcat'];

const commandsSection = text.split(/^## Commands$/m)[1]?.split(/^## /m)[0] ?? '';
const listed = new Set(
  [...commandsSection.matchAll(/^\| `npm (?:run )?([\w:-]+)`/gm)].map((match) => match[1]!),
);

const links = [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
  .map((match) => match[1]!)
  .filter((target) => !/^[a-z]+:/.test(target));

const paths = [...text.matchAll(/`([^`\s<>]+)`/g)]
  .map((match) => match[1]!)
  .filter((token) =>
    /^[\w.-]+(\/[\w.[\]-]*)+$|^[\w.-]+\.(md|ts|tsx|sql|ya?ml|json|css|sh)$/.test(token),
  )
  .filter((token) => !NOT_IN_REPO.includes(token));

describe('README.md', () => {
  it('has a Commands table', () => {
    expect(listed.size).toBeGreaterThan(10);
  });

  it.each(scripts)('lists npm run %s under Commands', (script) => {
    expect(listed.has(script)).toBe(true);
  });

  it.each([...new Set(links)])('links to %s, which exists', (target) => {
    expect(existsSync(join(dirname('README.md'), target))).toBe(true);
  });

  it.each([...new Set(paths)])('names %s, which exists', (path) => {
    expect(existsSync(path)).toBe(true);
  });

  it('opens with the Statcat logo, from a file that exists', () => {
    const image = /<img src="([^"]+)" alt="Statcat"/.exec(text.slice(0, 300));
    expect(image?.[1]).toBe('public/brand/statcat-logo.png');
    expect(existsSync(image![1]!)).toBe(true);
  });

  it('says what Statcat does and how it runs before the developer sections', () => {
    const does = text.indexOf('## What it does');
    const runs = text.indexOf('## How it runs');
    expect(does).toBeGreaterThan(0);
    expect(runs).toBeGreaterThan(does);
    expect(text.indexOf('## Requirements')).toBeGreaterThan(runs);
  });
});
