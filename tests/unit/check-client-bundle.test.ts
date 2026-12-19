import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The post-build check, run for real against a built-looking folder.
 *
 * A filesystem call the build could not resolve once made it trace the whole
 * project into the standalone server output, ops/secrets included. The build
 * said so in one warning line and still succeeded; this is what fails CI.
 */

const SCRIPT = resolve('scripts/check-client-bundle.ts');
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'statcat-build-'));
  mkdirSync(join(root, '.next/static/chunks'), { recursive: true });
  writeFileSync(join(root, '.next/static/chunks/app.js'), 'console.log("hello")');
  mkdirSync(join(root, '.next/standalone/node_modules'), { recursive: true });
  writeFileSync(join(root, '.next/standalone/server.js'), '');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function check() {
  return spawnSync('node', ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });
}

describe('the standalone server output', () => {
  it('passes when it holds only the server', () => {
    expect(check().status).toBe(0);
  });

  it.each(['ops', 'docs', 'tests', 'lib'])('fails when the project’s %s/ was traced in', (dir) => {
    mkdirSync(join(root, '.next/standalone', dir));
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`.next/standalone/${dir} was traced into the server output`);
  });

  it('still fails on a .env readable beyond its owner', () => {
    writeFileSync(join(root, '.next/standalone/.env'), 'X=1');
    chmodSync(join(root, '.next/standalone/.env'), 0o644);
    expect(check().status).toBe(1);
  });
});
