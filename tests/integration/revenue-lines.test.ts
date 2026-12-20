import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase, getPool } from '@/lib/db/client';
import { listRevenueLines } from '@/lib/revenue/lines';
import {
  closePeriod,
  correctCounterRevenue,
  recordCounterRevenue,
  reopenPeriod,
  voidRow,
} from '@/lib/revenue/mutations';
import { getDay, getRecentDays } from '@/lib/revenue/queries';
import { getReport } from '@/lib/reporting/queries';
import { withActor } from '@/lib/db/tx';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Counter revenue counted in lines, as South counts Window and Floor.
 *
 * The day keeps one counter figure, which everything else reads, and the lines
 * say how it splits. What must hold is that the two never disagree, whoever
 * writes them, and that line rows obey every rule a day's row does.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shop: number;
let other: number;
let windowLine: number;
let floorLine: number;
let otherLine: number;
let member: Principal;
let admin: Principal;
const users: string[] = [];

let counter = 0;
function nextDate(): string {
  counter += 1;
  return new Date(Date.UTC(2153, 0, 1) + counter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: 'member' | 'admin'): Promise<Principal> {
  const email = `lines-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  users.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [name],
  );
  return Number(rows[0]!.id);
}

async function makeLine(shopId: number, name: string, sortOrder: number): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
     VALUES ($1, $2, lower($2), $3) RETURNING id`,
    [shopId, name, sortOrder],
  );
  return Number(rows[0]!.id);
}

const input = (businessDate: string, amountCents: number) => ({
  businessDate,
  amountCents,
  notes: null,
  idempotencyKey: randomUUID(),
});

/** A line row's amount and version, straight from the table. */
async function lineRow(dayId: number, lineId: number) {
  const { rows } = await owner.query<{ amount_cents: string; version: number }>(
    'SELECT amount_cents, version FROM counter_revenue_lines WHERE daily_revenue_id = $1 AND line_id = $2',
    [dayId, lineId],
  );
  return rows[0] && { amountCents: Number(rows[0].amount_cents), version: rows[0].version };
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  shop = await makeShop('Lines shop');
  other = await makeShop('Lines other shop');
  // Added out of order, to show the list follows sort_order.
  floorLine = await makeLine(shop, 'Floor', 20);
  windowLine = await makeLine(shop, 'Window', 10);
  otherLine = await makeLine(other, 'Elsewhere', 10);
  member = await makeUser('member');
  admin = await makeUser('admin');
});

afterAll(async () => {
  const shops = [shop, other];
  for (const table of ['counter_revenue_lines', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('DELETE FROM revenue_lines WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR table_name = 'shops' AND row_id = ANY($1::text[])`,
    [shops.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [users]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('a shop that counts in lines', () => {
  it('lists its lines in the order it counts them, and no other shop has them', async () => {
    expect(await listRevenueLines(shop)).toEqual([
      { id: windowLine, name: 'Window' },
      { id: floorLine, name: 'Floor' },
    ]);
    expect((await listRevenueLines(other)).map((line) => line.id)).toEqual([otherLine]);
  });

  it('records the day as the sum of its lines, and reads both back', async () => {
    const date = nextDate();
    const lines = [
      { lineId: windowLine, amountCents: 120_000 },
      { lineId: floorLine, amountCents: 30_000 },
    ];
    await recordCounterRevenue(member, shop, input(date, 150_000), lines);

    const day = await getDay(shop, date);
    expect(day.counterRevenueCents).toBe(150_000);
    expect(day.counterRevenue!.lines).toEqual(
      lines.map((line) => ({ ...line, taxCents: 0, taxPercent: 0, heldCents: 0 })),
    );
  });

  it('corrects only the lines that changed, and keeps the day equal to them', async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(member, shop, input(date, 3_000), [
      { lineId: windowLine, amountCents: 1_000 },
      { lineId: floorLine, amountCents: 2_000 },
    ]);
    const before = (await getDay(shop, date)).counterRevenue!;

    await correctCounterRevenue(
      admin,
      shop,
      id,
      before.version,
      5_000,
      null,
      date,
      [
        { lineId: windowLine, amountCents: 3_000 },
        { lineId: floorLine, amountCents: 2_000 },
      ],
      'Correcting a test entry',
    );

    expect((await getDay(shop, date)).counterRevenueCents).toBe(5_000);
    expect(await lineRow(id, windowLine)).toEqual({ amountCents: 3_000, version: 2 });
    // Unchanged, so not rewritten: its history says nothing happened to it.
    expect(await lineRow(id, floorLine)).toEqual({ amountCents: 2_000, version: 1 });
  });

  it('refuses lines that do not add up, before anything is written', async () => {
    const date = nextDate();
    await expect(
      recordCounterRevenue(member, shop, input(date, 999), [
        { lineId: windowLine, amountCents: 1 },
        { lineId: floorLine, amountCents: 1 },
      ]),
    ).rejects.toThrow('Counter lines add up to 2, not the 999 recorded.');
    expect((await getDay(shop, date)).counterRevenue).toBeNull();
  });

  it('refuses another shop’s line', async () => {
    await expect(
      recordCounterRevenue(member, shop, input(nextDate(), 5), [
        { lineId: otherLine, amountCents: 5 },
      ]),
    ).rejects.toMatchObject({ constraint: 'counter_revenue_lines_line_fk' });
  });

  it('holds the day and its lines together in the database, whoever writes them', async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(member, shop, input(date, 300), [
      { lineId: windowLine, amountCents: 100 },
      { lineId: floorLine, amountCents: 200 },
    ]);

    // As the schema owner, past every application check: a line changed alone...
    await expect(
      owner.query(
        'UPDATE counter_revenue_lines SET amount_cents = 150 WHERE daily_revenue_id = $1 AND line_id = $2',
        [id, windowLine],
      ),
    ).rejects.toMatchObject({ code: 'SC007' });
    // ...and the day changed alone.
    await expect(
      owner.query('UPDATE daily_revenue SET amount_cents = 1 WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC007' });

    // Both together, in one transaction, is a correction.
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE daily_revenue SET amount_cents = 350 WHERE id = $1', [id]);
      await client.query(
        'UPDATE counter_revenue_lines SET amount_cents = 150 WHERE daily_revenue_id = $1 AND line_id = $2',
        [id, windowLine],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect((await getDay(shop, date)).counterRevenueCents).toBe(350);
  });

  it("pins a line row to its day's shop and date", async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(member, shop, input(date, 10), [
      { lineId: windowLine, amountCents: 5 },
      { lineId: floorLine, amountCents: 5 },
    ]);
    await expect(
      owner.query(
        'UPDATE counter_revenue_lines SET business_date = $2 WHERE daily_revenue_id = $1',
        [id, nextDate()],
      ),
    ).rejects.toMatchObject({ constraint: 'counter_revenue_lines_day_fk' });
  });

  it('keeps a closed day closed, lines included', async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(member, shop, input(date, 20), [
      { lineId: windowLine, amountCents: 10 },
      { lineId: floorLine, amountCents: 10 },
    ]);
    const periodId = await closePeriod(admin, shop, date, date, null);

    // A member can no longer correct at all (corrections.test.ts), so the
    // database's own rule is proven by writing as a member past the
    // application: the day and a line together, as a correction would.
    await expect(
      withActor(member, async (client) => {
        await client.query('UPDATE daily_revenue SET amount_cents = 30 WHERE id = $1', [id]);
        await client.query(
          'UPDATE counter_revenue_lines SET amount_cents = 20 WHERE daily_revenue_id = $1 AND line_id = $2',
          [id, windowLine],
        );
      }),
    ).rejects.toMatchObject({ code: 'SC001' });
    expect(await lineRow(id, windowLine)).toEqual({ amountCents: 10, version: 1 });

    // An administrator is refused too (migration 0003), until it is reopened.
    const { version } = (await getDay(shop, date)).counterRevenue!;
    const recount = () =>
      correctCounterRevenue(
        admin,
        shop,
        id,
        version,
        30,
        null,
        date,
        [
          { lineId: windowLine, amountCents: 20 },
          { lineId: floorLine, amountCents: 10 },
        ],
        'Recounted after closing',
      );
    await expect(recount()).rejects.toMatchObject({ name: 'ClosedPeriodError' });
    expect(await lineRow(id, windowLine)).toEqual({ amountCents: 10, version: 1 });

    await reopenPeriod(admin, shop, periodId);
    await recount();
    expect(await lineRow(id, windowLine)).toEqual({ amountCents: 20, version: 2 });
  });

  it('records who changed a line, and never lets the application delete one', async () => {
    const date = nextDate();
    const id = await recordCounterRevenue(member, shop, input(date, 40), [
      { lineId: windowLine, amountCents: 20 },
      { lineId: floorLine, amountCents: 20 },
    ]);
    const { rows } = await owner.query<{ actor_id: string }>(
      `SELECT actor_id FROM revenue_audit
        WHERE table_name = 'counter_revenue_lines' AND row_after ->> 'daily_revenue_id' = $1`,
      [String(id)],
    );
    expect(rows.map((row) => row.actor_id)).toEqual([member.id, member.id]);

    await expect(
      getPool().query('DELETE FROM counter_revenue_lines WHERE daily_revenue_id = $1', [id]),
    ).rejects.toMatchObject({ code: '42501' }); // permission denied
  });
});

describe('a shop without lines', () => {
  it('records one figure, exactly as before', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, other, input(date, 7_000));
    const day = await getDay(other, date);
    expect(day.counterRevenueCents).toBe(7_000);
    expect(day.counterRevenue!.lines).toEqual([]);
  });
});

describe('reports for a shop that counts in lines', () => {
  it('total each line by period and over the range, leaving voided days out', async () => {
    // Three days in one week: two kept, one voided.
    const first = nextDate();
    const second = nextDate();
    const voided = nextDate();
    await recordCounterRevenue(member, shop, input(first, 1_500), [
      { lineId: windowLine, amountCents: 1_000 },
      { lineId: floorLine, amountCents: 500 },
    ]);
    await recordCounterRevenue(member, shop, input(second, 250), [
      { lineId: windowLine, amountCents: 200 },
      { lineId: floorLine, amountCents: 50 },
    ]);
    const gone = await recordCounterRevenue(member, shop, input(voided, 9_000), [
      { lineId: windowLine, amountCents: 4_500 },
      { lineId: floorLine, amountCents: 4_500 },
    ]);
    await voidRow(admin, shop, 'daily_revenue', gone, 1, 'Entered twice', voided);

    const byDay = await getReport(shop, first, voided, 'day');
    expect(byDay.lines).toEqual([
      { id: windowLine, name: 'Window' },
      { id: floorLine, name: 'Floor' },
    ]);
    expect(byDay.periods.map((period) => period.lineCents)).toEqual([
      { [windowLine]: 1_000, [floorLine]: 500 },
      { [windowLine]: 200, [floorLine]: 50 },
      {},
    ]);
    expect(byDay.totals.lineCents).toEqual({ [windowLine]: 1_200, [floorLine]: 550 });
    expect(byDay.totals.counterRevenueCents).toBe(1_750);

    const whole = await getReport(shop, first, voided, 'year');
    expect(whole.periods[0]!.lineCents).toEqual({ [windowLine]: 1_200, [floorLine]: 550 });

    const recent = await getRecentDays(shop, 3, voided);
    expect(recent.map((day) => day.lineCents)).toEqual([
      {},
      { [windowLine]: 200, [floorLine]: 50 },
      { [windowLine]: 1_000, [floorLine]: 500 },
    ]);
  });

  it('are unchanged for a shop without lines', async () => {
    const date = nextDate();
    await recordCounterRevenue(member, other, input(date, 7_000));
    const report = await getReport(other, date, date, 'day');
    expect(report.lines.map((line) => line.id)).toEqual([otherLine]);
    expect(report.periods[0]!.lineCents).toEqual({});
    expect(report.totals.counterRevenueCents).toBe(7_000);
  });
});
