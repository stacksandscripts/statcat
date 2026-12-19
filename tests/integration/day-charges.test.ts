import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { loadCorrectable } from '@/lib/corrections/entries';
import { parseCorrection } from '@/lib/corrections/parse';
import { getTaxCollected } from '@/lib/reporting/queries';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addChargeSale, correctChargeSale, voidRow } from '@/lib/revenue/mutations';
import { getDay, listPastChargeLabels } from '@/lib/revenue/queries';
import { addSaleReturn } from '@/lib/revenue/returns';
import { chargeSaleInput, saleReturnInput } from '@/lib/revenue/schemas';
import { addTaxRate, updateTaxRate, type TaxRate } from '@/lib/settings/tax-rates';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Services and items without stock on the day's page (migration 0051). A
 * charge (a label, a quantity and a price) was only ever a line of an
 * invoice; it can now be sold on its own, with the sales tax it is rung up
 * with, taking no stock, so with Products & stock switched off too. It is
 * corrected, voided and returned like any sale. Every name and figure is
 * invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2174-01-01';
const TO = '2174-12-31';
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let member: Principal;
let admin: Principal;
let businessOwner: Principal;
let five: TaxRate;
const userIds: string[] = [];
const rateIds: number[] = [];

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return new Date(Date.UTC(2174, 0, 1) + dateCounter * 86_400_000).toISOString().slice(0, 10);
}

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `charges-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

function sell(
  date: string,
  fields: { charge: string; quantity: string; price: string; discount?: string; tax?: number },
) {
  return addChargeSale(
    member,
    shopId,
    chargeSaleInput.parse({
      businessDate: date,
      charge: fields.charge,
      quantity: fields.quantity,
      unitPriceCents: fields.price,
      discount: fields.discount ?? '',
      taxRateId: fields.tax === undefined ? '' : String(fields.tax),
      idempotencyKey: randomUUID(),
    }),
  );
}

async function line(id: number) {
  const { rows } = await owner.query<{
    total: number;
    tax: number;
    name: string | null;
    quantity: number;
    version: number;
  }>(
    `SELECT line_total_cents::int AS total, tax_cents::int AS tax, tax_name AS name, quantity,
            version
       FROM bulk_sales WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof LedgerRefusalError) return error.reason;
    return (error as { code?: string }).code ?? String(error);
  }
  return 'no refusal';
}

async function clear(): Promise<void> {
  await owner.query('ALTER TABLE sale_returns DISABLE TRIGGER sale_returns_no_delete');
  try {
    await owner.query('DELETE FROM sale_returns WHERE business_date BETWEEN $1 AND $2', [FROM, TO]);
  } finally {
    await owner.query('ALTER TABLE sale_returns ENABLE TRIGGER sale_returns_no_delete');
  }
  await owner.query('ALTER TABLE bulk_sales DISABLE TRIGGER bulk_sales_no_delete');
  try {
    await owner.query('DELETE FROM bulk_sales WHERE business_date BETWEEN $1 AND $2', [FROM, TO]);
  } finally {
    await owner.query('ALTER TABLE bulk_sales ENABLE TRIGGER bulk_sales_no_delete');
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'business_date', row_before ->> 'business_date')
            BETWEEN $1 AND $2`,
    [FROM, TO],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  await clear();
  shopId = (await listShops())[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
  businessOwner = await makeUser('owner');
  five = await addTaxRate(businessOwner, { name: `Service tax ${RUN}`, percent: '5' });
  rateIds.push(five.id);
});

afterAll(async () => {
  await clear();
  await owner.query('ALTER TABLE tax_rates DISABLE TRIGGER tax_rates_no_delete');
  try {
    await owner.query('DELETE FROM tax_rates WHERE id = ANY($1::bigint[])', [rateIds]);
  } finally {
    await owner.query('ALTER TABLE tax_rates ENABLE TRIGGER tax_rates_no_delete');
  }
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('a sale without stock', () => {
  it('is recorded on the day with no invoice, and counts as the day’s sales', async () => {
    const date = nextDate();
    const id = await sell(date, { charge: 'Cut and finish', quantity: '2', price: '45.00' });
    expect(await line(id)).toMatchObject({ total: 90_00, tax: 0, name: null });
    const day = await getDay(shopId, date);
    expect(day.bulkRevenueCents).toBe(90_00);
    expect(day.bulkSales[0]).toMatchObject({
      chargeLabel: 'Cut and finish',
      invoiceId: null,
      lineTotalCents: 90_00,
    });
  });

  it('takes a discount, and the tax it is rung up with, on top of the price', async () => {
    const date = nextDate();
    const id = await sell(date, {
      charge: 'Colour',
      quantity: '1',
      price: '80.00',
      discount: '10%',
      tax: five.id,
    });
    // $80.00 less 10% is $72.00; 5% of it is $3.60.
    expect(await line(id)).toMatchObject({ total: 72_00, tax: 3_60, name: `Service tax ${RUN}` });
    expect(await getTaxCollected(shopId, date, date)).toEqual([
      { name: `Service tax ${RUN}`, percent: 5, cents: 3_60 },
    ]);
  });

  it('refuses a tax no longer charged (SC093)', async () => {
    const off = await addTaxRate(businessOwner, { name: `Old tax ${RUN}`, percent: '7' });
    rateIds.push(off.id);
    await updateTaxRate(businessOwner, off.id, off.version, {
      name: off.name,
      percent: '7',
      isActive: false,
    });
    expect(
      await refusal(
        sell(nextDate(), { charge: 'Trim', quantity: '1', price: '20.00', tax: off.id }),
      ),
    ).toBe('tax_rate_unknown');
  });

  it('is taken with Products & stock switched off, which still refuses goods', async () => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [businessOwner.id]);
      await client.query(`SELECT set_config('app.actor_role', 'owner', true)`);
      await client.query(
        `INSERT INTO business_settings (id, name, timezone, feature_stock, feature_credit,
                                        feature_packs)
         VALUES (1, 'Invented Studio Co', 'UTC', false, false, false)
         ON CONFLICT (id) DO UPDATE
           SET feature_stock = false, feature_credit = false, feature_packs = false`,
      );
      const { rows } = await client.query<{ total: number }>(
        `INSERT INTO bulk_sales (shop_id, business_date, charge_label, quantity, unit_price_cents,
                                 created_by, updated_by)
         VALUES ($1, $2, 'Blow-dry', 1, 3000, $3, $3)
         RETURNING line_total_cents::int AS total`,
        [shopId, nextDate(), businessOwner.id],
      );
      expect(rows[0]).toEqual({ total: 30_00 });
      await client.query('SAVEPOINT goods');
      await expect(
        client.query(
          `INSERT INTO bulk_sales (shop_id, business_date, product_id, quantity, unit_price_cents)
           VALUES ($1, $2, 1, 1, 100)`,
          [shopId, nextDate()],
        ),
      ).rejects.toMatchObject({ code: 'SC033' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('is offered again by its label, most sold first', async () => {
    const date = nextDate();
    await sell(date, { charge: `Beard trim ${RUN}`, quantity: '1', price: '15.00' });
    await sell(date, { charge: `Beard trim ${RUN}`, quantity: '1', price: '15.00' });
    await sell(date, { charge: `Hot towel ${RUN}`, quantity: '1', price: '5.00' });
    const labels = await listPastChargeLabels(shopId);
    expect(labels.indexOf(`Beard trim ${RUN}`)).toBeLessThan(labels.indexOf(`Hot towel ${RUN}`));
  });
});

describe('correcting a sale without stock', () => {
  it('offers what it comes to, and keeps the tax it was rung up with', async () => {
    const date = nextDate();
    const id = await sell(date, { charge: 'Wash', quantity: '1', price: '10.00', tax: five.id });
    const entry = await loadCorrectable(shopId, 'bulk-sale', id);
    expect(entry).toMatchObject({ charge: true, closedBecause: null });
    expect(entry!.fields.map((field) => field.name)).toEqual(['quantity', 'unitPrice', 'discount']);

    const form = new Map([
      ['quantity', '3'],
      ['unitPrice', '10.00'],
      ['discount', ''],
    ]);
    const reading = await parseCorrection(entry!, shopId, entry!.version, (name) => form.get(name));
    expect(reading.ok && reading.parsed.kind).toBe('charge-sale');
    if (!reading.ok || reading.parsed.kind !== 'charge-sale') throw new Error('not a charge');
    // The rate is switched off since; the sale keeps it all the same.
    await updateTaxRate(businessOwner, five.id, five.version, {
      name: five.name,
      percent: '5',
      isActive: false,
    });
    try {
      await correctChargeSale(admin, shopId, reading.parsed.data, date, 'Invented: three washes');
    } finally {
      const { rows } = await owner.query<{ version: number }>(
        'SELECT version FROM tax_rates WHERE id = $1',
        [five.id],
      );
      five = await updateTaxRate(businessOwner, five.id, rows[0]!.version, {
        name: five.name,
        percent: '5',
        isActive: true,
      });
    }
    expect(await line(id)).toMatchObject({
      quantity: 3,
      total: 30_00,
      tax: 1_50,
      name: `Service tax ${RUN}`,
    });
  });

  it('is voided like any sale, and comes back for cash without going on a shelf', async () => {
    const date = nextDate();
    const kept = await sell(date, { charge: 'Gift wrap', quantity: '2', price: '4.00' });
    await addSaleReturn(
      member,
      shopId,
      saleReturnInput.parse({
        saleKind: 'bulk',
        saleId: kept,
        businessDate: date,
        quantity: '1',
        refundMethod: 'cash',
        restock: false,
        reason: 'Invented: not wanted',
        idempotencyKey: randomUUID(),
      }),
    );
    const gone = await sell(date, { charge: 'Delivery', quantity: '1', price: '6.00' });
    await voidRow(admin, shopId, 'bulk_sales', gone, 1, 'Invented: entered twice', date);
    // $8.00 sold, $4.00 back, and the voided delivery not at all.
    expect((await getDay(shopId, date)).bulkRevenueCents).toBe(4_00);
  });
});
