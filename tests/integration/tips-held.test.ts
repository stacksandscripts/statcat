import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { buildLedgerCsv } from '@/lib/reporting/ledger-export';
import { getHeldForOthers, getReport, getTaxCollected, getTotals } from '@/lib/reporting/queries';
import { listRevenueLines } from '@/lib/revenue/lines';
import { correctCounterRevenue, recordCounterRevenue, voidRow } from '@/lib/revenue/mutations';
import { getDay, getRecentDays } from '@/lib/revenue/queries';
import { addTaxRate, type TaxRate } from '@/lib/settings/tax-rates';
import { setLineHeld, setLineTax } from '@/lib/shops/manage';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Takings held for others, such as tips (migration 0053).
 *
 * The owner says a counter line's takings are held for others. Each day's
 * entry keeps whether its line was held when it was recorded, so what it
 * took is counted with the day but kept out of revenue, reported apart, and
 * a later change to the line leaves earlier days alone. Every name and
 * figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shop: number;
let taxed: number;
let plain: number;
let tips: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let ten: TaxRate;
const users: string[] = [];
const rateIds: number[] = [];

let counter = 0;
function nextDate(): string {
  counter += 1;
  return new Date(Date.UTC(2175, 0, 1) + counter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: 'member' | 'admin' | 'owner'): Promise<Principal> {
  const email = `tips-held-${randomUUID()}@authtest.local`;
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

async function makeLine(name: string, sortOrder: number): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
     VALUES ($1, $2, lower($2), $3) RETURNING id`,
    [shop, name, sortOrder],
  );
  return Number(rows[0]!.id);
}

async function rate(name: string, percent: string): Promise<TaxRate> {
  const added = await addTaxRate(businessOwner, { name: `${name} ${RUN}`, percent });
  rateIds.push(added.id);
  return added;
}

async function lineVersion(id: number): Promise<number> {
  const { rows } = await owner.query<{ version: number }>(
    'SELECT version FROM revenue_lines WHERE id = $1',
    [id],
  );
  return rows[0]!.version;
}

/** Sets the tax in a line's takings, as the owner does on Shops. */
async function setTax(line: number, taxRateId: number | null): Promise<void> {
  await setLineTax(businessOwner, line, await lineVersion(line), taxRateId);
}

const input = (businessDate: string, amountCents: number) => ({
  businessDate,
  amountCents,
  notes: null,
  idempotencyKey: randomUUID(),
});

/** Records a day: so much on each line, the tips last. */
async function record(
  date: string,
  taxedCents: number,
  plainCents: number,
  tipsCents: number,
): Promise<number> {
  return recordCounterRevenue(member, shop, input(date, taxedCents + plainCents + tipsCents), [
    { lineId: taxed, amountCents: taxedCents },
    { lineId: plain, amountCents: plainCents },
    { lineId: tips, amountCents: tipsCents },
  ]);
}

async function held(line: number): Promise<void> {
  await setLineHeld(businessOwner, line, await lineVersion(line));
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  const made = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [`Tips shop ${RUN}`],
  );
  shop = Number(made.rows[0]!.id);
  taxed = await makeLine('Dine in', 10);
  plain = await makeLine('Takeaway', 20);
  tips = await makeLine('Card tips', 30);
  member = await makeUser('member');
  admin = await makeUser('admin');
  businessOwner = await makeUser('owner');
  ten = await rate('Counter tax', '10');
  await setTax(taxed, ten.id);
  await held(tips);
});

afterAll(async () => {
  for (const table of ['counter_revenue_lines', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [shop]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM revenue_lines WHERE shop_id = $1', [shop]);
  await owner.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
  try {
    await owner.query('DELETE FROM tax_rates WHERE id = ANY($1::bigint[])', [rateIds]);
  } finally {
    await owner.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1
         OR table_name = 'shops' AND row_id = $1
         OR table_name = 'tax_rates' AND row_id = ANY($2::text[])`,
    [String(shop), rateIds.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM shops WHERE id = $1', [shop]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [users]);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [users]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('a counter line held for others', () => {
  it('is set by the owner only, and carries no sales tax', async () => {
    const version = await lineVersion(plain);
    await expect(setLineHeld(admin, plain, version)).rejects.toMatchObject({
      reason: 'owner_only',
    });
    await expect(setLineHeld(member, plain, version)).rejects.toMatchObject({
      reason: 'owner_only',
    });
    const lines = await listRevenueLines(shop);
    expect(lines.map((line) => [line.name, line.held ?? false, line.tax ?? null])).toEqual([
      ['Dine in', false, { name: ten.name, percent: 10 }],
      ['Takeaway', false, null],
      ['Card tips', true, null],
    ]);
    // The database refuses a held line with a tax, whoever asks.
    await expect(
      owner.query('UPDATE revenue_lines SET tax_rate_id = $2 WHERE id = $1', [tips, ten.id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('is counted with the day but kept out of its revenue', async () => {
    const date = nextDate();
    await record(date, 110_00, 50_00, 30_00);

    const day = await getDay(shop, date);
    expect(day.counterRevenue!.amountCents).toBe(190_00);
    // 190.00 taken: 10.00 of it tax, 30.00 of it tips, 150.00 revenue.
    expect(day.counterRevenueCents).toBe(150_00);
    expect(day.counterRevenue!.lines.find((line) => line.lineId === tips)).toEqual({
      lineId: tips,
      amountCents: 30_00,
      taxCents: 0,
      taxPercent: 0,
      heldCents: 30_00,
    });

    const totals = await getTotals(shop, date, date);
    expect(totals.counterRevenueCents).toBe(150_00);
    expect(totals.lineCents).toEqual({ [taxed]: 100_00, [plain]: 50_00, [tips]: 0 });
    expect(await getHeldForOthers(shop, date, date)).toEqual([
      { lineId: tips, name: 'Card tips', cents: 30_00 },
    ]);
    expect(await getTaxCollected(shop, date, date)).toEqual([
      { name: ten.name, percent: 10, cents: 10_00 },
    ]);

    const report = await getReport(shop, date, date, 'day');
    expect(report.periods[0]!.counterRevenueCents).toBe(150_00);
    expect(report.periods[0]!.totalRevenueCents).toBe(150_00);
    expect(report.held).toEqual([{ lineId: tips, name: 'Card tips', cents: 30_00 }]);

    const recent = await getRecentDays(shop, 3, date);
    expect(recent.find((each) => each.businessDate === date)!.counterRevenueCents).toBe(150_00);
  });

  it('keeps an entry held when it is corrected, and nobody can rewrite that', async () => {
    const date = nextDate();
    const id = await record(date, 0, 0, 20_00);
    const before = (await getDay(shop, date)).counterRevenue!;
    await correctCounterRevenue(
      admin,
      shop,
      id,
      before.version,
      45_00,
      null,
      date,
      [
        { lineId: taxed, amountCents: 0 },
        { lineId: plain, amountCents: 0 },
        { lineId: tips, amountCents: 45_00 },
      ],
      'Correcting a test entry',
    );
    await owner.query(
      'UPDATE counter_revenue_lines SET held = false WHERE daily_revenue_id = $1 AND line_id = $2',
      [id, tips],
    );
    expect(await getHeldForOthers(shop, date, date)).toEqual([
      { lineId: tips, name: 'Card tips', cents: 45_00 },
    ]);
    expect((await getTotals(shop, date, date)).counterRevenueCents).toBe(0);
  });

  it('leaves earlier days as they were when the line stops or starts being held', async () => {
    const first = nextDate();
    await record(first, 0, 0, 10_00);
    await setTax(tips, null);
    const second = nextDate();
    await record(second, 0, 0, 10_00);
    await held(tips);

    expect((await getTotals(shop, first, first)).counterRevenueCents).toBe(0);
    expect((await getTotals(shop, second, second)).counterRevenueCents).toBe(10_00);
    expect(await getHeldForOthers(shop, first, second)).toEqual([
      { lineId: tips, name: 'Card tips', cents: 10_00 },
    ]);
  });

  it('leaves a voided day out of what is held', async () => {
    const date = nextDate();
    const id = await record(date, 0, 0, 25_00);
    const version = (await getDay(shop, date)).counterRevenue!.version;
    await voidRow(admin, shop, 'daily_revenue', id, version, 'Entered for the wrong shop', date);
    expect(await getHeldForOthers(shop, date, date)).toEqual([]);
  });

  it('lists what was held for the accountant, apart from revenue', async () => {
    const date = nextDate();
    await record(date, 110_00, 50_00, 30_00);
    const { csv } = await buildLedgerCsv('counter', shop, date, date, {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' },
      shopName: 'Fixture',
      generatedAt: new Date('2175-04-01T00:00:00Z'),
      generatedBy: 'Reviewer',
      seesCost: false,
    });
    expect(csv).toContain(`${date},190.00,10.00,30.00,150.00,`);
  });
});
