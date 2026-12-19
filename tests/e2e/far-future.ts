/**
 * Which far-future day a test writes to, as a pure function, so the plan can
 * be checked without a browser (tests/unit/e2e-dates.test.ts). See dates.ts.
 */

/** Each spec's first year. Every block is BLOCK_YEARS long, and none overlap. */
export const YEARS = {
  'expenses-and-packs': 2096,
  reports: 2110,
  'daily-workflow': 2124,
  search: 2138,
  credit: 2152,
  shops: 2166,
  'shop-management': 2180,
} as const;

export type Spec = keyof typeof YEARS;

export const BLOCK_YEARS = 14;

/** Each worker's run of days within its spec's block. */
export const DAYS_PER_WORKER = 50;

/** The `call`th date (from 1) that worker `workerIndex` takes for `spec`. */
export function dateFor(spec: Spec, workerIndex: number, call: number): string {
  if (call < 1 || call > DAYS_PER_WORKER) {
    throw new Error(`${spec} asked for date ${call}; a worker has ${DAYS_PER_WORKER}.`);
  }
  const day = workerIndex * DAYS_PER_WORKER + call;
  return new Date(Date.UTC(YEARS[spec], 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}
