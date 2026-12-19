import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { readFileSync } from 'node:fs';
import process from 'node:process';

/**
 * When the backup drive reminder speaks up.
 *
 * The drive lives away from the install machine, so nothing fails when it is forgotten —
 * the snapshot simply never starts. drive-reminder.sh runs this query daily
 * and emails whenever it returns anything. Each case runs in a transaction that
 * is rolled back, so the history other tests see is untouched.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const QUERY = readFileSync('ops/backup/drive-overdue.sql', 'utf8');

let owner: Pool;

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
});

afterAll(async () => {
  await owner.end();
});

/** Runs the reminder's query against a history made of exactly these rows. */
async function overdueWith(
  rows: { repo: number; kind: string; status: string; daysAgo: number }[],
): Promise<string> {
  const client: PoolClient = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM backup_runs');
    for (const row of rows) {
      await client.query(
        `INSERT INTO backup_runs (repo, kind, status, started_at, finished_at)
         VALUES ($1, $2, $3, now() - make_interval(days => $4), now() - make_interval(days => $4))`,
        [row.repo, row.kind, row.status, row.daysAgo],
      );
    }
    const { rows: result } = await client.query<{ case: string }>(QUERY);
    return result[0]!.case;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('the backup drive reminder', () => {
  it('stays quiet while the last snapshot is under eight days old', async () => {
    expect(
      await overdueWith([{ repo: 1, kind: 'snapshot', status: 'succeeded', daysAgo: 7 }]),
    ).toBe('');
  });

  it('speaks up once it is older, naming the date', async () => {
    const answer = await overdueWith([
      { repo: 1, kind: 'snapshot', status: 'succeeded', daysAgo: 9 },
    ]);
    expect(answer).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('says never when there has never been one', async () => {
    expect(await overdueWith([])).toBe('never');
  });

  it('does not count a snapshot that failed its check', async () => {
    // A failed snapshot is not a backup, however recent.
    expect(
      await overdueWith([
        { repo: 1, kind: 'snapshot', status: 'failed', daysAgo: 0 },
        { repo: 1, kind: 'snapshot', status: 'succeeded', daysAgo: 20 },
      ]),
    ).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('is not satisfied by a Backblaze backup', async () => {
    // Backblaze being current says nothing about whether the drive is.
    expect(await overdueWith([{ repo: 2, kind: 'full', status: 'succeeded', daysAgo: 0 }])).toBe(
      'never',
    );
  });
});
