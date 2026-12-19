import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import { getUpdateNotice } from '@/lib/release/notice';
import { closeDatabase } from '@/lib/db/client';

/**
 * release_checks, as ops/update-check writes it and Settings reads it.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
let owner: Pool;
let app: Pool;

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 1 });
  app = new Pool({ connectionString: process.env.DATABASE_URL!, max: 1 });
  await owner.query('DELETE FROM release_checks');
});

afterAll(async () => {
  await owner.query('DELETE FROM release_checks');
  await owner.end();
  await app.end();
  await closeDatabase();
});

describe('release_checks', () => {
  it('refuses anything but a release version, and a result that contradicts its status', async () => {
    const insert = (current: string, latest: string | null, status: string) =>
      owner.query(
        'INSERT INTO release_checks (current_version, latest_version, status) VALUES ($1, $2, $3)',
        [current, latest, status],
      );
    await expect(insert('dev', 'v1.0.0', 'ok')).rejects.toThrow(/release_checks_versions_valid/);
    await expect(insert('v1.0.0', 'v1.0.0; drop', 'ok')).rejects.toThrow(
      /release_checks_versions_valid/,
    );
    await expect(insert('v1.0.0', null, 'ok')).rejects.toThrow(/release_checks_latest_when_ok/);
    await expect(insert('v1.0.0', 'v1.1.0', 'failed')).rejects.toThrow(
      /release_checks_latest_when_ok/,
    );
    await expect(insert('v1.0.0', null, 'maybe')).rejects.toThrow(/release_checks_status_valid/);
  });

  it('cannot be written by the application role', async () => {
    await expect(
      app.query(
        "INSERT INTO release_checks (current_version, latest_version, status) VALUES ('v1.0.0', 'v1.0.0', 'ok')",
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('gives Settings the newest successful result and the state of the last check', async () => {
    await owner.query(
      `INSERT INTO release_checks (checked_at, current_version, latest_version, status, detail) VALUES
         (now() - interval '8 days', 'v1.0.0', 'v1.1.0', 'ok', null),
         (now() - interval '1 day', 'v1.0.0', null, 'failed', 'could not reach the registry')`,
    );
    const previous = process.env.STATCAT_VERSION;
    process.env.STATCAT_VERSION = 'v1.0.0';
    try {
      const notice = await getUpdateNotice();
      expect(notice.running).toBe('v1.0.0');
      expect(notice.latest).toBe('v1.1.0');
      expect(notice.available).toBe(true);
      expect(notice.checks).toBe('failing');
      expect(notice.lastCheckedAt!.getTime()).toBeGreaterThan(notice.lastSucceededAt!.getTime());
    } finally {
      if (previous === undefined) delete process.env.STATCAT_VERSION;
      else process.env.STATCAT_VERSION = previous;
    }
  });
});
