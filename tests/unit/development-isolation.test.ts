import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { sessionCookieName } from '@/lib/auth/session';
import {
  assertDevelopment,
  DEV_PORT,
  developmentProblems,
  E2E_PORT,
  PRODUCTION_DIR,
  PRODUCTION_PORT,
} from '@/lib/ports';

/**
 * Development never reaches production.
 *
 * They share the install machine. `.env` said PORT=3000, production's port, and the
 * end-to-end suite reused whatever already answered there, so a local run
 * would have driven the live app. These pin each separation: the ports, the
 * refusals in every tool that starts a server, the suite starting its own,
 * the compose project names, and the session cookie.
 */

const DEV_DIR = '/home/someone/statcat';

function run(command: string, args: string[], env: Record<string, string>) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
}

describe('the ports', () => {
  it('give each copy of the app its own', () => {
    expect(new Set([PRODUCTION_PORT, DEV_PORT, E2E_PORT]).size).toBe(3);
    // compose.prod.yaml and the Dockerfile run production on this one.
    expect(PRODUCTION_PORT).toBe(3000);
  });
});

describe('developmentProblems', () => {
  it('accepts the development port in the development checkout', () => {
    expect(developmentProblems('x', { port: DEV_PORT, cwd: DEV_DIR })).toEqual([]);
    expect(developmentProblems('x', { port: E2E_PORT, cwd: DEV_DIR })).toEqual([]);
  });

  it("refuses production's port", () => {
    expect(developmentProblems('x', { port: 3000, cwd: DEV_DIR })).toEqual([
      "x would use port 3000, which is production's.",
    ]);
  });

  it('refuses the production checkout and anything inside it', () => {
    for (const cwd of [PRODUCTION_DIR, `${PRODUCTION_DIR}/ops/backup`]) {
      expect(developmentProblems('x', { port: DEV_PORT, cwd }), cwd).toEqual([
        'x is running in /opt/statcat, the production checkout.',
      ]);
    }
  });

  it('does not mistake a neighbouring directory for production', () => {
    expect(developmentProblems('x', { port: DEV_PORT, cwd: '/opt/statcat-dev' })).toEqual([]);
  });

  it('reports every problem at once', () => {
    expect(() => assertDevelopment('the suite', { port: 3000, cwd: PRODUCTION_DIR })).toThrowError(
      /Refusing to start the suite[\s\S]*port 3000[\s\S]*\/opt\/statcat, the production/,
    );
  });
});

describe('the tools that start a server', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts as Record<
    string,
    string
  >;

  it('go through the guard', () => {
    expect(scripts.dev).toMatch(/scripts\/dev\.ts$/);
    expect(scripts.start).toMatch(/scripts\/start-standalone\.mjs$/);
  });

  it("npm run dev refuses production's port", () => {
    const result = run('npm', ['run', '--silent', 'dev'], { PORT: '3000' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Refusing to start the development server/);
  });

  it("npm run start refuses production's port, and does not default to it", () => {
    const refused = run('npm', ['run', '--silent', 'start'], { PORT: '3000' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/Refusing to start the standalone server/);

    // server.js falls back to 3000 when PORT is unset, so the script must set it.
    const source = readFileSync('scripts/start-standalone.mjs', 'utf8');
    expect(source).toMatch(/PORT: String\(port\)/);
  });
});

describe('the end-to-end suite', () => {
  const config = readFileSync('playwright.config.ts', 'utf8');

  it("refuses production's port before it touches anything", () => {
    const result = run('npx', ['playwright', 'test', '--list'], { E2E_PORT: '3000' });
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/Refusing to start the end-to-end suite/);
  });

  it('starts its own server and never reuses one', () => {
    // Reusing whatever answered meant driving production, or the development
    // server and its database.
    expect(config).toMatch(/reuseExistingServer: false/);
    expect(config).not.toMatch(/reuseExistingServer: !/);
  });

  it('ignores PORT, which .env.test copies from .env', () => {
    expect(config).toMatch(/process\.env\.E2E_PORT \?\? E2E_PORT/);
    expect(config).not.toMatch(/process\.env\.PORT/);
    expect(config).toMatch(/PORT: String\(port\)/);
  });
});

describe('the compose projects', () => {
  const name = (file: string) => (parse(readFileSync(file, 'utf8')) as { name?: string }).name;

  it('are pinned, so neither depends on the directory it runs from', () => {
    // Unpinned, compose.yaml run in /opt/statcat became project "statcat", and
    // its db service would have replaced production's and mounted its volume.
    expect(name('compose.prod.yaml')).toBe('statcat');
    expect(name('compose.yaml')).toBe('statcat-dev');
  });

  it("differ, so development never shares production's containers or volume", () => {
    // Both were "statcat" after the rename: one project, one db container and
    // one statcat_db_data volume between development and a pilot install.
    expect(name('compose.yaml')).not.toBe(name('compose.prod.yaml'));
  });
});

describe('the session cookie', () => {
  it('keeps the name production has always used, so no one is signed out', () => {
    expect(sessionCookieName('production')).toBe('__Host-statcat_session');
  });

  it('has another name on the development server', () => {
    // Cookies are per host, not per port. Under one name, signing in to
    // development replaced the production session in the same browser.
    expect(sessionCookieName('development')).toBe('__Host-statcat_dev_session');
    expect(sessionCookieName(undefined)).not.toBe(sessionCookieName('production'));
  });
});
