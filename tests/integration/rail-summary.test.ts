import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { getBillsOwed, payBill } from '@/lib/revenue/bills';
import { addDays } from '@/lib/reporting/range';
import {
  BILLS_DUE_WITHIN_DAYS,
  countBillsDue,
  countOpenDrafts,
  getDayGlance,
} from '@/lib/reporting/rail';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * What the menu shows beside its links and in its card for yesterday
 * (lib/reporting/rail.ts), in a shop of its own so nothing else the suites
 * record can move a count. Every name and amount is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const TODAY = '2172-03-17'; // a Wednesday
const LAST_WEEK = '2172-03-10';

let owner: Pool;
let shopId: number;
let category: number;
let payee: number;
let person: Principal;

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  shopId = (
    await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
      `Rail Fixture ${RUN}`,
    ])
  ).rows[0]!.id;
  category = (
    await owner.query<{ id: number }>(
      `INSERT INTO expense_categories (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
      [`Rail Probe ${RUN}`],
    )
  ).rows[0]!.id;
  payee = await testPayee(owner, category);
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status, all_shops) VALUES ($1, 'owner', 'active', true)
     RETURNING id`,
    [`rail-${RUN}@authtest.local`],
  );
  person = {
    id: rows[0]!.id,
    email: `rail-${RUN}@authtest.local`,
    displayName: null,
    role: 'owner',
    status: 'active',
    mustChangePassword: false,
  };
});

afterAll(async () => {
  for (const table of [
    'expenses',
    'supplier_bills',
    'daily_revenue',
    'till_checks',
    'claude_drafts',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [shopId]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE claude_keys DISABLE TRIGGER claude_keys_no_delete');
  await owner.query('DELETE FROM claude_keys WHERE made_by = $1', [person.id]);
  await owner.query('ALTER TABLE claude_keys ENABLE TRIGGER claude_keys_no_delete');
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM revenue_audit WHERE actor_id = $1', [person.id]);
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM payee_categories WHERE category_id = $1', [category]);
  await owner.query('DELETE FROM expense_categories WHERE id = $1', [category]);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = $1', [person.id]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

async function bill(dueDate: string, amountCents: number): Promise<number> {
  return withActor(person, async (client) => {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO supplier_bills
         (shop_id, business_date, due_date, payee_id, category_id, amount_cents,
          created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id::int`,
      [shopId, addDays(TODAY, -30), dueDate, payee, category, amountCents, person.id],
    );
    return rows[0]!.id;
  });
}

describe("the menu's count beside Bills", () => {
  it('counts bills still to pay that are late or due within the week, and nothing else', async () => {
    expect(await countBillsDue(shopId, TODAY)).toBe(0);
    await bill(addDays(TODAY, -3), 5000); // late
    await bill(TODAY, 1200); // due today
    await bill(addDays(TODAY, BILLS_DUE_WITHIN_DAYS), 900); // the last day of the week
    await bill(addDays(TODAY, BILLS_DUE_WITHIN_DAYS + 1), 700); // not yet
    const paid = await bill(addDays(TODAY, -1), 400); // late, but paid in full
    await payBill(person, shopId, {
      billId: paid,
      businessDate: TODAY,
      amountCents: 400,
      notes: null,
      idempotencyKey: randomUUID(),
    });

    expect(await countBillsDue(shopId, TODAY)).toBe(3);
    // The same bills the Bills page calls late or due soon.
    const owed = await getBillsOwed(shopId, TODAY);
    expect(owed.overdueCents + owed.dueSoonCents).toBe(5000 + 1200 + 900);
  });
});

describe("the menu's card for a day", () => {
  it("gives the day's takings, the same weekday the week before, and whether its till was checked", async () => {
    expect(await getDayGlance(shopId, TODAY)).toEqual({
      day: TODAY,
      takingsCents: 0,
      weekBefore: LAST_WEEK,
      weekBeforeCents: 0,
      tillChecked: false,
    });

    await withActor(person, async (client) => {
      for (const [date, cents] of [
        [TODAY, 48210],
        [LAST_WEEK, 39900],
        [addDays(TODAY, -1), 11111], // the day before is in neither figure
      ] as const) {
        await client.query(
          `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $4)`,
          [shopId, date, cents, person.id],
        );
      }
      // The day before's till check is not this day's.
      await client.query(
        `INSERT INTO till_checks (shop_id, business_date, cash_in_cents, counted_cents, created_by)
         VALUES ($1, $2, 1000, 1000, $3)`,
        [shopId, addDays(TODAY, -1), person.id],
      );
    });
    expect(await getDayGlance(shopId, TODAY)).toMatchObject({
      takingsCents: 48210,
      weekBeforeCents: 39900,
      tillChecked: false,
    });

    await withActor(person, (client) =>
      client.query(
        `INSERT INTO till_checks (shop_id, business_date, cash_in_cents, counted_cents, created_by)
         VALUES ($1, $2, 48210, 48210, $3)`,
        [shopId, TODAY, person.id],
      ),
    );
    expect((await getDayGlance(shopId, TODAY)).tillChecked).toBe(true);
  });
});

describe("the menu's count beside AI access", () => {
  it('counts drafts still open, and not one confirmed or discarded', async () => {
    const before = await countOpenDrafts();
    const key = await withActor(person, async (client) => {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO claude_keys (label, token_hash, token_hint, made_by, all_shops, scopes, expires_at)
         VALUES ($1, $2, 'r41l', $3, true, array['books','drafts'], now() + interval '30 days')
         RETURNING id::int`,
        [`Rail key ${RUN}`, randomUUID().replace(/-/g, '').padEnd(43, 'x').slice(0, 43), person.id],
      );
      return rows[0]!.id;
    });
    const draft = () =>
      withActor(person, async (client) => {
        const { rows } = await client.query<{ id: number }>(
          `INSERT INTO claude_drafts (key_id, made_by, shop_id, kind, proposal, expires_at)
           VALUES ($1, $2, $3, 'expense', $4, now()) RETURNING id::int`,
          [
            key,
            person.id,
            shopId,
            JSON.stringify({
              businessDate: TODAY,
              amountCents: 1000,
              categoryId: category,
              payeeId: payee,
              notes: null,
            }),
          ],
        );
        return rows[0]!.id;
      });
    await draft();
    const discarded = await draft();
    expect(await countOpenDrafts()).toBe(before + 2);

    await withActor(person, (client) =>
      client.query(
        `UPDATE claude_drafts SET outcome = 'discarded', closed_at = now(), closed_by = $2
          WHERE id = $1`,
        [discarded, person.id],
      ),
    );
    expect(await countOpenDrafts()).toBe(before + 1);
  });
});
