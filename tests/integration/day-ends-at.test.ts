import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { todayIn } from '@/lib/reporting/today-in';

/**
 * The hour the business's day ends (migration 0048). A club open until 4am
 * sets 6, so a sale entered at 4am is still the night before's: the database
 * (business_day_at, business_today) and the app (todayIn) reckon the same day,
 * and the latest date an entry may take (SC040) moves with it.
 *
 * Everything runs in a transaction that is rolled back, so the shared test
 * database keeps whatever settings it had.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let pool: Pool;

beforeAll(() => {
  pool = new Pool({ connectionString: OWNER_URL, max: 1 });
});

afterAll(async () => {
  await pool.end();
});

/** Runs as the business's owner inside a transaction that is rolled back. */
async function inRollback(fn: (c: PoolClient) => Promise<void>): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const owner = randomUUID();
    await c.query(`INSERT INTO app_users (id, email, role) VALUES ($1, $2, 'owner')`, [
      owner,
      `day-end-${owner}@authtest.local`,
    ]);
    await c.query(`SELECT set_config('app.actor_id', $1, true)`, [owner]);
    await c.query(`SELECT set_config('app.actor_role', 'owner', true)`);
    await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

/** Saves the business's timezone and the hour its day ends. */
async function settle(c: PoolClient, timezone: string, hour: number) {
  await c.query(
    `INSERT INTO business_settings (id, name, timezone, day_ends_hour)
     VALUES (1, 'Invented Night Co', $1, $2)
     ON CONFLICT (id) DO UPDATE SET timezone = EXCLUDED.timezone,
                                    day_ends_hour = EXCLUDED.day_ends_hour`,
    [timezone, hour],
  );
}

async function dayAt(c: PoolClient, at: string): Promise<string> {
  const { rows } = await c.query<{ day: string }>(
    'SELECT business_day_at($1::timestamptz)::text AS day',
    [at],
  );
  return rows[0]!.day;
}

/**
 * A fixed-offset zone where it is now about 3am, so that a day ending at 6
 * is still yesterday's for the next three hours, however the suite is timed.
 * Etc/GMT+N is N hours BEHIND UTC (POSIX signs).
 */
function zoneAtThreeAm(now = new Date()): string {
  const behind = (now.getUTCHours() - 3 + 24) % 24; // hours behind UTC for 3am
  const offset = behind > 12 ? behind - 24 : behind; // keep within -12..+12
  if (offset === 0) return 'Etc/GMT';
  return offset > 0 ? `Etc/GMT+${offset}` : `Etc/GMT${offset}`;
}

describe('the business day in the database (migration 0048)', () => {
  it('ends at midnight until the owner says otherwise', async () => {
    await inRollback(async (c) => {
      await settle(c, 'America/New_York', 0);
      // 4am in New York on the 20th (09:00 UTC) is the 20th.
      expect(await dayAt(c, '2031-03-20T09:00:00Z')).toBe('2031-03-20');
    });
  });

  it('keeps the hours before the day ends on the day before', async () => {
    await inRollback(async (c) => {
      await settle(c, 'America/New_York', 6);
      // 4am in New York on the 20th is still the 19th's night.
      expect(await dayAt(c, '2031-03-20T08:00:00Z')).toBe('2031-03-19');
      // 5:59am still is; 6am is the 20th.
      expect(await dayAt(c, '2031-03-20T09:59:59Z')).toBe('2031-03-19');
      expect(await dayAt(c, '2031-03-20T10:00:00Z')).toBe('2031-03-20');
      // Late evening is that evening's day.
      expect(await dayAt(c, '2031-03-21T03:30:00Z')).toBe('2031-03-20');
    });
  });

  it('reckons by the clock on the wall, across a change of the clocks', async () => {
    await inRollback(async (c) => {
      await settle(c, 'America/New_York', 6);
      // New York springs forward at 2am on 9 March 2031: 5:30am is 09:30 UTC.
      expect(await dayAt(c, '2031-03-09T09:30:00Z')).toBe('2031-03-08');
      expect(await dayAt(c, '2031-03-09T10:00:00Z')).toBe('2031-03-09');
      // And falls back on 2 November 2031: 5:30am is 10:30 UTC.
      expect(await dayAt(c, '2031-11-02T10:30:00Z')).toBe('2031-11-01');
      expect(await dayAt(c, '2031-11-02T11:00:00Z')).toBe('2031-11-02');
    });
  });

  it('agrees with the day the app reckons, hour by hour', async () => {
    await inRollback(async (c) => {
      await settle(c, 'Australia/Adelaide', 5);
      for (let hour = 0; hour < 48; hour += 1) {
        const at = new Date(Date.UTC(2031, 9, 4, hour, 30));
        expect(await dayAt(c, at.toISOString())).toBe(todayIn('Australia/Adelaide', at, 5));
      }
    });
  });

  it('refuses an hour the day cannot end at', async () => {
    await inRollback(async (c) => {
      await settle(c, 'UTC', 0);
      await c.query('SAVEPOINT attempt');
      await expect(
        c.query('UPDATE business_settings SET day_ends_hour = 12 WHERE id = 1'),
      ).rejects.toMatchObject({ code: '23514' });
      await c.query('ROLLBACK TO SAVEPOINT attempt');
      await expect(
        c.query('UPDATE business_settings SET day_ends_hour = -1 WHERE id = 1'),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('the latest date an entry may take follows the business day (SC040)', () => {
  it('counts from the night before until the day ends', async () => {
    await inRollback(async (c) => {
      const zone = zoneAtThreeAm();
      const calendar = todayIn(zone);
      const shop = await c.query<{ id: number }>(
        `INSERT INTO shops (name) VALUES ($1) RETURNING id::int AS id`,
        [`Night ${randomUUID().slice(0, 8)}`],
      );
      // Nothing may be dated past today.
      await c.query(`SELECT set_config('statcat.entry_days_ahead', '0', true)`);
      const enter = `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
                     VALUES ($1, $2::date, 100)`;

      // Ending at midnight, 3am is already the calendar day.
      await settle(c, zone, 0);
      const { rows: midnight } = await c.query<{ day: string }>(
        'SELECT business_today()::text AS day',
      );
      expect(midnight[0]!.day).toBe(calendar);
      await c.query('SAVEPOINT a');
      await c.query(enter, [shop.rows[0]!.id, calendar]);
      await c.query('ROLLBACK TO SAVEPOINT a');

      // Ending at 6, 3am is still last night, and the calendar day is ahead.
      await settle(c, zone, 6);
      const { rows: six } = await c.query<{ day: string }>('SELECT business_today()::text AS day');
      const lastNight = todayIn(zone, new Date(), 6);
      expect(six[0]!.day).toBe(lastNight);
      expect(lastNight < calendar).toBe(true);
      await c.query('SAVEPOINT b');
      await expect(c.query(enter, [shop.rows[0]!.id, calendar])).rejects.toMatchObject({
        code: 'SC040',
      });
      await c.query('ROLLBACK TO SAVEPOINT b');
      await c.query(enter, [shop.rows[0]!.id, lastNight]);
    });
  });
});
