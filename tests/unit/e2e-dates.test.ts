import { describe, expect, it } from 'vitest';
import { BLOCK_YEARS, DAYS_PER_WORKER, YEARS, dateFor } from '../e2e/far-future';

/**
 * The end-to-end specs write to far-future days that no two tests in a run
 * may share. They used to overlap: one spec's random range ran decades into
 * the next spec's years, so an entry could already be on "its" day.
 */

const blocks = Object.entries(YEARS).sort(([, a], [, b]) => a - b);

describe('the far-future dates the specs write to', () => {
  it('give each spec its own block of years', () => {
    for (let i = 1; i < blocks.length; i++) {
      expect(blocks[i]![1], blocks[i]![0]).toBeGreaterThanOrEqual(blocks[i - 1]![1] + BLOCK_YEARS);
    }
  });

  it('fit a hundred workers inside each block', () => {
    for (const [spec] of blocks) {
      const last = dateFor(spec as keyof typeof YEARS, 99, DAYS_PER_WORKER);
      expect(Number(last.slice(0, 4)), spec).toBeLessThan(
        YEARS[spec as keyof typeof YEARS] + BLOCK_YEARS,
      );
    }
  });

  it('stay after the sweep cut-off and clear of mobile.spec.ts in 2199', () => {
    expect(blocks[0]![1]).toBeGreaterThanOrEqual(2090);
    expect(blocks.at(-1)![1] + BLOCK_YEARS).toBeLessThan(2199);
  });

  it('give every worker and every call its own day', () => {
    const seen = new Set<string>();
    for (let worker = 0; worker < 10; worker++) {
      for (let call = 1; call <= DAYS_PER_WORKER; call++)
        seen.add(dateFor('reports', worker, call));
    }
    expect(seen.size).toBe(10 * DAYS_PER_WORKER);
  });

  it('refuses more dates than a worker has, rather than spilling into the next', () => {
    expect(() => dateFor('reports', 0, DAYS_PER_WORKER + 1)).toThrow(/a worker has 50/);
  });
});
