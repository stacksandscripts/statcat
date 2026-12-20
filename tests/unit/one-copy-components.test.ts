import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pageFrom } from '@/lib/paging';
import { matchesFilter } from '@/app/stock/count/count-row';

/**
 * Pieces of a form that several pages need are written once, in components/.
 * Each of these had been copied into the pages that used it: the message
 * under a settings-style form in six files, the double-submit key in over
 * twenty forms, the retire control in three. A page that writes its own copy
 * again fails here, and is pointed at the shared one.
 */
const sources = execFileSync('git', ['ls-files', 'app/**/*.tsx'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .map((file) => ({ file, text: readFileSync(file, 'utf8') }));

const holding = (pattern: RegExp) =>
  sources.filter(({ text }) => pattern.test(text)).map(({ file }) => file);

describe('a page does not write its own copy of', () => {
  it('the message under a settings-style form (components/feedback.tsx)', () => {
    expect(holding(/function Feedback\(/)).toEqual([]);
  });

  it('the double-submit key (components/key-field.tsx)', () => {
    expect(holding(/function KeyField\(/)).toEqual([]);
    // The delivery check's key doubles as its form's reset anchor, so it keeps its own input.
    expect(holding(/name="idempotencyKey"/)).toEqual(['app/deliveries/delivery-forms.tsx']);
  });

  it('a money chart tooltip (components/chart-tooltip.tsx)', () => {
    expect(holding(/className="chart-tooltip"/)).toEqual([]);
  });

  it('the retire control (components/retire-toggle.tsx)', () => {
    expect(holding(/Keep it on sale|Keep it in use/).sort()).toEqual(['app/stock/type-forms.tsx']);
    expect(holding(/<RetireToggle\b/).sort()).toEqual([
      'app/stock/stock-forms.tsx',
      'app/stock/type-forms.tsx',
    ]);
  });

  it('the write-off form (components/write-off.tsx)', () => {
    expect(holding(/Writing off…/)).toEqual([]);
  });

  it('the count of active filters (components/filter-count.tsx)', () => {
    expect(holding(/search-filter-count/)).toEqual([]);
  });

  it('reading the page number from the address (lib/paging.ts)', () => {
    expect(holding(/requestedPage/)).toEqual([]);
  });
});

describe('pageFrom', () => {
  it('reads a whole page number from 1, and 1 from anything else', () => {
    expect(pageFrom('3', 50)).toBe(3);
    for (const wrong of [undefined, '', '0', '-2', '1.5', 'two', ['2'], '1e400']) {
      expect(pageFrom(wrong, 50), String(wrong)).toBe(1);
    }
  });

  it('stops at the last page where the list knows it', () => {
    expect(pageFrom('9', 50, 4)).toBe(4);
    expect(pageFrom('2', 50, 4)).toBe(2);
    expect(pageFrom('2', 50, 0)).toBe(1);
  });

  it('never asks for an offset past a safe whole number', () => {
    expect(pageFrom(String(Number.MAX_SAFE_INTEGER), 50)).toBe(1);
  });
});

describe('the filter box over a count', () => {
  it('matches every word typed against the product and its variant', () => {
    const row = { label: 'Invented Brand House Tee', variantLabel: 'Medium' };
    expect(matchesFilter(row, '')).toBe(true);
    expect(matchesFilter(row, 'tee med')).toBe(true);
    expect(matchesFilter(row, 'tee large')).toBe(false);
    expect(matchesFilter({ label: 'Invented Tea', variantLabel: null }, 'TEA')).toBe(true);
  });
});
