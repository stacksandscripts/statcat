import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * The product is called Statcat. Its earlier working name, and the error-code
 * prefix that came with it, must not survive anywhere in the repository: not
 * in code, docs, ops files, test names or file paths.
 *
 * The old name is assembled from parts so this file does not itself match.
 */

const OLD_NAME = ['dash', 'ound'].join('');
const OLD_CODE = new RegExp(`\\b${['D', 'H'].join('')}\\d{3}\\b`);

/** Generated, and its base64 integrity hashes can hold any run of letters. */
const SKIP_CODE_CHECK = new Set(['package-lock.json']);

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);

function text(file: string): string | null {
  try {
    const buffer = readFileSync(file);
    return buffer.subarray(0, 8000).includes(0) ? null : buffer.toString('utf8');
  } catch {
    return null;
  }
}

describe('product name', () => {
  it('finds files to scan', () => {
    expect(files).toContain('package.json');
  });

  it('is Statcat in the package and the app', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).name).toBe('statcat');
    expect(readFileSync('lib/settings/options.ts', 'utf8')).toContain(
      "export const PRODUCT_NAME = 'Statcat';",
    );
  });

  it('never uses the old name in a file path', () => {
    expect(files.filter((file) => file.toLowerCase().includes(OLD_NAME))).toEqual([]);
  });

  it('never uses the old name in a file', () => {
    const hits = files.filter((file) => text(file)?.toLowerCase().includes(OLD_NAME));
    expect(hits).toEqual([]);
  });

  it('never uses the old error-code prefix', () => {
    const hits = files.filter(
      (file) => !SKIP_CODE_CHECK.has(file) && OLD_CODE.test(text(file) ?? ''),
    );
    expect(hits).toEqual([]);
  });
});
