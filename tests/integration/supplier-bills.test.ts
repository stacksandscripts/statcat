import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import {
  addSupplierBill,
  ageBucket,
  getBillsOwed,
  getSupplierBill,
  listSupplierBills,
  payBill,
  paySupplier,
  SupplierPaymentError,
  voidSupplierBill,
} from '@/lib/revenue/bills';
import { ClosedPeriodError, LedgerRefusalError } from '@/lib/revenue/errors';
import {
  billPaymentInput,
  correctExpenseInput,
  supplierBillInput,
  supplierPaymentInput,
} from '@/lib/revenue/schemas';
import { correctExpense } from '@/lib/revenue/mutations';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Supplier bills (migration 0032): a bill is what is owed; paying it records
 * an expense under the bill's category and supplier, never more than is left,
 * and a bill with payments cannot be voided or shrunk below them. Its own
 * shop, so every total is the fixture's. Every name and figure is invented.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);

let owner: Pool;
let shopId: number;
let otherShop: number;
let category: number;
let wages: number;
let supplier: number;
let stranger: number;
const userIds: string[] = [];
let member: Principal;
let admin: Principal;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `bills-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, $2, 'active') RETURNING id`,
    [email, role],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return { id, email, displayName: null, role, status: 'active', mustChangePassword: false };
}

let day = 0;
function nextDate(): string {
  day += 3;
  return new Date(Date.UTC(2165, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function bill(date: string, amount: string, extra: Record<string, unknown> = {}) {
  return supplierBillInput.parse({
    businessDate: date,
    dueDate: date,
    categoryId: String(category),
    payeeId: String(supplier),
    reference: ` INV-${RUN} `,
    amountCents: amount,
    notes: '',
    idempotencyKey: randomUUID(),
    ...extra,
  });
}

function payment(billId: number, date: string, amount: string) {
  return billPaymentInput.parse({
    billId: String(billId),
    businessDate: date,
    amountCents: amount,
    notes: 'Invented transfer',
    idempotencyKey: randomUUID(),
  });
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = async (name: string) =>
    (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        name,
      ])
    ).rows[0]!.id;
  shopId = await shop(`Bills Fixture ${RUN}`);
  otherShop = await shop(`Bills Other ${RUN}`);
  const cat = async (name: string, pays = false) =>
    (
      await owner.query<{ id: number }>(
        `INSERT INTO expense_categories (name, normalized_key, pays_staff)
         VALUES ($1, lower($1), $2) RETURNING id::int`,
        [name, pays],
      )
    ).rows[0]!.id;
  category = await cat(`Bills Probe Stock ${RUN}`);
  wages = await cat(`Bills Probe Wages ${RUN}`, true);
  supplier = await testPayee(owner, category);
  stranger = (
    await owner.query<{ id: number }>(
      `INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
      [`Bills Stranger ${RUN}`],
    )
  ).rows[0]!.id;
  member = await makeUser('member');
  admin = await makeUser('admin');
});

afterAll(async () => {
  for (const table of ['expenses', 'supplier_bills']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [
      [shopId, otherShop],
    ]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])`,
    [[String(shopId), String(otherShop)]],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Bills Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Bills Probe %'`);
  await owner.query(`DELETE FROM payees WHERE name LIKE 'Bills Stranger %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [
    [shopId, otherShop],
  ]);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [[shopId, otherShop]]);
  // The test owner may be the only active owner in a fresh database, which
  // the last-owner rule refuses to remove; lifted here as corrections.test.ts
  // does.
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

async function refused(promise: Promise<unknown>, reason: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(LedgerRefusalError);
  expect((error as LedgerRefusalError).reason).toBe(reason);
}

describe('a supplier bill', () => {
  it('is owed until paid, and its payments are expenses under its category and supplier', async () => {
    const date = nextDate();
    const id = await addSupplierBill(member, shopId, bill(date, '500.00'));
    let found = (await getSupplierBill(shopId, id))!;
    expect(found.bill).toMatchObject({
      amountCents: 50_000,
      paidCents: 0,
      openCents: 50_000,
      status: 'open',
      reference: `INV-${RUN}`,
    });

    const later = nextDate();
    await payBill(member, shopId, payment(id, date, '200.00'));
    await payBill(member, shopId, payment(id, later, '300.00'));
    found = (await getSupplierBill(shopId, id))!;
    expect(found.bill).toMatchObject({ paidCents: 50_000, openCents: 0, status: 'paid' });
    expect(found.payments.map((each) => [each.businessDate, each.amountCents])).toEqual([
      [date, 20_000],
      [later, 30_000],
    ]);
    const { rows } = await owner.query<{ category_id: string; payee_id: string }>(
      'SELECT category_id, payee_id FROM expenses WHERE bill_id = $1',
      [id],
    );
    expect(rows.every((row) => Number(row.category_id) === category)).toBe(true);
    expect(rows.every((row) => Number(row.payee_id) === supplier)).toBe(true);
    expect((await listSupplierBills(shopId, 'paid')).map((each) => each.id)).toContain(id);
    expect((await listSupplierBills(shopId, 'open')).map((each) => each.id)).not.toContain(id);
  });

  it('takes no more than is left, nor a payment before the bill or from another shop', async () => {
    const date = nextDate();
    const id = await addSupplierBill(member, shopId, bill(date, '100.00'));
    await payBill(member, shopId, payment(id, date, '60.00'));
    await refused(payBill(member, shopId, payment(id, date, '40.01')), 'bill_payment');
    await refused(payBill(member, shopId, payment(id, '2164-12-01', '1.00')), 'bill_payment');
    await expect(payBill(member, otherShop, payment(id, date, '1.00'))).rejects.toThrow();
    // Two payments that each fit, but not together: the second waits and is refused.
    const results = await Promise.allSettled([
      payBill(member, shopId, payment(id, date, '30.00')),
      payBill(member, shopId, payment(id, date, '30.00')),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((await getSupplierBill(shopId, id))!.bill.paidCents).toBe(9_000);
  });

  it('cannot be voided while paid, and comes free once the payment is voided', async () => {
    const date = nextDate();
    const id = await addSupplierBill(member, shopId, bill(date, '80.00'));
    const paymentId = await payBill(member, shopId, payment(id, date, '80.00'));
    const version = async () => (await getSupplierBill(shopId, id))!.bill.version;
    await refused(
      voidSupplierBill(admin, shopId, id, await version(), 'Entered twice', date),
      'bill_has_payments',
    );
    // Nor made smaller than what was paid, nor its payment moved to another bill.
    await expect(
      owner.query('UPDATE supplier_bills SET amount_cents = 7000 WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: 'SC070' });
    const other = await addSupplierBill(member, shopId, bill(date, '10.00'));
    await expect(
      owner.query('UPDATE expenses SET bill_id = $2 WHERE id = $1', [paymentId, other]),
    ).rejects.toMatchObject({ code: 'SC071' });

    await owner.query('UPDATE expenses SET voided_at = now() WHERE id = $1', [paymentId]);
    await voidSupplierBill(admin, shopId, id, await version(), 'Entered twice', date);
    expect((await getSupplierBill(shopId, id))!.bill).toMatchObject({
      status: 'void',
      openCents: 0,
      voidReason: 'Entered twice',
    });
    await refused(payBill(member, shopId, payment(id, date, '1.00')), 'bill_payment');
  });

  it('refused in a closed period, names its own date, not the one the form sent', async () => {
    const date = nextDate();
    const id = await addSupplierBill(member, shopId, bill(date, '12.00'));
    const { version } = (await getSupplierBill(shopId, id))!.bill;
    await owner.query(
      `INSERT INTO closed_periods (shop_id, period_start, period_end, note)
       VALUES ($1, $2, $2, 'Invented close')`,
      [shopId, date],
    );
    const error = await voidSupplierBill(
      admin,
      shopId,
      id,
      version,
      'Entered twice',
      '2001-01-01',
    ).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ClosedPeriodError);
    expect((error as ClosedPeriodError).businessDate).toBe(date);
  });

  it('names a supplier paid under its category, which does not pay staff (SC086, SC087)', async () => {
    const date = nextDate();
    await refused(
      addSupplierBill(member, shopId, bill(date, '5.00', { payeeId: String(stranger) })),
      'bill_payee',
    );
    await refused(
      addSupplierBill(member, shopId, bill(date, '5.00', { categoryId: String(wages) })),
      'bill_category',
    );
  });

  it('adds up what is owed by how late it is', async () => {
    const shop = otherShop;
    const add = async (date: string, due: string, amount: string) =>
      addSupplierBill(member, shop, bill(date, amount, { dueDate: due }));
    await add('2165-06-01', '2165-06-30', '100.00'); // 31 days late on 31 Jul
    await add('2165-07-01', '2165-07-20', '50.00'); // 11 days late
    await add('2165-07-25', '2165-08-05', '25.00'); // due in five days
    const later = await add('2165-07-30', '2165-09-30', '10.00'); // not due for weeks
    await payBill(member, shop, payment(later, '2165-07-31', '4.00'));

    expect(await getBillsOwed(shop, '2165-07-31')).toEqual({
      owedCents: 18_100,
      overdueCents: 15_000,
      dueSoonCents: 2_500,
      bills: 4,
      byAge: { notDue: 3_100, d1to30: 5_000, d31to60: 10_000, d61to90: 0, over90: 0 },
    });
    expect(ageBucket('2165-01-01', '2165-04-02')).toBe('over90');
    expect(ageBucket('2165-01-01', '2165-01-01')).toBe('notDue');
  });

  it('takes one payment toward a supplier, oldest bill first (the owner, 2026-12-06)', async () => {
    // A supplier of this test's own, so no earlier bill is in the way.
    const own = (
      await owner.query<{ id: number }>(
        `INSERT INTO payees (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
        [`Bills Stranger Tab ${RUN}`],
      )
    ).rows[0]!.id;
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      own,
      category,
    ]);
    const first = nextDate();
    const second = nextDate();
    const third = nextDate();
    const from = (date: string, amount: string) =>
      addSupplierBill(member, shopId, bill(date, amount, { payeeId: String(own) }));
    const a = await from(first, '30.00');
    const b = await from(second, '50.00');
    const c = await from(third, '40.00');
    const toSupplier = (date: string, amount: string, key = randomUUID()) =>
      supplierPaymentInput.parse({
        payeeId: String(own),
        businessDate: date,
        amountCents: amount,
        notes: 'Invented cash',
        idempotencyKey: key,
      });
    const open = async (id: number) => (await getSupplierBill(shopId, id))!.bill.openCents;

    // Dated before the last bill, so only the first two can take it.
    const key = randomUUID();
    expect(await paySupplier(member, shopId, toSupplier(second, '60.00', key))).toBe(2);
    expect([await open(a), await open(b), await open(c)]).toEqual([0, 2_000, 4_000]);
    // A retry of the same payment adds nothing.
    expect(await paySupplier(member, shopId, toSupplier(second, '60.00', key))).toBe(0);
    expect(await open(b)).toBe(2_000);

    // More than is owed on bills dated by then is refused whole.
    await expect(paySupplier(member, shopId, toSupplier(second, '20.01'))).rejects.toBeInstanceOf(
      SupplierPaymentError,
    );
    expect(await paySupplier(member, shopId, toSupplier(third, '60.00'))).toBe(2);
    expect([await open(b), await open(c)]).toEqual([0, 0]);
    const { rows } = await owner.query<{ amount_cents: string; category_id: string }>(
      `SELECT amount_cents, category_id FROM expenses
        WHERE bill_id = ANY($1::bigint[]) ORDER BY id`,
      [[a, b, c]],
    );
    expect(rows.map((row) => Number(row.amount_cents))).toEqual([3_000, 3_000, 2_000, 4_000]);
    expect(rows.every((row) => Number(row.category_id) === category)).toBe(true);
  });
});

describe('a bill payment corrected (review, 2026-12-18)', () => {
  function refile(principal: Principal, id: number, fields: Record<string, string>) {
    return correctExpense(
      principal,
      shopId,
      correctExpenseInput.parse({
        id: String(id),
        version: '1',
        amountCents: '100.00',
        categoryId: String(category),
        payeeId: String(supplier),
        staffId: '',
        notes: '',
        ...fields,
      }),
      '2165-06-01',
      'Invented refile',
    );
  }

  it('stays under its bill’s category and supplier (SC082)', async () => {
    const other = (
      await owner.query<{ id: number }>(
        `INSERT INTO expense_categories (name, normalized_key) VALUES ($1, lower($1))
         RETURNING id::int`,
        [`Bills Probe Rent ${RUN}`],
      )
    ).rows[0]!.id;
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      stranger,
      other,
    ]);
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      stranger,
      category,
    ]);
    await owner.query('INSERT INTO payee_categories (payee_id, category_id) VALUES ($1, $2)', [
      supplier,
      other,
    ]);
    const date = nextDate();
    const id = await addSupplierBill(member, shopId, bill(date, '100.00'));
    const payId = await payBill(member, shopId, payment(id, date, '100.00'));
    await refused(refile(admin, payId, { categoryId: String(other) }), 'bill_payment_fixed');
    await refused(refile(admin, payId, { payeeId: String(stranger) }), 'bill_payment_fixed');

    // Nor is it re-filed as someone's pay.
    const boss = await makeUser('owner');
    const person = (
      await owner.query<{ id: number }>(
        `INSERT INTO staff (name, normalized_key, all_shops) VALUES ($1, lower($1), true)
         RETURNING id::int`,
        [`Bills Probe Person ${RUN}`],
      )
    ).rows[0]!.id;
    try {
      await refused(
        refile(boss, payId, { categoryId: String(wages), payeeId: '', staffId: String(person) }),
        'bill_payment_fixed',
      );
    } finally {
      await owner.query('DELETE FROM staff WHERE id = $1', [person]);
    }

    // Its amount and notes can still be put right, within the bill.
    await refile(admin, payId, { amountCents: '90.00', notes: 'Invented: short paid' });
    expect((await getSupplierBill(shopId, id))!.bill).toMatchObject({
      categoryId: category,
      payeeId: supplier,
      paidCents: 90_00,
      status: 'open',
    });
  });
});
