import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { closeDatabase } from '@/lib/db/client';
import { deleteAuthEvents, deleteOrphanTestAudit } from './cleanup';

/**
 * Audit coverage for privileged actions.
 *
 * The plan requires that logins, imports, entry, changes, voids, period closure,
 * user administration and exports all be answerable for. The first few are
 * covered by other suites; these cover what was added last and, more
 * importantly, that credentials never reach the trail.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;

let owner: Pool;
let shopId: number;
const userIds: string[] = [];

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 3 });
  const shop = await owner.query<{ id: number }>(
    `INSERT INTO shops (name)
     VALUES ('Audit Fixture') RETURNING id`,
  );
  shopId = shop.rows[0]!.id;
});

afterAll(async () => {
  await owner.query('DELETE FROM closed_periods WHERE shop_id = $1', [shopId]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
     WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text
        OR row_id = ANY($2::text[])`,
    [shopId, userIds],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  if (userIds.length > 0) {
    // The log refuses its own deletes, including from the owner, so the guard
    // comes off deliberately. That it takes this much effort is the point.
    await owner.query('ALTER TABLE activity_log DISABLE TRIGGER activity_log_immutable');
    await owner.query('DELETE FROM activity_log WHERE actor_id = ANY($1::uuid[])', [userIds]);
    await owner.query('ALTER TABLE activity_log ENABLE TRIGGER activity_log_immutable');
    await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  }
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function makeUser(withSecrets = false): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, password_hash, setup_token_hash)
     VALUES ($1, 'member', 'active', $2, $3) RETURNING id`,
    [
      `audit-${randomUUID()}@authtest.local`,
      withSecrets ? 'scrypt$65536$8$1$SALT$PLANTED_HASH_VALUE' : null,
      withSecrets ? 'PLANTED_SETUP_TOKEN' : null,
    ],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return id;
}

describe('credential redaction', () => {
  it('never writes a password hash or setup token into the audit trail', async () => {
    const id = await makeUser(true);

    const { rows } = await owner.query<{ has_password: boolean; has_token: boolean }>(
      `SELECT (row_after ? 'password_hash') AS has_password,
              (row_after ? 'setup_token_hash') AS has_token
       FROM revenue_audit WHERE table_name = 'app_users' AND row_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ has_password: false, has_token: false });

    // Belt and braces: the planted values appear nowhere in the trail at all.
    const leak = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM revenue_audit
       WHERE row_after::text LIKE '%PLANTED_%' OR row_before::text LIKE '%PLANTED_%'`,
    );
    expect(leak.rows[0]!.n).toBe(0);
  });

  it('still records the identity and role, which is the point of auditing it', async () => {
    const id = await makeUser(true);
    const { rows } = await owner.query<{ email: string; role: string }>(
      `SELECT row_after ->> 'email' AS email, row_after ->> 'role' AS role
       FROM revenue_audit WHERE table_name = 'app_users' AND row_id = $1`,
      [id],
    );
    expect(rows[0]!.email).toMatch(/@authtest\.local$/);
    expect(rows[0]!.role).toBe('member');
  });

  it('records a password change as an event without the new hash', async () => {
    const id = await makeUser(true);
    await owner.query(`UPDATE app_users SET password_hash = $2 WHERE id = $1`, [
      id,
      'scrypt$65536$8$1$SALT$PLANTED_REPLACEMENT',
    ]);

    const { rows } = await owner.query<{ operation: string }>(
      `SELECT operation FROM revenue_audit
       WHERE table_name = 'app_users' AND row_id = $1 AND operation = 'UPDATE'`,
      [id],
    );
    // The change is on the record; what it changed to is not.
    expect(rows).toHaveLength(1);
    const leak = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM revenue_audit WHERE row_after::text LIKE '%PLANTED_REPLACEMENT%'`,
    );
    expect(leak.rows[0]!.n).toBe(0);
  });
});

describe('user administration', () => {
  it('records a role change, with before and after', async () => {
    const id = await makeUser();
    await owner.query(`UPDATE app_users SET role = 'admin' WHERE id = $1`, [id]);

    const { rows } = await owner.query<{ was: string; now: string }>(
      `SELECT row_before ->> 'role' AS was, row_after ->> 'role' AS now
       FROM revenue_audit WHERE table_name='app_users' AND row_id=$1 AND operation='UPDATE'`,
      [id],
    );
    expect(rows[0]).toEqual({ was: 'member', now: 'admin' });
  });

  it('records a deactivation', async () => {
    const id = await makeUser();
    await owner.query(`UPDATE app_users SET status = 'inactive' WHERE id = $1`, [id]);

    const { rows } = await owner.query<{ was: string; now: string }>(
      `SELECT row_before ->> 'status' AS was, row_after ->> 'status' AS now
       FROM revenue_audit WHERE table_name='app_users' AND row_id=$1 AND operation='UPDATE'`,
      [id],
    );
    expect(rows[0]).toEqual({ was: 'active', now: 'inactive' });
  });
});

describe('period closure', () => {
  it('records closing and reopening a period', async () => {
    const { rows: created } = await owner.query<{ id: number }>(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, note)
       VALUES ($1, '2099-01-01', '2099-01-31', 'Month end') RETURNING id`,
      [shopId],
    );
    const periodId = created[0]!.id;

    await owner.query(`UPDATE closed_periods SET reopened_at = now() WHERE id = $1`, [periodId]);

    const { rows } = await owner.query<{ operation: string }>(
      `SELECT operation FROM revenue_audit
       WHERE table_name='closed_periods' AND row_id = $1::text ORDER BY id`,
      [periodId],
    );
    expect(rows.map((r) => r.operation)).toEqual(['INSERT', 'UPDATE']);
  });
});

describe('the activity log', () => {
  it('is append-only, even for the schema owner', async () => {
    const id = await makeUser();
    await owner.query(
      `INSERT INTO activity_log (actor_id, action, detail) VALUES ($1, 'report_exported', '{"from":"2026-01-01"}')`,
      [id],
    );

    await expect(
      owner.query(`UPDATE activity_log SET action = 'nothing' WHERE actor_id = $1`, [id]),
    ).rejects.toThrow(/append-only/);
    await expect(owner.query(`DELETE FROM activity_log WHERE actor_id = $1`, [id])).rejects.toThrow(
      /append-only/,
    );
  });

  it('is readable but not writable by the application role', async () => {
    const { rows } = await owner.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `SELECT has_table_privilege('statcat_app','activity_log','SELECT')  AS can_select,
              has_table_privilege('statcat_app','activity_log','INSERT')  AS can_insert,
              has_table_privilege('statcat_app','activity_log','UPDATE')  AS can_update,
              has_table_privilege('statcat_app','activity_log','DELETE')  AS can_delete`,
    );
    // Appending is the whole point; amending and removing are not.
    expect(rows[0]).toEqual({
      can_select: true,
      can_insert: true,
      can_update: false,
      can_delete: false,
    });
  });
});

describe('audit trail shape', () => {
  it('can reference a uuid-keyed table as readily as a bigint-keyed one', async () => {
    const { rows } = await owner.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
       WHERE table_name='revenue_audit' AND column_name='row_id'`,
    );
    // bigint here would have made app_users impossible to audit.
    expect(rows[0]!.data_type).toBe('text');
  });

  it('covers every table whose changes need to be answerable for', async () => {
    const { rows } = await owner.query<{ table_name: string }>(
      `SELECT DISTINCT event_object_table AS table_name FROM information_schema.triggers
       WHERE trigger_schema='public' AND trigger_name LIKE '%\\_audit'
       ORDER BY 1`,
    );
    // Reference data joined this list in migration 0017. Merging one buyer
    // into another repoints every debt they hold, so without an audit row
    // nothing would record who decided the two were one person, or what the
    // rows looked like first. shops is here for the same reason: it is small,
    // rarely touched, and changing it silently rewrites what every figure is
    // reported against.
    expect(rows.map((r) => r.table_name)).toEqual([
      'app_users',
      // Migration 0035: bank balances (the sealed access is redacted).
      'bank_accounts',
      'bank_balances',
      'bank_links',
      // Migration 0033: repeating bills, and the periods passed over.
      'bill_schedule_skips',
      'bill_schedules',
      'brands',
      // Product sales, and the types and sizes products are of.
      'bulk_sales',
      // The business settings, and each logo uploaded (its
      // hash; the image is redacted).
      'business_logos',
      'business_settings',
      'buyers',
      'cash_loans',
      // Migration 0036: Claude keys and their shops (the hash is redacted).
      // Migration 0037: drafts an assistant proposes.
      'claude_drafts',
      'claude_key_shops',
      'claude_keys',
      'closed_periods',
      'counter_revenue_lines',
      'daily_revenue',
      'deferred_payments',
      'deferred_sales',
      'expense_categories',
      'expenses',
      // Migration 0008: invoices, several sale lines under one number.
      'invoices',
      'loan_repayments',
      // Migration 0044: money in that is not revenue.
      'money_in',
      'pack_receipts',
      // Migration 0033: who any other expense is paid to.
      'payee_categories',
      'payees',
      // Migration 0027: saved selling prices.
      'product_prices',
      'product_sizes',
      'product_types',
      // Migration 0009: a product's sizes or colours.
      'product_variants',
      'products',
      // Migration 0020: recovery codes for two-step sign-in (hashes redacted).
      'recovery_codes',
      'revenue_lines',
      // Migration 0029: goods brought back and the refunds for them.
      'sale_returns',
      // Issuing, counting and using the setup code (its hash
      // is redacted).
      'setup_code',
      'shops',
      // Migration 0032: who salary is paid to.
      'staff',
      'staff_shops',
      // Migration 0034: stock received and adjusted.
      'stock_movements',
      // Migration 0030: stock counts and what was counted.
      'stocktake_lines',
      'stocktakes',
      // Migration 0032: bills from suppliers.
      'supplier_bills',
      // Migration 0016: the owner's sales tax rates.
      'tax_rates',
      // Migration 0047: the daily till check.
      'till_checks',
      // Migration 0020: each authenticator app set up (the secret redacted).
      'two_step_secrets',
      // Migration 0055: updates the owner asked for in Settings.
      'update_requests',
      // Migration 0018: who works in which shop.
      'user_shops',
      'varieties',
    ]);
  });
});
