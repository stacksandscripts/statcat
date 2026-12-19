import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import { endPool } from '@/lib/db/end-pool';
import { withDatabase } from '../fixtures/empty-install';

/**
 * Closing a pool before its scratch database goes.
 *
 * The first-run suite once failed on a green run: its teardown ended its pools
 * and dropped the database WITH (FORCE) straight after, the drop terminated a
 * backend whose client was still closing, and the "terminating connection"
 * error surfaced as an uncaught exception. The suites that drop without FORCE
 * have the same gap the other way round: the backend is still there, so the
 * drop can be refused.
 *
 * Each round fills a pool, closes it, then does what a teardown does next:
 * terminates every backend left on the database. Nothing should be left to
 * terminate, and nothing should reach the pool's error handler.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const SCRATCH = 'statcat_end_pool_test';
const ROUNDS = 20;

let admin: Pool;

const leftOver = `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`;

beforeAll(async () => {
  admin = new Pool({ connectionString: OWNER_URL, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
});

afterAll(async () => {
  await admin?.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin?.end();
});

describe('endPool', () => {
  it('returns only once every connection is gone, so a teardown interrupts none', async () => {
    const errors: unknown[] = [];
    let survivors = 0;

    for (let round = 0; round < ROUNDS; round += 1) {
      const pool = new Pool({ connectionString: withDatabase(OWNER_URL, SCRATCH), max: 3 });
      pool.on('error', (error) => errors.push(error));
      await Promise.all([1, 2, 3].map(() => pool.query('SELECT pg_sleep(0.01)')));
      expect(pool.totalCount).toBe(3);

      await endPool(pool);

      const { rows } = await admin.query(
        `SELECT pg_terminate_backend(pid) FROM (${leftOver}) AS backends`,
        [SCRATCH],
      );
      survivors += rows.length;
      // Give any interrupted client time to hear about it.
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(errors).toEqual([]);
    expect(survivors).toBe(0);
  });

  it('returns at once for a pool that never connected', async () => {
    const pool = new Pool({ connectionString: withDatabase(OWNER_URL, SCRATCH), max: 1 });
    await endPool(pool);
    expect(pool.ended).toBe(true);
  });
});
