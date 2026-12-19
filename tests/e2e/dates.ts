import { test } from '@playwright/test';
import { dateFor, type Spec } from './far-future';

/**
 * Far-future business dates that no two tests in a run can share.
 *
 * Business rows cannot be hard-deleted, so every spec writes to dates no real
 * day will reach, and the global setup sweeps them before each run. What it
 * cannot sweep is a collision inside a run. Each spec used to start from its
 * own year plus a random run number times thirty days, which reached decades
 * past its start: daily-workflow's and search's 2098 range ran through the
 * reports, credit and shops years, so one spec could find another's entry on
 * "its" day and the retry would quietly absorb it.
 *
 * Now each spec has a block of years to itself, and each worker a run of days
 * within it. workerIndex is unique for every worker a run starts, retries
 * included, so neither a parallel worker nor a retry lands on a day another
 * has written. The blocks are in far-future.ts.
 */

const calls: Partial<Record<Spec, number>> = {};

export function farFutureDate(spec: Spec): string {
  calls[spec] = (calls[spec] ?? 0) + 1;
  return dateFor(spec, test.info().workerIndex, calls[spec]);
}
