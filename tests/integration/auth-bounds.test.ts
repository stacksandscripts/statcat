import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import process from 'node:process';
import { recordAuthEvent } from '@/lib/auth/service';
import { closeDatabase } from '@/lib/db/client';

/**
 * Nothing unbounded in the authentication trail.
 *
 * auth_events is append-only — nothing can delete from it — and every failed
 * sign-in writes a row. The second review found the email in those rows was
 * never length-checked while the sign-in action accepted multi-megabyte
 * bodies, so a looping script could fill the disk with rows the application
 * can never remove. These pin both halves: the application trims what it
 * records, and the database refuses anything that slips past.
 *
 * Each test runs in a transaction that is rolled back, so nothing is left in a
 * table that cannot be cleaned.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
let owner: Pool;

beforeAll(() => {
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
});

afterAll(async () => {
  await owner.end();
  await closeDatabase();
});

async function inRollback<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('the authentication trail', () => {
  it('trims what the application records', async () => {
    await inRollback(async (client) => {
      await recordAuthEvent(client, 'login_failure', {
        emailAttempted: `${'x'.repeat(5000)}@example.test`,
        detail: 'd'.repeat(5000),
        meta: { userAgent: 'u'.repeat(5000), ipAddress: '1'.repeat(500) },
      });
      const { rows } = await client.query<{ e: number; d: number; u: number; i: number }>(
        `SELECT length(email_attempted) e, length(detail) d, length(user_agent) u,
                length(ip_address) i
           FROM auth_events ORDER BY id DESC LIMIT 1`,
      );
      expect(rows[0]).toEqual({ e: 320, d: 1000, u: 512, i: 100 });
    });
  });

  it('is refused by the database when something longer gets past the application', async () => {
    await inRollback(async (client) => {
      await expect(
        client.query(
          `INSERT INTO auth_events (event, email_attempted) VALUES ('login_failure', $1)`,
          ['e'.repeat(321)],
        ),
      ).rejects.toThrow(/auth_events_email_attempted_len/);
    });
  });

  it('bounds the session columns too', async () => {
    await inRollback(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO app_users (email, role, status) VALUES ('bounds@authtest.local', 'member', 'active')
         RETURNING id`,
      );
      await expect(
        client.query(
          `INSERT INTO sessions (token_hash, user_id, expires_at, absolute_expires_at, user_agent)
           VALUES ('h', $1, now() + interval '1 hour', now() + interval '1 day', $2)`,
          [rows[0]!.id, 'u'.repeat(513)],
        ),
      ).rejects.toThrow(/sessions_user_agent_len/);
    });
  });
});
