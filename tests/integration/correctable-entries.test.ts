import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { loadCorrectable } from '@/lib/corrections/entries';
import { ENTRY_KINDS } from '@/lib/corrections/kinds';
import { addProduct, adjustStock, receiveStock } from '@/lib/revenue/products';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testType, type TestType } from './products';

/** The weight type the tests sell from, with its QP, HP and LB sizes. */
let coffee: TestType;

/**
 * What a correction page is built from (lib/corrections/entries.ts), for the
 * cases the other suites do not reach: entries that are not there, sales from
 * before the product catalog, and stock movements.
 *
 * Its own shop, and invented names and figures.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let member: Principal;
const userIds: string[] = [];

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ('Correctable Fixture ${RUN}') RETURNING id`,
  );
  shopId = Number(shop.rows[0]!.id);
  const email = `correctable-${randomUUID()}@authtest.local`;
  const user = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'member', 'active') RETURNING id`,
    [email],
  );
  userIds.push(user.rows[0]!.id);
  member = {
    id: user.rows[0]!.id,
    email,
    displayName: null,
    role: 'member',
    status: 'active',
    mustChangePassword: false,
  };
  coffee = await testType(member);
});

afterAll(async () => {
  for (const table of ['bulk_sales', 'stock_movements']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = $1`, [shopId]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
     WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = $1::text`,
    [shopId],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = $1', [shopId]);
  await deleteAuthEvents(owner, 'user_id = ANY($1::uuid[])', [userIds]);
  await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('an entry that is not there', () => {
  it.each(ENTRY_KINDS)('is not found for %s', async (kind) => {
    expect(await loadCorrectable(shopId, kind, 2_000_000_000)).toBeNull();
  });
});

describe('stock movements', () => {
  let productId: number;

  beforeAll(async () => {
    ({ id: productId } = await addProduct(member, {
      typeId: coffee.id,
      brandName: `Correctable Brand ${RUN}`,
      varietyName: `Correctable Strain ${RUN}`,
      costCents: null,
    }));
  });

  it('describes a receipt, and that voiding it takes the stock back out', async () => {
    const id = await receiveStock(member, shopId, {
      businessDate: '2093-02-04',
      productId,
      amount: '500',
      costCents: null,
      notes: 'delivery',
      idempotencyKey: randomUUID(),
    });

    const entry = await loadCorrectable(shopId, 'stock', id);

    expect(entry!.title).toBe(
      `Stock received · Correctable Brand ${RUN} · Correctable Strain ${RUN} (Test Coffee) · 500 g`,
    );
    expect(entry!.fields.map((f) => [f.name, f.label, f.value])).toEqual([
      ['amount', 'Grams received', '500'],
      ['notes', 'Notes', 'delivery'],
    ]);
    expect(entry!.voidEffect).toMatch(/^Takes the 500 g received back out/);
  });

  it('marks an upward adjustment with a plus, and a downward one without', async () => {
    const up = await adjustStock(member, shopId, {
      businessDate: '2093-02-05',
      productId,
      amount: '20',
      reason: 'found',
      notes: 'recount found more',
      idempotencyKey: randomUUID(),
    });
    const down = await adjustStock(member, shopId, {
      businessDate: '2093-02-06',
      productId,
      amount: '-30',
      reason: 'count',
      notes: 'recount found less',
      idempotencyKey: randomUUID(),
    });

    const upEntry = await loadCorrectable(shopId, 'stock', up);
    const downEntry = await loadCorrectable(shopId, 'stock', down);

    expect(upEntry!.title).toMatch(/^Stock adjusted · .* · \+20 g$/);
    expect(downEntry!.title).toMatch(/^Stock adjusted · .* · -30 g$/);
    expect(downEntry!.fields[0]).toMatchObject({ label: 'Grams (minus for less)', value: '-30' });
    expect(downEntry!.voidEffect).toMatch(/^Undoes this -30 g adjustment/);
  });

  it('is not found from another shop', async () => {
    const id = await receiveStock(member, shopId, {
      businessDate: '2093-02-07',
      productId,
      amount: '1',
      costCents: null,
      notes: null,
      idempotencyKey: randomUUID(),
    });
    const elsewhere = await owner.query<{ id: string }>(
      `SELECT id FROM shops WHERE id <> $1 ORDER BY id LIMIT 1`,
      [shopId],
    );
    expect(await loadCorrectable(Number(elsewhere.rows[0]!.id), 'stock', id)).toBeNull();
  });
});
