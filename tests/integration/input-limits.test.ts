import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { LedgerRefusalError } from '@/lib/revenue/errors';
import { addInvoice } from '@/lib/revenue/invoices';
import { recordCounterRevenue } from '@/lib/revenue/mutations';
import { invoiceInput, type InvoiceInput } from '@/lib/revenue/schemas';
import { listShops } from '@/lib/shops/shops';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * What the database holds every entry to, whatever path it came by (migration
 * 0039): no amount or line above 1,000,000,000.00, no text past its form's
 * limit, no date before the earliest an entry may take. Each was found by the
 * input validation audit (2026-12-18) getting past, or having only, the app's
 * own check. Every figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const FROM = '2208-01-01';
const TO = '2208-12-31';

let owner: Pool;
let shopId: number;
let member: Principal;
const userIds: string[] = [];

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `input-limits-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  userIds.push(rows[0]!.id);
  return {
    id: rows[0]!.id,
    email,
    displayName: null,
    role,
    status: 'active',
    mustChangePassword: false,
  };
}

async function clear(): Promise<void> {
  for (const table of ['bulk_sales', 'invoices', 'counter_revenue_lines', 'daily_revenue']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(
      `DELETE FROM ${table} WHERE business_date BETWEEN $1 AND $2 OR business_date < '2000-01-01'`,
      [FROM, TO],
    );
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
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
});

afterAll(async () => {
  await clear();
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

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  return (error as LedgerRefusalError).reason;
}

/** A day's counter figure as the form would send it, with these notes. */
function counter(date: string, notes: string) {
  return { businessDate: date, amountCents: 500, notes, idempotencyKey: randomUUID() };
}

describe('an invoice charge line', () => {
  it('past the one-line limit is refused by the database, in words', async () => {
    // A line the form now refuses, sent past it as the audit found one could be.
    const fine = invoiceInput.parse({
      businessDate: '2208-02-01',
      kind: 'cash',
      dueDate: '',
      lines: [{ charge: 'Invented delivery', quantity: '1', unitPriceCents: '1.00' }],
      idempotencyKey: randomUUID(),
    });
    const huge: InvoiceInput = {
      ...fine,
      lines: [
        { ...fine.lines[0]!, quantity: 100_000, unitPriceCents: 100_000_000_000 },
      ] as InvoiceInput['lines'],
    };
    expect(await refusal(addInvoice(member, shopId, huge))).toBe('amount_too_large');
  });
});

describe('an entry', () => {
  it('with notes past the form’s limit is refused by the database, in words', async () => {
    expect(
      await refusal(
        recordCounterRevenue(member, shopId, counter('2208-02-02', 'n'.repeat(2001)), []),
      ),
    ).toBe('text_too_long');
  });

  it('dated before 2000 is refused: a year typed 0202 for 2026', async () => {
    expect(await refusal(recordCounterRevenue(member, shopId, counter('0202-02-06', ''), []))).toBe(
      'date_too_early',
    );
    expect(await refusal(recordCounterRevenue(member, shopId, counter('1999-12-31', ''), []))).toBe(
      'date_too_early',
    );
  });

  it('takes the earliest day, and an install can set an earlier one', async () => {
    const client = await owner.connect();
    try {
      expect((await client.query('SELECT entry_earliest_date()::text AS d')).rows[0].d).toBe(
        '2000-01-01',
      );
      await client.query("SELECT set_config('statcat.entry_earliest_date', '1990-01-01', false)");
      expect((await client.query('SELECT entry_earliest_date()::text AS d')).rows[0].d).toBe(
        '1990-01-01',
      );
      await client.query("SELECT set_config('statcat.entry_earliest_date', '', false)");
    } finally {
      client.release();
    }
  });
});
