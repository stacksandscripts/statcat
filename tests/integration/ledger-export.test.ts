import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { NextRequest } from 'next/server';
import type { Principal, Role } from '@/lib/auth/authorize';
import { can } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { LEDGER_KINDS } from '@/lib/reporting/ledger-export';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * The accountant's files (app/api/exports/[kind] and app/api/profit/csv),
 * against the real queries and a real database, in a shop of their own so
 * every row is the fixture's.
 *
 * Only who is asking and which shop they are in are stand-ins, since those
 * come from the request's cookie; and the activity log, which would need a
 * real account to point at. All names and figures are invented.
 */

const caller = vi.hoisted(() => ({
  principal: null as import('@/lib/auth/authorize').Principal | null,
  shop: { id: 0, name: '' } as { id: number; name: string } | null,
  activity: [] as unknown[][],
}));

vi.mock('@/lib/auth/current', () => ({
  authorize: async (capability: import('@/lib/auth/authorize').Capability) => {
    if (!caller.principal) return { ok: false, status: 401 };
    if (!can(caller.principal, capability)) return { ok: false, status: 403 };
    return { ok: true, principal: caller.principal };
  },
  requestMeta: async () => ({}),
}));
vi.mock('@/lib/shops/current', () => ({
  sessionShops: async () => ({ shop: caller.shop, shops: [], everyShop: [] }),
}));
vi.mock('@/lib/activity', () => ({
  recordActivity: async (...args: unknown[]) => {
    caller.activity.push(args);
  },
}));

const ledger = await import('@/app/api/exports/[kind]/route');
const profitCsv = await import('@/app/api/profit/csv/route');

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const SHOP_NAME = `Ledger Fixture ${RUN}`;
const OTHER_NAME = `Ledger Other ${RUN}`;
const BUYER = `Invented Buyer ${RUN}`;
const BRAND = `Ledger Brand ${RUN}`;
const NAME = `Ledger Soap ${RUN}`;
const RANGE = 'from=2093-03-01&to=2093-03-31';

let owner: Pool;
let shopId: number;
let otherId: number;

function as(role: Role): Principal {
  caller.principal = {
    id: '00000000-0000-4000-8000-00000000000a',
    email: `${role}@example.test`,
    displayName: `Test ${role}`,
    role,
    status: 'active',
    mustChangePassword: false,
  };
  return caller.principal;
}

async function download(kind: string, query = RANGE): Promise<Response> {
  return ledger.GET(new NextRequest(new URL(`/api/exports/${kind}?${query}`, 'http://localhost')), {
    params: Promise.resolve({ kind }),
  });
}

/** The file's rows under its header row, as cells keyed by header. */
async function rowsOf(response: Response): Promise<Record<string, string>[]> {
  const lines = (await response.text()).split('\r\n');
  const start = lines.indexOf('') + 1;
  const headers = lines[start]!.split(',');
  return lines
    .slice(start + 1)
    .filter((line) => line !== '')
    .map((line) => Object.fromEntries(line.split(',').map((cell, i) => [headers[i]!, cell])));
}

async function one<T>(sql: string, params: unknown[]): Promise<T> {
  const { rows } = await owner.query(sql, params);
  return rows[0] as T;
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  shopId = (
    await one<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [SHOP_NAME])
  ).id;
  caller.shop = { id: shopId, name: SHOP_NAME };
  otherId = (
    await one<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
      OTHER_NAME,
    ])
  ).id;

  const type = await one<{ id: number }>(
    `INSERT INTO product_types (name, normalized_key, unit_kind)
     VALUES ($1, lower($1), 'count') RETURNING id::int`,
    [`Ledger Type ${RUN}`],
  );
  const each =
    (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM product_sizes WHERE product_type_id = $1 ORDER BY id LIMIT 1`,
        [type.id],
      )
    ).rows[0] ??
    (await one<{ id: number }>(
      `INSERT INTO product_sizes (product_type_id, label, normalized_key, amount)
       VALUES ($1, 'Each', 'each', 1) RETURNING id::int`,
      [type.id],
    ));
  const brand = await one<{ id: number }>(
    `INSERT INTO brands (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [BRAND],
  );
  const variety = await one<{ id: number }>(
    `INSERT INTO varieties (canonical_name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [NAME],
  );
  const product = await one<{ id: number }>(
    `INSERT INTO products (product_type_id, brand_id, variety_id, cost_cents)
     VALUES ($1, $2, $3, 150) RETURNING id::int`,
    [type.id, brand.id, variety.id],
  );
  const buyer = await one<{ id: number }>(
    `INSERT INTO buyers (shop_id, name, normalized_key) VALUES ($1, $2, lower($2)) RETURNING id::int`,
    [shopId, BUYER],
  );
  const category = await one<{ id: number }>(
    `INSERT INTO expense_categories (name, normalized_key) VALUES ($1, lower($1)) RETURNING id::int`,
    [`Ledger Probe Supplies ${RUN}`],
  );
  const payee = await testPayee(owner, category.id);

  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes)
     VALUES ($1, '2093-03-02', 123456, '=cmd'), ($1, '2093-04-02', 99900, null)`,
    [shopId],
  );
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, cost_cents)
     VALUES ($1, '2093-03-01', $2, 'receipt', 50, 150)`,
    [shopId, product.id],
  );
  const cashSale = await one<{ id: number }>(
    `INSERT INTO bulk_sales
       (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label,
        size_amount, quantity, unit_price_cents, discount_cents)
     VALUES ($1, '2093-03-03', $2, $3, $4, $5, 'Each', 1, 4, 500, 100) RETURNING id::int`,
    [shopId, product.id, brand.id, variety.id, each.id],
  );
  const credit = await one<{ id: number }>(
    `INSERT INTO deferred_sales
       (shop_id, business_date, buyer_id, product_id, brand_id, variety_id, size_id, size_label,
        size_amount, quantity, unit_price_cents)
     VALUES ($1, '2093-03-04', $2, $3, $4, $5, $6, 'Each', 1, 10, 400) RETURNING id::int`,
    [shopId, buyer.id, product.id, brand.id, variety.id, each.id],
  );
  await owner.query(
    `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
     VALUES ($1, $2, '2093-03-10', 1500)`,
    [shopId, credit.id],
  );
  const bill = await one<{ id: number }>(
    `INSERT INTO supplier_bills
       (shop_id, business_date, due_date, payee_id, category_id, reference, amount_cents)
     VALUES ($1, '2093-03-05', '2093-03-20', $2, $3, 'INV-77', 9000) RETURNING id::int`,
    [shopId, payee, category.id],
  );
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, bill_id)
     VALUES ($1, '2093-03-06', 2500, $2, $3, $4)`,
    [shopId, category.id, payee, bill.id],
  );
  const loan = await one<{ id: number }>(
    `INSERT INTO cash_loans (shop_id, business_date, buyer_id, principal_cents, interest_cents)
     VALUES ($1, '2093-03-07', $2, 10000, 1000) RETURNING id::int`,
    [shopId, buyer.id],
  );
  await owner.query(
    `INSERT INTO loan_repayments (shop_id, cash_loan_id, business_date, amount_cents)
     VALUES ($1, $2, '2093-03-08', 10400)`,
    [shopId, loan.id],
  );

  // Stock moved between the shops: five in from the other shop, three out to
  // it. A move is saved under the shop that sent it.
  await owner.query(
    `INSERT INTO stock_movements (shop_id, business_date, product_id, kind, amount, cost_cents)
     VALUES ($1, '2093-03-01', $2, 'receipt', 20, 150)`,
    [otherId, product.id],
  );
  await owner.query(
    `INSERT INTO stock_movements (shop_id, to_shop_id, business_date, product_id, kind, amount)
     VALUES ($1, $2, '2093-03-11', $3, 'transfer', 5), ($2, $1, '2093-03-12', $3, 'transfer', 3)`,
    [otherId, shopId, product.id],
  );

  // One voided entry of each kind, in the range: in no file.
  const voided = async (table: string, id: number) =>
    owner.query(
      `UPDATE ${table} SET voided_at = now(), void_reason = 'entered twice' WHERE id = $1`,
      [id],
    );
  await voided(
    'daily_revenue',
    (
      await one<{ id: number }>(
        `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
         VALUES ($1, '2093-03-15', 77700) RETURNING id::int`,
        [shopId],
      )
    ).id,
  );
  await voided(
    'bulk_sales',
    (
      await one<{ id: number }>(
        `INSERT INTO bulk_sales
           (shop_id, business_date, product_id, brand_id, variety_id, size_id, size_label,
            size_amount, quantity, unit_price_cents)
         VALUES ($1, '2093-03-16', $2, $3, $4, $5, 'Each', 1, 2, 500) RETURNING id::int`,
        [shopId, product.id, brand.id, variety.id, each.id],
      )
    ).id,
  );
  await voided(
    'deferred_payments',
    (
      await one<{ id: number }>(
        `INSERT INTO deferred_payments (shop_id, deferred_sale_id, business_date, amount_cents)
         VALUES ($1, $2, '2093-03-17', 300) RETURNING id::int`,
        [shopId, credit.id],
      )
    ).id,
  );
  await voided(
    'expenses',
    (
      await one<{ id: number }>(
        `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, bill_id)
         VALUES ($1, '2093-03-18', 1100, $2, $3, $4) RETURNING id::int`,
        [shopId, category.id, payee, bill.id],
      )
    ).id,
  );
  await voided(
    'loan_repayments',
    (
      await one<{ id: number }>(
        `INSERT INTO loan_repayments (shop_id, cash_loan_id, business_date, amount_cents)
         VALUES ($1, $2, '2093-03-19', 200) RETURNING id::int`,
        [shopId, loan.id],
      )
    ).id,
  );

  // Returns, in April so March's figures above stand: one bar of the cash
  // sale back for cash and into stock, one of the credit sale off the account.
  await owner.query(
    `INSERT INTO sale_returns
       (shop_id, business_date, bulk_sale_id, quantity, refund_cents, refund_tax_cents,
        refund_method, restock, reason)
     VALUES ($1, '2093-04-05', $2, 1, 475, 0, 'cash', true, 'Wrong scent')`,
    [shopId, cashSale.id],
  );
  await owner.query(
    `INSERT INTO sale_returns
       (shop_id, business_date, deferred_sale_id, quantity, refund_cents, refund_tax_cents,
        refund_method, restock, reason)
     VALUES ($1, '2093-04-06', $2, 1, 400, 0, 'account', false, 'Damaged')`,
    [shopId, credit.id],
  );
});

afterAll(async () => {
  for (const table of [
    'stock_movements',
    'sale_returns',
    'loan_repayments',
    'cash_loans',
    'deferred_payments',
    'deferred_sales',
    'bulk_sales',
    'expenses',
    'supplier_bills',
    'daily_revenue',
  ]) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [
      [shopId, otherId],
    ]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])
         OR (table_name = 'expense_categories'
             AND coalesce(row_after ->> 'name', row_before ->> 'name') LIKE 'Ledger Probe %')`,
    [[String(shopId), String(otherId)]],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('DELETE FROM stock_balances WHERE shop_id = ANY($1::bigint[])', [
    [shopId, otherId],
  ]);
  await owner.query('DELETE FROM buyers WHERE shop_id = $1', [shopId]);
  await owner.query(
    `DELETE FROM payee_categories WHERE category_id IN
       (SELECT id FROM expense_categories WHERE name LIKE 'Ledger Probe %')`,
  );
  await owner.query(`DELETE FROM expense_categories WHERE name LIKE 'Ledger Probe %'`);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [[shopId, otherId]]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

beforeEach(() => {
  caller.shop = { id: shopId, name: SHOP_NAME };
  caller.principal = null;
  caller.activity = [];
});

describe('GET /api/exports/[kind]', () => {
  it('sends nobody to sign in and 403 to a member, with no file and no record', async () => {
    expect((await download('sales')).status).toBe(303);
    as('member');
    expect((await download('sales')).status).toBe(403);
    expect(caller.activity).toHaveLength(0);
  });

  it('answers 404 for a kind that is not a listing', async () => {
    as('admin');
    expect((await download('passwords')).status).toBe(404);
    expect(caller.activity).toHaveLength(0);
  });

  it('serves every listing as a CSV named for the shop, kind and range, and records it', async () => {
    as('admin');
    for (const kind of LEDGER_KINDS) {
      caller.activity = [];
      const response = await download(kind);
      expect(response.status, kind).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('Content-Disposition')).toContain(
        `-${kind}-2093-03-01-to-2093-03-31.csv`,
      );
      const text = await response.text();
      expect(text).toContain(`# Shop,${SHOP_NAME}`);
      expect(text).toContain('Voided entries excluded.');
      expect(caller.activity).toHaveLength(1);
      expect(caller.activity[0]![1]).toBe('report_exported');
      expect(caller.activity[0]![2]).toMatchObject({ kind, shopId, format: 'csv' });
    }
  });

  it('lists counter revenue in the range only, with a formula-looking note made text', async () => {
    as('admin');
    const rows = await rowsOf(await download('counter'));
    expect(rows).toEqual([
      {
        Date: '2093-03-02',
        Takings: '1234.56',
        'Sales tax in takings': '0.00',
        'Held for others': '0.00',
        Revenue: '1234.56',
        Notes: "'=cmd",
        'Recorded by': '',
      },
    ]);
  });

  it('lists a cash sale line with its discount and total, and its cost only for the owner', async () => {
    as('admin');
    const [admin] = await rowsOf(await download('sales'));
    expect(admin).toMatchObject({
      Date: '2093-03-03',
      Product: `${BRAND} ${NAME}`,
      'Sold as': 'Each',
      Quantity: '4',
      'Unit price': '5.00',
      Discount: '1.00',
      Total: '19.00',
      Tax: '0.00',
    });
    expect(admin).not.toHaveProperty('Unit cost');

    as('owner');
    const [owned] = await rowsOf(await download('sales'));
    expect(owned).toHaveProperty('Unit cost');
  });

  it('lists a credit sale with what was paid, and its payment split into revenue and tax', async () => {
    as('admin');
    const [sale] = await rowsOf(await download('credit-sales'));
    expect(sale).toMatchObject({
      Date: '2093-03-04',
      Buyer: BUYER,
      Total: '40.00',
      'Paid to date': '15.00',
      'Written off': 'no',
    });
    const [payment] = await rowsOf(await download('credit-payments'));
    expect(payment).toMatchObject({
      Date: '2093-03-10',
      Buyer: BUYER,
      'Sale date': '2093-03-04',
      Amount: '15.00',
      Revenue: '15.00',
      Tax: '0.00',
    });
  });

  it('lists a bill with what was paid and what is still owed', async () => {
    as('admin');
    const [bill] = await rowsOf(await download('bills'));
    expect(bill).toMatchObject({
      'Bill date': '2093-03-05',
      Due: '2093-03-20',
      Reference: 'INV-77',
      Amount: '90.00',
      'Paid to date': '25.00',
      'Still owed': '65.00',
    });
  });

  it('lists a loan and its repayment, with only what is past the principal as interest', async () => {
    as('admin');
    const [loan] = await rowsOf(await download('loans'));
    expect(loan).toMatchObject({
      Borrower: BUYER,
      Principal: '100.00',
      'Interest agreed': '10.00',
      'To repay': '110.00',
      'Repaid to date': '104.00',
    });
    const [repayment] = await rowsOf(await download('loan-repayments'));
    expect(repayment).toMatchObject({
      Date: '2093-03-08',
      'Loan date': '2093-03-07',
      Amount: '104.00',
      'Of which interest': '4.00',
    });
  });

  it('lists stock entries, with the cost given only for the owner', async () => {
    as('admin');
    const [entry] = await rowsOf(await download('stock'));
    expect(entry).toMatchObject({
      Date: '2093-03-01',
      Entry: 'Received',
      Product: `${BRAND} ${NAME}`,
      Amount: '50.000',
      Unit: 'units',
    });
    expect(entry).not.toHaveProperty('Cost given');
    as('owner');
    const [owned] = await rowsOf(await download('stock'));
    expect(owned).toMatchObject({ 'Cost given': '1.50' });
  });
});

describe('what a download refuses (review, 2026-12-18)', () => {
  it('refuses dates that are not a range, with a status and no file or record', async () => {
    as('admin');
    for (const query of [
      'from=2093-02-30&to=2093-03-31',
      'from=yesterday',
      'from=2093-03-31&to=2093-03-01',
      // Longer than a report may cover, with the first entry in 2093.
      'from=2001-01-01&to=2093-03-31',
    ]) {
      const response = await download('sales', query);
      expect(response.status, query).toBe(400);
      expect(response.headers.get('Content-Type'), query).toContain('application/json');
      expect(response.headers.get('Content-Disposition')).toBeNull();
    }
    as('owner');
    const profit = await profitCsv.GET(
      new NextRequest(new URL('/api/profit/csv?from=2093-03-31&to=2093-03-01', 'http://localhost')),
    );
    expect(profit.status).toBe(400);
    expect(caller.activity).toHaveLength(0);
  });

  it('refuses a session with no shop chosen, rather than saving the shop chooser', async () => {
    caller.shop = null;
    as('owner');
    expect((await download('sales')).status).toBe(409);
    const profit = await profitCsv.GET(
      new NextRequest(new URL(`/api/profit/csv?${RANGE}`, 'http://localhost')),
    );
    expect(profit.status).toBe(409);
    expect(caller.activity).toHaveLength(0);
  });

  it('refuses a shops value that is not "all", rather than answering for one shop', async () => {
    as('owner');
    const response = await profitCsv.GET(
      new NextRequest(new URL(`/api/profit/csv?${RANGE}&shops=every`, 'http://localhost')),
    );
    expect(response.status).toBe(400);
    expect(caller.activity).toHaveLength(0);
  });
});

describe('stock moved between shops, voided entries and returns (review, 2026-12-18)', () => {
  it('lists a move in the file of the shop that received it, and of the shop that sent it', async () => {
    as('admin');
    const moves = (await rowsOf(await download('stock'))).filter((row) =>
      row.Entry!.includes('another shop'),
    );
    expect(moves).toMatchObject([
      {
        Date: '2093-03-11',
        Entry: 'Received from another shop',
        Amount: '5.000',
        'Sent to': '',
        'From shop': OTHER_NAME,
      },
      {
        Date: '2093-03-12',
        Entry: 'Sent to another shop',
        Amount: '3.000',
        'Sent to': OTHER_NAME,
        'From shop': '',
      },
    ]);

    // The other shop's file is the mirror image.
    caller.shop = { id: otherId, name: OTHER_NAME };
    const mirror = (await rowsOf(await download('stock'))).filter((row) =>
      row.Entry!.includes('another shop'),
    );
    expect(mirror.map((row) => [row.Date, row.Entry, row['Sent to'], row['From shop']])).toEqual([
      ['2093-03-11', 'Sent to another shop', SHOP_NAME, ''],
      ['2093-03-12', 'Received from another shop', '', SHOP_NAME],
    ]);
  });

  it('leaves a voided entry of every kind out of its file', async () => {
    as('admin');
    const dates = async (kind: string, column = 'Date') =>
      (await rowsOf(await download(kind))).map((row) => row[column]);
    expect(await dates('counter')).toEqual(['2093-03-02']);
    expect(await dates('sales')).toEqual(['2093-03-03']);
    expect(await dates('credit-payments')).toEqual(['2093-03-10']);
    expect(await dates('loan-repayments')).toEqual(['2093-03-08']);
    // The voided payment of 11.00 is not in what the bill has had paid.
    expect((await rowsOf(await download('bills')))[0]).toMatchObject({ 'Paid to date': '25.00' });
  });

  it('lists each return with its sale, refund, how it was refunded and whether it restocked', async () => {
    as('admin');
    const rows = await rowsOf(await download('returns', 'from=2093-04-01&to=2093-04-30'));
    expect(rows).toMatchObject([
      {
        Date: '2093-04-05',
        'Sale date': '2093-03-03',
        Sale: 'Cash sale',
        Product: `${BRAND} ${NAME}`,
        Quantity: '1',
        Refund: '4.75',
        Refunded: 'In cash',
        'Back in stock': 'yes',
        Reason: 'Wrong scent',
      },
      {
        Date: '2093-04-06',
        'Sale date': '2093-03-04',
        Sale: 'Credit sale',
        Buyer: BUYER,
        Quantity: '1',
        Refund: '4.00',
        Refunded: 'Off the account',
        'Back in stock': 'no',
        Reason: 'Damaged',
      },
    ]);
    // The stock the cash return put back is a stock entry of that day.
    const stock = await rowsOf(await download('stock', 'from=2093-04-01&to=2093-04-30'));
    expect(stock).toMatchObject([{ Date: '2093-04-05', Entry: 'Returned by a buyer' }]);
  });
});

describe('GET /api/profit/csv?shops=all (review, 2026-12-18)', () => {
  const request = () =>
    new NextRequest(new URL(`/api/profit/csv?${RANGE}&shops=all`, 'http://localhost'));

  it('is the owner’s alone', async () => {
    as('admin');
    expect((await profitCsv.GET(request())).status).toBe(403);
    expect(caller.activity).toHaveLength(0);
  });

  it('writes a column per shop, named for all shops, with no shop chosen, and records it', async () => {
    as('owner');
    caller.shop = null;
    const response = await profitCsv.GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toContain(
      '-all-shops-profit-2093-03-01-to-2093-03-31.csv',
    );
    const lines = (await response.text()).split('\r\n');
    const header = lines.find((line) => line.startsWith('Section,Line,'))!.split(',');
    expect(header).toContain(SHOP_NAME);
    expect(header).toContain(OTHER_NAME);
    expect(header.at(-1)).toBe('All shops');
    expect(caller.activity).toHaveLength(1);
    expect(caller.activity[0]![2]).toMatchObject({
      format: 'csv',
      report: 'profit',
      shopId: null,
      allShops: true,
    });
  });
});

describe('GET /api/profit/csv', () => {
  const request = () => new NextRequest(new URL(`/api/profit/csv?${RANGE}`, 'http://localhost'));

  it('is the owner’s alone, as every figure at cost is', async () => {
    expect((await profitCsv.GET(request())).status).toBe(303);
    as('admin');
    expect((await profitCsv.GET(request())).status).toBe(403);
    expect(caller.activity).toHaveLength(0);
  });

  it('writes the statement line by line, with sections that add up to their totals', async () => {
    as('owner');
    const response = await profitCsv.GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toContain(
      '-profit-2093-03-01-to-2093-03-31.csv',
    );
    const text = await response.text();
    // Counter 1,234.56 + cash sale 19.00 + interest 4.00, and the credit sale
    // of 40.00 on the day it was sold, not the 15.00 paid on it.
    expect(text).toContain('Revenue,Counter revenue,1234.56');
    expect(text).toContain('Revenue,Product sales,19.00');
    expect(text).toContain('Revenue,Credit sales,40.00');
    expect(text).toContain('Revenue,Loan interest,4.00');
    expect(text).toContain('Revenue,Total revenue,1297.56');
    // Five moved in and three out, at 1.50, are neither bought nor sold.
    expect(text).toContain('Cost of goods sold,"Stock moved in from other shops, at cost",7.50');
    expect(text).toContain(
      'Cost of goods sold,"Less stock moved out to other shops, at cost",-4.50',
    );
    // 50 received, 14 sold, 5 in and 3 out: 38 left at 1.50.
    expect(text).toContain('Cost of goods sold,Less stock at cost at the end,-57.00');
    expect(text).toContain('Net profit,Net profit,');
    expect(caller.activity[0]![2]).toMatchObject({ format: 'csv', report: 'profit', shopId });
  });
});
