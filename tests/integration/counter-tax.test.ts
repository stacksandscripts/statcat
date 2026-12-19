import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { buildLedgerCsv } from '@/lib/reporting/ledger-export';
import { getReport, getTaxCollected, getTotals } from '@/lib/reporting/queries';
import { listRevenueLines } from '@/lib/revenue/lines';
import { correctCounterRevenue, recordCounterRevenue, voidRow } from '@/lib/revenue/mutations';
import { getDay, getRecentDays } from '@/lib/revenue/queries';
import { addTaxRate, updateTaxRate, type TaxRate } from '@/lib/settings/tax-rates';
import { setLineTax } from '@/lib/shops/manage';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Sales tax in counter takings (migration 0046).
 *
 * Staff type what the counter took, tax and all. The owner says which tax is
 * in a line's takings, and each day's entry keeps the rate it was taken
 * under, so the tax comes out of revenue and into the tax figure, and a later
 * change of rate leaves earlier days alone.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shop: number;
let taxed: number;
let plain: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let ten: TaxRate;
const users: string[] = [];
const rateIds: number[] = [];

let counter = 0;
function nextDate(): string {
  counter += 1;
  return new Date(Date.UTC(2171, 0, 1) + counter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: 'member' | 'admin' | 'owner'): Promise<Principal> {
  const email = `counter-tax-${randomUUID()}@authtest.local`;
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

/** Records a day: so much on the taxed line, so much on the plain one. */
async function record(date: string, taxedCents: number, plainCents: number): Promise<number> {
  return recordCounterRevenue(member, shop, input(date, taxedCents + plainCents), [
    { lineId: taxed, amountCents: taxedCents },
    { lineId: plain, amountCents: plainCents },
  ]);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  const made = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [`Counter tax shop ${RUN}`],
  );
  shop = Number(made.rows[0]!.id);
  taxed = await makeLine('Shelf goods', 10);
  plain = await makeLine('Fresh goods', 20);
  member = await makeUser('member');
  admin = await makeUser('admin');
  businessOwner = await makeUser('owner');
  ten = await rate('Counter tax', '10');
  await setTax(taxed, ten.id);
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

describe('the tax in a counter line’s takings', () => {
  it('is set by the owner only, from the rates in use', async () => {
    const version = await lineVersion(plain);
    await expect(setLineTax(admin, plain, version, ten.id)).rejects.toMatchObject({
      reason: 'owner_only',
    });
    await expect(setLineTax(member, plain, version, ten.id)).rejects.toMatchObject({
      reason: 'owner_only',
    });

    const off = await rate('Switched off', '5');
    await updateTaxRate(businessOwner, off.id, off.version, {
      name: off.name,
      percent: '5',
      isActive: false,
    });
    await expect(setLineTax(businessOwner, plain, version, off.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
    // An old copy of the line is refused, as any other change to it is.
    await expect(setLineTax(businessOwner, taxed, 0, null)).rejects.toMatchObject({
      reason: 'stale',
    });

    const lines = await listRevenueLines(shop);
    expect(lines.map((line) => line.tax ?? null)).toEqual([{ name: ten.name, percent: 10 }, null]);
  });

  it('comes out of the day’s revenue, and the takings stay as typed', async () => {
    const date = nextDate();
    await record(date, 110_00, 50_00);

    const day = await getDay(shop, date);
    // 110.00 taken with 10% in it is 100.00 of sales and 10.00 of tax.
    expect(day.counterRevenue!.amountCents).toBe(160_00);
    expect(day.counterRevenueCents).toBe(150_00);
    expect(day.counterRevenue!.lines).toEqual([
      { lineId: taxed, amountCents: 110_00, taxCents: 10_00, taxPercent: 10, heldCents: 0 },
      { lineId: plain, amountCents: 50_00, taxCents: 0, taxPercent: 0, heldCents: 0 },
    ]);

    const totals = await getTotals(shop, date, date);
    expect(totals.counterRevenueCents).toBe(150_00);
    expect(totals.lineCents).toEqual({ [taxed]: 100_00, [plain]: 50_00 });
    expect(await getTaxCollected(shop, date, date)).toEqual([
      { name: ten.name, percent: 10, cents: 10_00 },
    ]);

    const report = await getReport(shop, date, date, 'day');
    expect(report.periods[0]!.counterRevenueCents).toBe(150_00);
    expect(report.periods[0]!.lineCents).toEqual({ [taxed]: 100_00, [plain]: 50_00 });
    expect(report.tax).toEqual([{ name: ten.name, percent: 10, cents: 10_00 }]);

    const recent = await getRecentDays(shop, 3, date);
    expect(recent.find((each) => each.businessDate === date)!.counterRevenueCents).toBe(150_00);
  });

  it('rounds the tax to the cent, so revenue and tax always add up to the takings', async () => {
    const date = nextDate();
    await record(date, 9_99, 0);
    // 9.99 x 10 / 110 = 0.908..., which is 0.91.
    const day = await getDay(shop, date);
    expect(day.counterRevenue!.lines[0]).toMatchObject({ amountCents: 9_99, taxCents: 91 });
    expect(day.counterRevenueCents).toBe(9_08);
  });

  it('keeps the rate an entry was taken under when the entry is corrected', async () => {
    const date = nextDate();
    const id = await record(date, 110_00, 0);
    const before = (await getDay(shop, date)).counterRevenue!;

    await correctCounterRevenue(
      admin,
      shop,
      id,
      before.version,
      220_00,
      null,
      date,
      [
        { lineId: taxed, amountCents: 220_00 },
        { lineId: plain, amountCents: 0 },
      ],
      'Correcting a test entry',
    );
    expect(await getTaxCollected(shop, date, date)).toEqual([
      { name: ten.name, percent: 10, cents: 20_00 },
    ]);

    // Nobody, the app included, can rewrite the rate on an entry.
    await owner.query(
      `UPDATE counter_revenue_lines SET tax_percent = 50, tax_name = 'Made up'
        WHERE daily_revenue_id = $1 AND line_id = $2`,
      [id, taxed],
    );
    expect((await getDay(shop, date)).counterRevenue!.lines[0]).toMatchObject({
      taxCents: 20_00,
      taxPercent: 10,
    });
  });

  it('leaves earlier days as they were when the line’s rate changes or goes', async () => {
    const first = nextDate();
    await record(first, 110_00, 0);

    const twenty = await rate('Counter tax raised', '20');
    await setTax(taxed, twenty.id);
    const second = nextDate();
    await record(second, 120_00, 0);

    await setTax(taxed, null);
    const third = nextDate();
    await record(third, 120_00, 0);
    await setTax(taxed, ten.id);

    expect(await getTaxCollected(shop, first, third)).toEqual([
      { name: ten.name, percent: 10, cents: 10_00 },
      { name: twenty.name, percent: 20, cents: 20_00 },
    ]);
    expect((await getTotals(shop, first, first)).counterRevenueCents).toBe(100_00);
    expect((await getTotals(shop, second, second)).counterRevenueCents).toBe(100_00);
    expect((await getTotals(shop, third, third)).counterRevenueCents).toBe(120_00);
  });

  it('leaves a voided day out of the tax as well as the revenue', async () => {
    const date = nextDate();
    const id = await record(date, 110_00, 0);
    const version = (await getDay(shop, date)).counterRevenue!.version;
    await voidRow(admin, shop, 'daily_revenue', id, version, 'Entered for the wrong shop', date);

    expect(await getTaxCollected(shop, date, date)).toEqual([]);
    expect((await getTotals(shop, date, date)).counterRevenueCents).toBe(0);
  });

  it('lists takings, the tax in them and the revenue left for the accountant', async () => {
    const date = nextDate();
    await record(date, 110_00, 50_00);
    const { csv } = await buildLedgerCsv('counter', shop, date, date, {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' },
      shopName: 'Fixture',
      generatedAt: new Date('2171-04-01T00:00:00Z'),
      generatedBy: 'Reviewer',
      seesCost: false,
    });
    expect(csv).toContain(
      'Date,Takings,Sales tax in takings,Held for others,Revenue,Notes,Recorded by',
    );
    expect(csv).toContain(`${date},160.00,10.00,0.00,150.00,`);
  });
});
