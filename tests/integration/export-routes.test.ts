import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { NextRequest } from 'next/server';
import type { Principal, Role } from '@/lib/auth/authorize';
import { can } from '@/lib/auth/authorize';
import { closeDatabase } from '@/lib/db/client';
import { pdfText } from '../unit/pdf-text';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * The file downloads (app/api/expenses/export, app/api/reports/pdf and
 * app/api/reports/export), against
 * the real queries and a real database.
 *
 * Only who is asking and which shop they are in are stand-ins, since those
 * come from the request's cookie; and the activity log, which would need a
 * real account to point at. Everything in the file comes from rows written
 * here. All names and figures are invented.
 */

const caller = vi.hoisted(() => ({
  principal: null as import('@/lib/auth/authorize').Principal | null,
  shop: { id: 0, name: '' },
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
vi.mock('@/lib/shops/current', () => ({ currentShop: async () => caller.shop }));
vi.mock('@/lib/activity', () => ({
  recordActivity: async (...args: unknown[]) => {
    caller.activity.push(args);
  },
}));

const expensesExport = await import('@/app/api/expenses/export/route');
const reportPdf = await import('@/app/api/reports/pdf/route');
const reportCsv = await import('@/app/api/reports/export/route');
const paySummary = await import('@/app/api/pay/[id]/summary/route');
const profitPdf = await import('@/app/api/profit/pdf/route');

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const SHOP_NAME = `Export Fixture ${RUN}`;
const STAFF_NAME = `Invented Staffer ${RUN}`;

let owner: Pool;
let shopId: number;
let rent: number;
let salary: number;
let staffId: number;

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

function get(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost'));
}

beforeAll(async () => {
  owner = new Pool({ connectionString: OWNER_URL, max: 4 });
  const shop = await owner.query<{ id: string }>(
    `INSERT INTO shops (name) VALUES ($1) RETURNING id`,
    [SHOP_NAME],
  );
  shopId = Number(shop.rows[0]!.id);
  caller.shop = { id: shopId, name: SHOP_NAME };

  const categories = await owner.query<{ id: number; normalized_key: string }>(
    `SELECT id::int, normalized_key FROM expense_categories WHERE normalized_key IN ('premises', 'salary')`,
  );
  rent = categories.rows.find((c) => c.normalized_key === 'premises')!.id;
  salary = categories.rows.find((c) => c.normalized_key === 'salary')!.id;
  const staff = await owner.query<{ id: number }>(
    `INSERT INTO staff (name, normalized_key, all_shops) VALUES ($1, lower($1), true) RETURNING id::int`,
    [STAFF_NAME],
  );

  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id, notes)
     VALUES ($1, '2092-05-02', 30000, $2, $3, '=SUM(A1:A9)')`,
    [shopId, rent, await testPayee(owner, rent)],
  );
  await owner.query(
    `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, staff_id)
     VALUES ($1, '2092-05-03', 10000, $2, $3)`,
    [shopId, salary, staff.rows[0]!.id],
  );
  staffId = staff.rows[0]!.id;
  await owner.query(
    `INSERT INTO daily_revenue (shop_id, business_date, amount_cents)
     VALUES ($1, '2092-05-02', 123400)`,
    [shopId],
  );
});

afterAll(async () => {
  for (const table of ['expenses', 'daily_revenue']) {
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
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
});

beforeEach(() => {
  caller.principal = null;
  caller.activity = [];
});

describe('GET /api/expenses/export', () => {
  const PATH = '/api/expenses/export?from=2092-05-01&to=2092-05-31';

  it('sends nobody to sign in, with no file', async () => {
    const response = await expensesExport.GET(get(PATH));
    expect(response.status).toBe(303);
    expect(caller.activity).toHaveLength(0);
  });

  it('exports the range as CSV, named for the shop and range, never cached', async () => {
    as('member');
    const response = await expensesExport.GET(get(PATH));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="statcat-.+-expenses-2092-05-01-to-2092-05-31\.csv"$/,
    );

    const csv = await response.text();
    const rows = csv.split('\r\n');
    expect(rows).toContain(`# Shop,${SHOP_NAME}`);
    expect(rows).toContain('# Category filter,all');
    expect(rows).toContain('Total,,400.00,');
    expect(rows).toContain('Premises,1,300.00,75%');
    expect(rows).toContain('Salary,1,100.00,25%');
    // A note that looks like a formula is escaped, not handed to a spreadsheet.
    expect(csv).not.toMatch(/,=SUM/);
    expect(csv).toContain('SUM(A1:A9)');

    expect(caller.activity).toHaveLength(1);
    expect(caller.activity[0]![1]).toBe('report_exported');
    expect(caller.activity[0]![2]).toMatchObject({ kind: 'expenses', shopId, bytes: csv.length });
  });

  it('leaves who a salary paid out of anyone’s export but the owner’s', async () => {
    as('admin');
    const adminCsv = await (await expensesExport.GET(get(PATH))).text();
    expect(adminCsv).not.toContain(STAFF_NAME);
    expect(adminCsv).toContain('Fixture Payee');

    as('owner');
    const ownerCsv = await (await expensesExport.GET(get(PATH))).text();
    expect(ownerCsv).toContain(`2092-05-03,Salary,${STAFF_NAME},100.00`);
  });

  it('filters to one category, and ignores a category that is not a positive id', async () => {
    as('member');
    const filtered = await (await expensesExport.GET(get(`${PATH}&category=${rent}`))).text();
    expect(filtered).toContain(`# Category filter,${rent}`);
    expect(filtered).not.toMatch(/^2092-05-03,/m);
    expect(filtered).toMatch(/^2092-05-02,Premises,/m);

    const ignored = await (await expensesExport.GET(get(`${PATH}&category=-4`))).text();
    expect(ignored).toContain('# Category filter,all');
  });
});

describe('GET /api/reports/pdf', () => {
  const PATH = '/api/reports/pdf?from=2092-05-01&to=2092-05-31&group=week';

  it('sends nobody to sign in, with no file', async () => {
    const response = await reportPdf.GET(get(PATH));
    expect(response.status).toBe(303);
    // Opened as a link, so signed out it goes to sign in and comes back.
    expect(response.headers.get('location')).toMatch(/^\/login\?next=%2Fapi%2F/);
  });

  it('builds a PDF of the range with the shop and the figures, never cached', async () => {
    as('member');
    const response = await reportPdf.GET(get(PATH));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="statcat-.+-2092-05-01-to-2092-05-31\.pdf"$/,
    );

    const pdf = Buffer.from(await response.arrayBuffer());
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const text = pdfText(pdf).join(' ');
    expect(text).toContain(SHOP_NAME);
    expect(text).toContain('1,234.00');

    expect(caller.activity[0]![2]).toMatchObject({
      format: 'pdf',
      shopId,
      from: '2092-05-01',
      to: '2092-05-31',
      grouping: 'week',
      bytes: pdf.length,
    });
  });
});

describe('GET /api/profit/pdf', () => {
  const PATH = '/api/profit/pdf?from=2092-05-01&to=2092-05-31';

  it('is the owner’s alone, as every figure at cost is', async () => {
    expect((await profitPdf.GET(get(PATH))).status).toBe(303);
    as('member');
    expect((await profitPdf.GET(get(PATH))).status).toBe(403);
    as('admin');
    expect((await profitPdf.GET(get(PATH))).status).toBe(403);
  });

  it('builds the statement for the range, with the shop, never cached', async () => {
    as('owner');
    const response = await profitPdf.GET(get(PATH));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="statcat-.+-profit-2092-05-01-to-2092-05-31\.pdf"$/,
    );
    const text = pdfText(Buffer.from(await response.arrayBuffer())).join(' ');
    expect(text).toContain(SHOP_NAME);
    expect(text).toContain('Total revenue');
    expect(text).toContain('1,234.00');
    expect(text).toContain('Net profit');
    expect(caller.activity[0]![2]).toMatchObject({ format: 'pdf', report: 'profit', shopId });
  });
});

describe('GET /api/reports/export', () => {
  const PATH = '/api/reports/export?from=2092-05-01&to=2092-05-31&group=month';

  it('sends nobody to sign in', async () => {
    expect((await reportCsv.GET(get(PATH))).status).toBe(303);
  });

  it('exports the report as CSV with the range’s revenue, never cached', async () => {
    as('member');
    const response = await reportCsv.GET(get(PATH));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.csv"$/);
    const csv = await response.text();
    expect(csv).toContain(SHOP_NAME);
    expect(csv).toContain('1234.00');
    expect(caller.activity[0]![2]).toMatchObject({ shopId, grouping: 'month' });
  });

  it.each([
    ['v9.8.7', 'v9.8.7'],
    ['dev', 'development build'],
    [undefined, 'development build'],
  ])('names the release the app was built as (%s)', async (built, shown) => {
    vi.stubEnv('STATCAT_VERSION', built);
    try {
      as('member');
      const csv = await (await reportCsv.GET(get(PATH))).text();
      expect(csv).toContain(`# Application version,${shown}\r\n`);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('GET /api/pay/[id]/summary', () => {
  const RANGE = 'from=2092-05-01&to=2092-05-31';
  const summary = (id: number | string, query = RANGE) =>
    paySummary.GET(get(`/api/pay/${id}/summary?${query}`), {
      params: Promise.resolve({ id: String(id) }),
    });

  it('sends nobody to sign in and 403 to anyone but the owner, with no file', async () => {
    expect((await summary(staffId)).status).toBe(303);
    as('admin');
    const refused = await summary(staffId);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe(
      'Your role cannot download this. Ask an administrator or the owner for it.',
    );
    as('member');
    expect((await summary(staffId)).status).toBe(403);
    expect(caller.activity).toEqual([]);
  });

  it('builds the owner a PDF of the person’s pay in the period, never cached', async () => {
    as('owner');
    const response = await summary(staffId);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(
      new RegExp(`^attachment; filename="statcat-pay-${staffId}-2092-05-31\\.pdf"$`),
    );
    const pdf = Buffer.from(await response.arrayBuffer());
    // A name too long for its column wraps onto a second line, so the runs are
    // joined with their spacing collapsed.
    const text = pdfText(pdf).join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('PAY SUMMARY');
    expect(text).toContain(STAFF_NAME);
    expect(text).toContain(SHOP_NAME);
    expect(text).toContain('100.00');
    expect(caller.activity[0]![1]).toBe('pay_summary_exported');
    expect(caller.activity[0]![2]).toMatchObject({
      staffId,
      from: '2092-05-01',
      bytes: pdf.length,
    });
  });

  it('answers 404 for nobody on the list and 400 for a period that is not one', async () => {
    as('owner');
    expect((await summary(999_999_999)).status).toBe(404);
    expect((await summary(staffId, 'from=2092-05-31&to=2092-05-01')).status).toBe(400);
    expect((await summary(staffId, 'from=soon&to=2092-05-01')).status).toBe(400);
    expect((await summary('abc')).status).toBe(400);
  });
});
