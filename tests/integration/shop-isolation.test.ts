import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { getExpenseEntries } from '@/lib/reporting/expenses';
import { getPackReceipts } from '@/lib/reporting/packs';
import { getTotals } from '@/lib/reporting/queries';
import { addBuyer, listBuyers } from '@/lib/revenue/buyers';
import { getDeferredSale, getDeferredSales, getPaymentsForSale } from '@/lib/revenue/deferred';
import { EntryInAnotherShopError } from '@/lib/revenue/errors';
import {
  addDeferredPayment,
  addDeferredSale,
  addExpense,
  addPackReceipt,
  addBulkSale,
  closePeriod,
  correctCounterRevenue,
  correctDeferredPayment,
  correctDeferredSale,
  correctExpense,
  correctPackReceipt,
  correctStockMovement,
  correctBulkSale,
  listOpenClosedPeriods,
  recordCounterRevenue,
  reopenPeriod,
  voidRow,
  writeOffDeferredSale,
} from '@/lib/revenue/mutations';
import { getDay, getDayHistory, getRecentDays } from '@/lib/revenue/queries';
import { ENTRY_KINDS, search } from '@/lib/search/queries';
import { deleteAuthEvents, deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';
import { stockedProduct, testType, type TestType } from './products';

/** The weight type the tests sell from, with its QP, HP and LB sizes. */
let coffee: TestType;

/**
 * Two shops in one database, kept apart.
 *
 * The same people may work in both shops, so nothing about the person keeps them
 * apart: the shop does. One shop gets an entry of every kind, and the other
 * shop then tries to read each one and change each one by id. Every read
 * comes back empty and every change is refused with nothing written, while
 * the first shop still sees and can change all of it, which is what makes the
 * empty reads mean something.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const DATE = '2152-03-04';
const TOKEN = `isolation${randomUUID().slice(0, 8)}`;

let owner: Pool;
let admin: Principal;
let userId: string;
let home: number;
let away: number;

/** Every entry made in the home shop, by kind. */
const made = {} as {
  counter: number;
  expense: number;
  weight: number;
  pack: number;
  buyer: number;
  sale: number;
  payment: number;
  period: number;
  category: number;
  product: number;
  stock: number;
};

/** The version a row has now, to show a refused change wrote nothing. */
async function version(table: string, id: number): Promise<number> {
  const { rows } = await owner.query<{ version: number }>(
    `SELECT version FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]!.version;
}

async function makeShop(name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [name],
  );
  return Number(rows[0]!.id);
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  home = await makeShop('Isolation home');
  away = await makeShop('Isolation away');

  const email = `isolation-${randomUUID()}@authtest.local`;
  const user = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'admin', 'active') RETURNING id`,
    [email],
  );
  userId = user.rows[0]!.id;
  admin = {
    id: userId,
    email,
    displayName: null,
    role: 'admin',
    status: 'active',
    mustChangePassword: false,
  };
  coffee = await testType(admin);

  const category = await owner.query<{ id: number }>(
    `SELECT id FROM expense_categories WHERE normalized_key = 'premises'`,
  );
  made.category = category.rows[0]!.id;
  const key = () => randomUUID();

  made.counter = await recordCounterRevenue(admin, home, {
    businessDate: DATE,
    amountCents: 10_000,
    notes: `Counter ${TOKEN}`,
    idempotencyKey: key(),
  });
  made.expense = await addExpense(admin, home, {
    businessDate: DATE,
    amountCents: 2_000,
    categoryId: made.category,
    payeeId: await testPayee(owner, made.category),
    notes: `Expense ${TOKEN}`,
    idempotencyKey: key(),
  });
  // A product, with stock received at this shop (migration 0034).
  made.product = await stockedProduct(admin, home, DATE, 'Isolation Brand', 'Isolation Strain');
  made.stock = (
    await owner.query<{ id: number }>(
      'SELECT id::int FROM stock_movements WHERE product_id = $1 AND shop_id = $2',
      [made.product, home],
    )
  ).rows[0]!.id;
  made.weight = await addBulkSale(admin, home, {
    businessDate: DATE,
    productId: made.product,
    sizeId: coffee.sizes.qp!,
    quantity: 1,
    unitPriceCents: 3_000,
    idempotencyKey: key(),
  });
  made.pack = await addPackReceipt(admin, home, {
    businessDate: DATE,
    productId: made.product,
    sizeId: coffee.sizes.lb!,
    expectedQuantity: 2,
    actualQuantity: 2,
    notes: `Pack ${TOKEN}`,
    idempotencyKey: key(),
  });
  made.buyer = (await addBuyer(admin, home, `Buyer ${TOKEN}`)).id;
  made.sale = await addDeferredSale(admin, home, {
    businessDate: DATE,
    buyerId: made.buyer,
    productId: made.product,
    sizeId: coffee.sizes.lb!,
    quantity: 1,
    unitPriceCents: 50_000,
    dueDate: null,
    notes: `Sale ${TOKEN}`,
    idempotencyKey: key(),
  });
  made.payment = await addDeferredPayment(admin, home, {
    saleId: made.sale,
    businessDate: DATE,
    amountCents: 1_000,
    notes: `Payment ${TOKEN}`,
    idempotencyKey: key(),
  });
  made.period = await closePeriod(admin, home, '2152-05-01', '2152-05-31', null);
}, 60_000);

afterAll(async () => {
  const shops = [home, away];
  for (const table of [
    'deferred_payments',
    'deferred_sales',
    'daily_revenue',
    'expenses',
    'bulk_sales',
    'pack_receipts',
    'stock_movements',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shops]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('DELETE FROM closed_periods WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('DELETE FROM buyers WHERE shop_id = ANY($1::bigint[])', [shops]);
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR table_name = 'shops' AND row_id = ANY($1::text[])`,
    [shops.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shops]);
  await deleteUnreferencedLookups(owner);
  await deleteAuthEvents(owner, 'user_id = $1', [userId]);
  await owner.query('DELETE FROM app_users WHERE id = $1', [userId]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

describe('another shop reads nothing of this one', () => {
  it('sees an empty day, and no history for it', async () => {
    const day = await getDay(away, DATE);
    expect(day.counterRevenue).toBeNull();
    expect(day.expenses).toEqual([]);
    expect(day.bulkSales).toEqual([]);
    expect(day.deferredPayments).toEqual([]);
    expect(day.totalRevenueCents).toBe(0);
    expect(await getDayHistory(away, DATE)).toEqual([]);

    // The same reads from the home shop find all of it.
    const mine = await getDay(home, DATE);
    expect(mine.counterRevenue?.id).toBe(made.counter);
    expect(mine.expenses.map((e) => e.id)).toEqual([made.expense]);
    expect(mine.bulkSales.map((w) => w.id)).toEqual([made.weight]);
    expect(mine.deferredPayments.map((p) => p.id)).toEqual([made.payment]);
    expect((await getDayHistory(home, DATE)).length).toBeGreaterThan(0);
  });

  it('counts none of it in its totals or recent days', async () => {
    const totals = await getTotals(away, DATE, DATE);
    expect(totals.totalRevenueCents).toBe(0);
    expect(totals.expensesCents).toBe(0);
    expect((await getTotals(home, DATE, DATE)).totalRevenueCents).toBe(14_000);

    const recent = await getRecentDays(away, 3, DATE);
    expect(recent.every((day) => Number(day.totalRevenueCents) === 0)).toBe(true);
  });

  it('lists none of its expenses, packs, buyers, debts or payments', async () => {
    expect(await getExpenseEntries(away, DATE, DATE, null)).toEqual([]);
    expect(await getPackReceipts(away, DATE, DATE)).toEqual([]);
    expect((await listBuyers(away)).map((b) => b.id)).not.toContain(made.buyer);
    expect((await getDeferredSales(away, 'open')).map((s) => s.id)).not.toContain(made.sale);
    expect(await getDeferredSale(away, made.sale)).toBeNull();
    expect(await getPaymentsForSale(away, made.sale)).toEqual([]);

    expect((await getExpenseEntries(home, DATE, DATE, null)).length).toBe(1);
    expect((await getPackReceipts(home, DATE, DATE)).length).toBe(1);
    expect(await getDeferredSale(home, made.sale)).not.toBeNull();
  });

  it('finds none of it by searching', async () => {
    const search_ = (shopId: number) =>
      search({ shopId, query: TOKEN, from: DATE, to: DATE, kinds: ENTRY_KINDS });
    expect(await search_(away)).toEqual([]);
    expect((await search_(home)).length).toBeGreaterThan(0);
  });

  it('sees none of its closed periods', async () => {
    expect((await listOpenClosedPeriods(admin, away)).map((p) => p.id)).not.toContain(made.period);
  });
});

describe('another shop changes nothing of this one', () => {
  const refused = (change: Promise<unknown>) =>
    expect(change).rejects.toBeInstanceOf(EntryInAnotherShopError);

  it('cannot correct any entry', async () => {
    const v = (table: string, id: number) => version(table, id);

    const counter = await v('daily_revenue', made.counter);
    await refused(
      correctCounterRevenue(
        admin,
        away,
        made.counter,
        counter,
        1,
        null,
        DATE,
        [],
        'Correcting a test entry',
      ),
    );
    expect(await v('daily_revenue', made.counter)).toBe(counter);

    const expense = await v('expenses', made.expense);
    await refused(
      correctExpense(
        admin,
        away,
        {
          id: made.expense,
          version: expense,
          amountCents: 1,
          categoryId: made.category,
          payeeId: await testPayee(owner, made.category),
          notes: null,
        },
        DATE,
        'Correcting a test entry',
      ),
    );
    expect(await v('expenses', made.expense)).toBe(expense);

    const weight = await v('bulk_sales', made.weight);
    await refused(
      correctBulkSale(
        admin,
        away,
        {
          id: made.weight,
          version: weight,
          productId: made.product,
          sizeId: coffee.sizes.qp!,
          quantity: 9,
          unitPriceCents: 1,
        },
        DATE,
        'Correcting a test entry',
      ),
    );
    expect(await v('bulk_sales', made.weight)).toBe(weight);

    const pack = await v('pack_receipts', made.pack);
    await refused(
      correctPackReceipt(
        admin,
        away,
        {
          id: made.pack,
          version: pack,
          productId: made.product,
          sizeId: coffee.sizes.lb!,
          expectedQuantity: 9,
          actualQuantity: 9,
          notes: null,
        },
        DATE,
        'Correcting a test entry',
      ),
    );
    expect(await v('pack_receipts', made.pack)).toBe(pack);

    const sale = await v('deferred_sales', made.sale);
    await refused(
      correctDeferredSale(
        admin,
        away,
        {
          id: made.sale,
          version: sale,
          businessDate: DATE,
          buyerId: made.buyer,
          productId: made.product,
          sizeId: coffee.sizes.lb!,
          quantity: 9,
          unitPriceCents: 99_999,
          dueDate: null,
          notes: null,
        },
        'Correcting a test entry',
      ),
    );
    expect(await v('deferred_sales', made.sale)).toBe(sale);

    // Stock is one pool, but each entry belongs to the shop that logged it.
    const stock = await v('stock_movements', made.stock);
    await refused(
      correctStockMovement(
        admin,
        away,
        { id: made.stock, version: stock, amount: '1', notes: null },
        DATE,
        'Correcting a test entry',
      ),
    );
    expect(await v('stock_movements', made.stock)).toBe(stock);

    const payment = await v('deferred_payments', made.payment);
    await refused(
      correctDeferredPayment(
        admin,
        away,
        { id: made.payment, version: payment, amountCents: 1, notes: null },
        DATE,
        'Correcting a test entry',
      ),
    );
    expect(await v('deferred_payments', made.payment)).toBe(payment);
  });

  it('cannot void any entry, or write off a debt', async () => {
    for (const [table, id] of [
      ['daily_revenue', made.counter],
      ['expenses', made.expense],
      ['bulk_sales', made.weight],
      ['pack_receipts', made.pack],
      ['deferred_payments', made.payment],
      ['deferred_sales', made.sale],
    ] as const) {
      const before = await version(table, id);
      await refused(voidRow(admin, away, table, id, before, 'Not mine', DATE));
      expect(await version(table, id), table).toBe(before);
    }

    const sale = await version('deferred_sales', made.sale);
    await refused(writeOffDeferredSale(admin, away, made.sale, sale, 'Not mine', DATE));
    expect(await version('deferred_sales', made.sale)).toBe(sale);
  });

  it('cannot reopen its closed period', async () => {
    await refused(reopenPeriod(admin, away, made.period));
    expect((await listOpenClosedPeriods(admin, home)).map((p) => p.id)).toContain(made.period);
  });

  it('cannot put its own entries against this shop', async () => {
    // A payment into the away shop against the home shop's sale: the database
    // refuses it (SC005), whatever the application does.
    await expect(
      addDeferredPayment(admin, away, {
        saleId: made.sale,
        businessDate: DATE,
        amountCents: 1,
        notes: null,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow('That payment belongs to a different shop than the sale it settles.');
  });

  it('cannot pass off one of this shop’s entries as its own by reusing its key', async () => {
    // A retried save returns the entry its key already made. The lookup did
    // not ask which shop, so the other shop's "save" answered with this
    // shop's entry, as though it had been recorded there.
    const key = randomUUID();
    const date = '2191-07-07';
    const mine = await recordCounterRevenue(admin, home, {
      businessDate: date,
      amountCents: 4_200,
      notes: null,
      idempotencyKey: key,
    });
    await expect(
      recordCounterRevenue(admin, away, {
        businessDate: date,
        amountCents: 1,
        notes: null,
        idempotencyKey: key,
      }),
    ).rejects.toMatchObject({ name: 'EntryNotFoundAfterRetryError' });
    expect((await getDay(away, date)).counterRevenue).toBeNull();

    // The same shop retrying still gets its own entry back.
    await expect(
      recordCounterRevenue(admin, home, {
        businessDate: date,
        amountCents: 4_200,
        notes: null,
        idempotencyKey: key,
      }),
    ).resolves.toBe(mine);
  });

  it('says the same of a credit sale and a credit payment whose key another shop used', async () => {
    // These two read the first row of an empty answer instead, so the other
    // shop's save failed with a TypeError rather than saying what happened.
    const keys = await owner.query<{ sale: string; payment: string }>(
      `SELECT (SELECT idempotency_key FROM deferred_sales WHERE id = $1) AS sale,
              (SELECT idempotency_key FROM deferred_payments WHERE id = $2) AS payment`,
      [made.sale, made.payment],
    );
    const product = await stockedProduct(admin, away, DATE, 'Away Brand', 'Away Strain');
    const buyerId = (await addBuyer(admin, away, `Away buyer ${TOKEN}`)).id;
    const sale = {
      businessDate: DATE,
      buyerId,
      productId: product,
      sizeId: coffee.sizes.lb!,
      quantity: 1,
      unitPriceCents: 50_000,
      dueDate: null,
      notes: null,
    };
    await expect(
      addDeferredSale(admin, away, { ...sale, idempotencyKey: keys.rows[0]!.sale }),
    ).rejects.toMatchObject({ name: 'EntryNotFoundAfterRetryError' });

    const awaySale = await addDeferredSale(admin, away, { ...sale, idempotencyKey: randomUUID() });
    await expect(
      addDeferredPayment(admin, away, {
        saleId: awaySale,
        businessDate: DATE,
        amountCents: 100,
        notes: null,
        idempotencyKey: keys.rows[0]!.payment,
      }),
    ).rejects.toMatchObject({ name: 'EntryNotFoundAfterRetryError' });
  });
});
