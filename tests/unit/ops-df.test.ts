/**
 * Every `df` the ops scripts run must work with GNU df, which refuses -P
 * together with --output ("options -P and --output are mutually exclusive").
 * The backup drill caught this: the snapshot could not record how full the
 * drive was, and the storage check could not read the disk. This runs each
 * `df ... --output=...` invocation from the scripts against / and checks it
 * prints whole numbers.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SCRIPTS = ['ops/backup/snapshot.sh', 'ops/backup/storage.sh'];

function dfCalls(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => [...line.matchAll(/\bdf ([^|)"]*--output=[^|)"]*?)\s+"\$\w+"/g)])
    .map((match) => match[1]!.trim());
}

describe('df in the ops scripts', () => {
  for (const file of SCRIPTS) {
    it(`${file} runs df in a form GNU df accepts`, () => {
      const calls = dfCalls(file);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) {
        const out = execFileSync('df', [...args.split(/\s+/), '/'], { encoding: 'utf8' });
        const last = out.trim().split('\n').at(-1)!.trim();
        expect(last).toMatch(/^\d+%?(\s+\d+%?)*$/);
      }
    });
  }
});
