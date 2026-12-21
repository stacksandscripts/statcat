import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { bridgeAddress, createBridge } from '@/bridge/bridge';
import { DELETE, GET, POST } from '@/app/mcp/route';
import type { Principal } from '@/lib/auth/authorize';
import { listClaudeCalls, summariseClaudeCalls } from '@/lib/claude/calls';
import {
  closeDraft,
  confirmExpenseDraft,
  DraftError,
  getDraft,
  getDraftFor,
  makeDraft,
  openDraftFor,
} from '@/lib/claude/drafts';
import { makeClaudeKey, revokeClaudeKey } from '@/lib/claude/keys';
import { addExpense, recordCounterRevenue } from '@/lib/revenue/mutations';
import { tillCheckInput } from '@/lib/revenue/schemas';
import { recordTillCheck } from '@/lib/revenue/till-check';
import { setLineHeld } from '@/lib/shops/manage';
import { SERVICE_INSTRUCTIONS } from '@/lib/claude/guide';
import { CLAUDE_TOOLS } from '@/lib/claude/tools';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { deleteOrphanTestAudit, deleteUnreferencedLookups } from './cleanup';
import { testPayee } from './payees';

/**
 * Claude's MCP service, driven by the official MCP client against the route
 * itself: a key reads only its shops and scopes, every call is recorded
 * without a figure, nothing writes, and the dashboard does not answer here.
 * Every shop, amount and key is invented for this run.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const RUN = randomUUID().slice(0, 8);
const URL_MCP = 'https://statcat.example.ts.net:8443/mcp';

let owner: Pool;
let boss: Principal;
const shopIds: number[] = [];
let harbour: number;
let mill: number;
let quay: number;
let previousSurface: string | undefined;

/** Hands the client's requests straight to the route, as Tailscale Serve would. */
const routeFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(url, init);
  if (request.method === 'POST') return POST(request);
  if (request.method === 'GET') return GET();
  return DELETE();
};

async function connect(token: string | null): Promise<Client> {
  const client = new Client({ name: 'statcat-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP), {
    fetch: routeFetch,
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });
  await client.connect(transport);
  return client;
}

async function key(shops: 'all' | number[], scopes: string[] = ['books', 'stock', 'owed']) {
  return withActor(boss, (client) =>
    makeClaudeKey(client, { madeBy: boss.id, label: `Service ${RUN}`, scopes, shops }),
  );
}

function text(result: { content: unknown }): string {
  return (result.content as { type: string; text: string }[])[0]!.text;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  return {
    error: result.isError === true,
    text: text(result),
    json: () => JSON.parse(text(result)),
  };
}

/**
 * Runs with an open bank connection holding three invented accounts: one in
 * each shop and one every shop shares. Nothing here reaches a bank; the
 * figures are written as a check would have stored them.
 */
async function withBank(work: () => Promise<void>): Promise<void> {
  await sweepBank();
  const link = await owner.query<{ id: number }>(
    `INSERT INTO bank_links (access_sealed, checked_at) VALUES ($1, now() - interval '2 hours')
     RETURNING id::int`,
    [`v1.${randomBytes(48).toString('base64url')}`],
  );
  for (const [remote, name, shop, cents] of [
    ['SVC-H', 'Harbour till account', harbour, 150_075],
    ['SVC-M', 'Mill till account', mill, 880_000],
    ['SVC-S', 'Shared reserve', null, 1_000_000],
  ] as const) {
    await owner.query(
      `INSERT INTO bank_accounts (link_id, remote_id, institution, name, currency, balance_cents,
                                  balance_at, shop_id)
       VALUES ($1, $2, 'Example Community Bank', $3, 'USD', $4, now() - interval '3 hours', $5)`,
      [link.rows[0]!.id, remote, name, cents, shop],
    );
  }
  try {
    await work();
  } finally {
    await sweepBank();
  }
}

async function sweepBank() {
  for (const table of ['bank_balances', 'bank_accounts', 'bank_links']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table}`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
}

async function sweepKeys() {
  await owner.query('ALTER TABLE activity_log DISABLE TRIGGER activity_log_immutable');
  await owner.query(`DELETE FROM activity_log WHERE action = 'claude_call' AND actor_id = $1`, [
    boss.id,
  ]);
  await owner.query('ALTER TABLE activity_log ENABLE TRIGGER activity_log_immutable');
  for (const table of ['claude_drafts', 'claude_key_shops', 'claude_keys']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table}`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
}

beforeAll(async () => {
  previousSurface = process.env.STATCAT_SURFACE;
  process.env.STATCAT_SURFACE = 'claude';
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  for (const name of [`Service Harbour ${RUN}`, `Service Mill ${RUN}`, `Service Quay ${RUN}`]) {
    const { rows } = await owner.query<{ id: number }>(
      `INSERT INTO shops (name) VALUES ($1) RETURNING id::int`,
      [name],
    );
    shopIds.push(rows[0]!.id);
  }
  [harbour, mill, quay] = shopIds as [number, number, number];
  const email = `claude-service-${randomUUID()}@authtest.local`;
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO app_users (email, role, status) VALUES ($1, 'owner', 'active') RETURNING id`,
    [email],
  );
  boss = {
    id: rows[0]!.id,
    email,
    displayName: null,
    role: 'owner',
    status: 'active',
    mustChangePassword: false,
  };

  const rent = await owner.query<{ id: number }>(
    `SELECT id::int FROM expense_categories WHERE normalized_key = 'premises'`,
  );
  const payee = await testPayee(owner, rent.rows[0]!.id);
  for (const [shop, cents] of [
    [harbour, 41_250],
    [mill, 99_900],
  ] as const) {
    await owner.query(
      `INSERT INTO daily_revenue (shop_id, business_date, amount_cents, notes) VALUES ($1, '2031-03-02', $2, 'Busy market day')`,
      [shop, cents],
    );
    await owner.query(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, payee_id)
       VALUES ($1, '2031-03-02', 12_000, $2, $3)`,
      [shop, rent.rows[0]!.id, payee],
    );
  }

  // Pay in both shops, so a key for one reads only that one's.
  const salary = await owner.query<{ id: number }>(
    `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
  );
  const staff = await owner.query<{ id: number }>(
    `INSERT INTO staff (name, normalized_key, all_shops) VALUES ($1, lower($1), true) RETURNING id::int`,
    [`Service Cook ${RUN}`],
  );
  for (const [shop, cents, kind] of [
    [harbour, 25_000, 'regular'],
    [harbour, 3_000, 'bonus'],
    [mill, 77_700, 'regular'],
  ] as const) {
    await owner.query(
      `INSERT INTO expenses (shop_id, business_date, amount_cents, category_id, staff_id, pay_kind)
       VALUES ($1, '2031-05-05', $2, $3, $4, $5)`,
      [shop, cents, salary.rows[0]!.id, staff.rows[0]!.id, kind],
    );
  }
});

beforeEach(sweepKeys);

afterAll(async () => {
  await sweepKeys();
  for (const table of ['counter_revenue_lines', 'daily_revenue', 'expenses', 'till_checks']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table} WHERE shop_id = ANY($1::bigint[])`, [shopIds]);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit
      WHERE table_name IN ('claude_keys', 'claude_key_shops', 'claude_drafts')
         OR coalesce(row_after ->> 'shop_id', row_before ->> 'shop_id') = ANY($1::text[])`,
    [shopIds.map(String)],
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = $1', [boss.id]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await owner.query('DELETE FROM revenue_lines WHERE shop_id = ANY($1::bigint[])', [shopIds]);
  await deleteUnreferencedLookups(owner);
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [shopIds]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await closeDatabase();
  if (previousSurface === undefined) delete process.env.STATCAT_SURFACE;
  else process.env.STATCAT_SURFACE = previousSurface;
});

describe('who may call', () => {
  const ask = (headers: Record<string, string>) =>
    POST(
      new Request(URL_MCP, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
    );

  it('refuses a call with no key, a malformed key or an unknown one, all alike', async () => {
    for (const headers of [
      {},
      { authorization: 'Bearer not-a-key' },
      { authorization: `Bearer statcat_ck_${'q'.repeat(43)}` },
    ]) {
      const response = await ask(headers);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer realm="statcat"');
    }
  });

  it('refuses a revoked key at its next call', async () => {
    const made = await key([harbour]);
    expect((await ask({ authorization: `Bearer ${made.token}` })).status).toBe(200);
    await withActor(boss, (client) =>
      revokeClaudeKey(client, { id: made.id, revokedBy: boss.id, reason: 'Computer sold' }),
    );
    expect((await ask({ authorization: `Bearer ${made.token}` })).status).toBe(401);
  });

  it('is not answered by the dashboard', async () => {
    const made = await key([harbour]);
    process.env.STATCAT_SURFACE = 'app';
    try {
      expect((await ask({ authorization: `Bearer ${made.token}` })).status).toBe(404);
      expect((await GET()).status).toBe(404);
    } finally {
      process.env.STATCAT_SURFACE = 'claude';
    }
  });

  it('keeps no sessions or streams', async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
  });
});

describe('the rules the service sends', () => {
  it('reach every assistant that connects, whatever app it runs in', async () => {
    const client = await connect((await key([harbour])).token);
    expect(client.getInstructions()).toBe(SERVICE_INSTRUCTIONS);
  });
});

describe('the tools', () => {
  it('are the read-only ones, and say so, but for the drafts that change nothing', async () => {
    const client = await connect((await key([harbour])).token);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...CLAUDE_TOOLS].sort());
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: !tool.name.startsWith('draft_'),
        destructiveHint: false,
      });
    }
  });

  it('show only the key’s shops', async () => {
    const client = await connect((await key([harbour])).token);
    const overview = (await call(client, 'overview')).json();
    expect(overview.shops).toEqual([
      { id: harbour, name: `Service Harbour ${RUN}`, retired: false },
    ]);
    expect(overview.keyReads).toEqual(['books', 'stock', 'owed']);
  });

  it('report a shop’s figures in integer cents', async () => {
    const client = await connect((await key([harbour])).token);
    const report = (
      await call(client, 'report_summary', { from: '2031-03-01', to: '2031-03-07' })
    ).json();
    expect(report.shopId).toBe(harbour);
    expect(report.grouping).toBe('day');
    expect(report.totals).toMatchObject({
      counterRevenueCents: 41_250,
      expensesCents: 12_000,
      netCents: 29_250,
    });

    const day = (await call(client, 'day_detail', { date: '2031-03-02' })).json();
    expect(day.counterRevenue).toEqual({
      entry: expect.stringMatching(/^counter\/\d+$/),
      amountCents: 41_250,
      notes: 'Busy market day',
      lines: [],
    });
    expect(day.tillCheck).toBeNull();
    expect(day.expenses).toEqual([
      expect.objectContaining({ amountCents: 12_000, paidTo: 'Fixture Payee', salary: false }),
    ]);
    expect(JSON.stringify(day)).not.toMatch(/createdBy|recordedBy/);
  });

  it('refuse a shop the key does not read', async () => {
    const client = await connect((await key([harbour])).token);
    const refused = await call(client, 'report_summary', {
      shop: `Service Mill ${RUN}`,
      from: '2031-03-01',
      to: '2031-03-07',
    });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/does not read a shop called/);
    const byId = await call(client, 'day_detail', { shop: String(mill), date: '2031-03-02' });
    expect(byId.error).toBe(true);
    // The whole refusal, which names the key's own shop and nothing of the
    // other's. (It once only looked for the mill's "99", which the run's own
    // random id sometimes contains.)
    expect(byId.text).toBe(
      `This key does not read a shop called ${mill}. It reads Service Harbour ${RUN}.`,
    );
  });

  it('ask which shop when the key reads more than one', async () => {
    const client = await connect((await key([harbour, mill])).token);
    const refused = await call(client, 'day_detail', { date: '2031-03-02' });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/Say which shop/);
    const mills = (
      await call(client, 'day_detail', { shop: `service mill ${RUN}`, date: '2031-03-02' })
    ).json();
    expect(mills.counterRevenue.amountCents).toBe(99_900);
  });

  it('refuse what the key’s scopes leave out', async () => {
    const client = await connect((await key([harbour], ['books'])).token);
    const refused = await call(client, 'money_owed');
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/cannot read owed/);
    expect((await call(client, 'stock_levels')).text).toMatch(/cannot read stock/);
  });

  it('refuse a range that is too long or backwards', async () => {
    const client = await connect((await key([harbour])).token);
    expect((await call(client, 'expenses', { from: '2028-01-01', to: '2031-03-07' })).text).toMatch(
      /at most 1096 days/,
    );
    expect((await call(client, 'expenses', { from: '2031-03-07', to: '2031-03-01' })).text).toMatch(
      /starts after it ends/,
    );
  });
});

describe('the till and money held for others', () => {
  /**
   * A day at the quay: food and card tips on two lines, the tips held for
   * staff, and the till counted 2.50 short. An assistant reading the day once
   * saw only the till's whole takings beside a revenue figure 30.00 lower,
   * with nothing to say why, and never saw the count.
   */
  beforeAll(async () => {
    const lines: number[] = [];
    for (const [name, order] of [
      ['Food', 10],
      ['Card tips', 20],
    ] as const) {
      const { rows } = await owner.query<{ id: number }>(
        `INSERT INTO revenue_lines (shop_id, name, normalized_key, sort_order)
         VALUES ($1, $2, lower($2), $3) RETURNING id::int`,
        [quay, name, order],
      );
      lines.push(rows[0]!.id);
    }
    const [food, tips] = lines as [number, number];
    const { rows } = await owner.query<{ version: number }>(
      'SELECT version FROM revenue_lines WHERE id = $1',
      [tips],
    );
    await setLineHeld(boss, tips, rows[0]!.version);
    await recordCounterRevenue(
      boss,
      quay,
      {
        businessDate: '2031-03-09',
        amountCents: 230_00,
        notes: null,
        idempotencyKey: randomUUID(),
      },
      [
        { lineId: food, amountCents: 200_00 },
        { lineId: tips, amountCents: 30_00 },
      ],
    );
    await recordTillCheck(
      boss,
      quay,
      tillCheckInput.parse({
        businessDate: '2031-03-09',
        floatCents: '100.00',
        cashInCents: '230.00',
        cashOutCents: '20.00',
        countedCents: '307.50',
        notes: 'Two coins short',
        idempotencyKey: randomUUID(),
      }),
    );
  });

  it('shows a day’s held takings and its till check', async () => {
    const client = await connect((await key([quay])).token);
    const day = (await call(client, 'day_detail', { date: '2031-03-09' })).json();
    expect(day.counterRevenue).toMatchObject({
      amountCents: 230_00,
      lines: [
        { line: 'Food', takingsCents: 200_00, taxCents: 0, heldForOthers: false, heldCents: 0 },
        {
          line: 'Card tips',
          takingsCents: 30_00,
          taxCents: 0,
          heldForOthers: true,
          heldCents: 30_00,
        },
      ],
    });
    expect(day.totals).toMatchObject({
      counterRevenueCents: 200_00,
      heldForOthersCents: 30_00,
      revenueCents: 200_00,
    });
    expect(day.tillCheck).toEqual({
      startCents: 100_00,
      cashTakenCents: 230_00,
      paidOutCents: 20_00,
      expectedCents: 310_00,
      countedCents: 307_50,
      differenceCents: -2_50,
      result: 'short',
      notes: 'Two coins short',
    });
  });

  it('says when a day’s till was not counted', async () => {
    const client = await connect((await key([quay])).token);
    const day = (await call(client, 'day_detail', { date: '2031-03-10' })).json();
    expect(day.tillCheck).toBeNull();
    expect(day.totals.heldForOthersCents).toBe(0);
  });

  it('sums a range’s held takings and till checks', async () => {
    const client = await connect((await key([quay])).token);
    const report = (
      await call(client, 'report_summary', { from: '2031-03-08', to: '2031-03-14' })
    ).json();
    expect(report.held).toEqual([expect.objectContaining({ name: 'Card tips', cents: 30_00 })]);
    expect(report.tillChecks).toEqual({
      daysChecked: 1,
      daysOverOrShort: 1,
      expectedCents: 310_00,
      countedCents: 307_50,
      netDifferenceCents: -2_50,
      result: 'short',
    });
  });
});

describe('every tool', () => {
  it('answers a well-formed question without an error', async () => {
    const client = await connect(
      (await key([harbour], ['books', 'stock', 'owed', 'pay', 'bank', 'drafts'])).token,
    );
    const entry = `expense/${await harbourRentId()}`;
    const asks: Record<string, Record<string, unknown>> = {
      overview: {},
      report_summary: { from: '2031-01-01', to: '2031-12-31' },
      day_detail: { date: '2031-03-02' },
      expenses: { from: '2031-03-01', to: '2031-03-31', category: 'premises' },
      profit_and_loss: { from: '2031-03-01', to: '2031-03-31' },
      search: { query: 'market', from: '2031-01-01', to: '2031-12-31' },
      corrections_log: {},
      stock_levels: { inStockOnly: true },
      stock_movements: { limit: 5 },
      money_owed: {},
      pay_summary: { from: '2031-05-01', to: '2031-05-31' },
      bank_balances: {},
      expense_choices: {},
      draft_expense: {
        date: '2031-03-03',
        amountCents: 4_500,
        category: 'premises',
        payee: 'Fixture Payee',
      },
      draft_correction: {
        entry,
        changes: { notes: 'Rent for March' },
        reason: 'Notes were missing',
      },
      draft_void: { entry, reason: 'Entered twice' },
      drafts: {},
    };
    expect(Object.keys(asks).sort()).toEqual([...CLAUDE_TOOLS].sort());
    await withBank(async () => {
      for (const [name, args] of Object.entries(asks)) {
        const answer = await call(client, name, args);
        expect(answer.error, `${name}: ${answer.text}`).toBe(false);
        expect(() => answer.json()).not.toThrow();
      }
    });
    const report = (
      await call(client, 'report_summary', { from: '2031-01-01', to: '2031-12-31' })
    ).json();
    expect(report.grouping).toBe('month');
    const found = (
      await call(client, 'search', { query: 'market', from: '2031-01-01', to: '2031-12-31' })
    ).json();
    expect(found.hits).toEqual([
      expect.objectContaining({ date: '2031-03-02', amountCents: 41_250 }),
    ]);
  });
});

describe('pay and bank', () => {
  it('are refused to a key that does not read them', async () => {
    const client = await connect((await key([harbour])).token);
    const pay = await call(client, 'pay_summary', { from: '2031-05-01', to: '2031-05-31' });
    expect(pay.error).toBe(true);
    expect(pay.text).toContain('cannot read pay');
    const bank = await call(client, 'bank_balances');
    expect(bank.error).toBe(true);
    expect(bank.text).toContain('cannot read bank');
  });

  it('give one shop’s pay, by person and kind', async () => {
    const client = await connect((await key([harbour], ['books', 'pay'])).token);
    const pay = (
      await call(client, 'pay_summary', { from: '2031-05-01', to: '2031-05-31' })
    ).json();
    expect(pay.totalCents).toBe(28_000);
    expect(pay.people).toEqual([
      expect.objectContaining({
        name: `Service Cook ${RUN}`,
        payments: 2,
        paidCents: 28_000,
        regularCents: 25_000,
        bonusCents: 3_000,
        advanceCents: 0,
        lastPaidOn: '2031-05-05',
      }),
    ]);
    const other = await call(client, 'pay_summary', {
      shop: String(mill),
      from: '2031-05-01',
      to: '2031-05-31',
    });
    expect(other.error).toBe(true);
  });

  it('give the stored balances of the key’s shops, and shared ones only to every shop', async () => {
    await withBank(async () => {
      const one = await connect((await key([harbour], ['bank'])).token);
      const mine = (await call(one, 'bank_balances')).json();
      expect(mine.accounts.map((each: { name: string }) => each.name)).toEqual([
        'Harbour till account',
      ]);
      expect(mine.totalsByCurrency).toEqual([{ currency: 'USD', cents: 150_075 }]);
      expect(mine.sharedAccountsLeftOut).toBe(1);
      expect(mine.checkedAt).toEqual(expect.any(String));

      const every = await connect((await key('all', ['bank'])).token);
      const all = (await call(every, 'bank_balances')).json();
      expect(all.accounts).toHaveLength(3);
      expect(all.accounts).toContainEqual(
        expect.objectContaining({ name: 'Shared reserve', shop: 'Every shop' }),
      );
      expect(all.sharedAccountsLeftOut).toBe(0);
    });
  });

  it('says so when no bank is connected', async () => {
    await sweepBank();
    const client = await connect((await key([harbour], ['bank'])).token);
    const answer = await call(client, 'bank_balances');
    expect(answer.error).toBe(true);
    expect(answer.text).toBe('No bank is connected to Statcat.');
  });
});

describe('the bridge', () => {
  /** An app on the owner's computer, talking to the bridge as it would over stdio. */
  async function throughBridge(token: string): Promise<Client> {
    const { server } = await createBridge({
      url: bridgeAddress(URL_MCP),
      key: token,
      fetch: routeFetch,
    });
    const [appSide, bridgeSide] = InMemoryTransport.createLinkedPair();
    await server.connect(bridgeSide);
    const app = new Client({ name: 'statcat-test-app', version: '0.0.0' });
    await app.connect(appSide);
    return app;
  }

  it('passes on the rules the service sends', async () => {
    const app = await throughBridge((await key([harbour])).token);
    expect(app.getInstructions()).toBe(SERVICE_INSTRUCTIONS);
  });

  it('offers the service’s tools as the service describes them', async () => {
    const token = (await key([harbour])).token;
    const direct = (await (await connect(token)).listTools()).tools;
    const { tools } = await (await throughBridge(token)).listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...CLAUDE_TOOLS].sort());
    for (const tool of tools) {
      const original = direct.find((each) => each.name === tool.name)!;
      expect(tool.description).toBe(original.description);
      expect(tool.annotations).toMatchObject({
        readOnlyHint: !tool.name.startsWith('draft_'),
        destructiveHint: false,
      });
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(
        Object.keys(original.inputSchema.properties ?? {}).sort(),
      );
    }
  });

  it('passes each call on with the key, so the key’s shops and scopes still hold', async () => {
    const made = await key([harbour]);
    const app = await throughBridge(made.token);
    const report = await call(app, 'report_summary', { from: '2031-03-01', to: '2031-03-07' });
    expect(report.error).toBe(false);
    expect(report.json()).toMatchObject({ shopId: harbour });
    expect(report.json().totals.counterRevenueCents).toBe(41_250);
    const refused = await call(app, 'report_summary', {
      shop: String(mill),
      from: '2031-03-01',
      to: '2031-03-07',
    });
    expect(refused.error).toBe(true);
    expect((await call(app, 'pay_summary', { from: '2031-05-01', to: '2031-05-31' })).error).toBe(
      true,
    );
    const { rows } = await owner.query<{ detail: { key_id: number; tool: string } }>(
      `SELECT detail FROM activity_log WHERE action = 'claude_call' AND (detail->>'key_id')::bigint = $1 ORDER BY id`,
      [made.id],
    );
    expect(rows.map((row) => row.detail.tool)).toEqual([
      'report_summary',
      'report_summary',
      'pay_summary',
    ]);
  });

  it('will not start with a key the service refuses', async () => {
    const made = await key([harbour]);
    await withActor(boss, (client) =>
      revokeClaudeKey(client, { id: made.id, revokedBy: boss.id, reason: 'Computer sold' }),
    );
    await expect(throughBridge(made.token)).rejects.toThrow(/Statcat refused the key/);
    await expect(throughBridge(`statcat_ck_${'q'.repeat(43)}`)).rejects.toThrow(
      /Statcat refused the key/,
    );
  });
});

/** Harbour's rent on 2031-03-02, seeded above. */
async function harbourRentId(): Promise<number> {
  const { rows } = await owner.query<{ id: number }>(
    `SELECT id::int FROM expenses WHERE shop_id = $1 AND business_date = '2031-03-02' AND payee_id IS NOT NULL`,
    [harbour],
  );
  return rows[0]!.id;
}

async function expenseCount(): Promise<number> {
  const { rows } = await owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM expenses WHERE shop_id = ANY($1::bigint[])`,
    [shopIds],
  );
  return rows[0]!.n;
}

describe('drafts', () => {
  const DRAFTS = ['books', 'drafts'];
  const rent = {
    date: '2031-03-03',
    amountCents: 4_500,
    category: 'premises',
    payee: 'Fixture Payee',
  };

  it('are refused to a key that cannot draft, and nothing is kept', async () => {
    const client = await connect((await key([harbour])).token);
    const answer = await call(client, 'draft_expense', rent);
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/cannot draft/);
    const { rows } = await owner.query(`SELECT 1 FROM claude_drafts`);
    expect(rows).toHaveLength(0);
  });

  it('keep a drafted expense for a person to confirm, and write nothing to the books', async () => {
    const before = await expenseCount();
    const client = await connect((await key([harbour], DRAFTS)).token);
    const answer = await call(client, 'draft_expense', { ...rent, notes: 'Storage unit' });
    expect(answer.error, answer.text).toBe(false);
    const body = answer.json();
    expect(body).toMatchObject({ saved: false, link: expect.stringMatching(/\/drafts\/\d+$/) });
    expect(await expenseCount()).toBe(before);
    const draft = (await getDraft(body.draft))!;
    expect(draft).toMatchObject({ kind: 'expense', shopId: harbour, state: 'open' });
    expect(draft.proposal).toMatchObject({
      businessDate: '2031-03-03',
      amountCents: 4_500,
      notes: 'Storage unit',
    });
    const hours = (draft.expiresAt.getTime() - draft.createdAt.getTime()) / 3_600_000;
    expect(hours).toBe(48);
  });

  it('never draft pay, and name only payees that exist', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    const salary = await call(client, 'draft_expense', { ...rent, category: 'salary' });
    expect(salary.error).toBe(true);
    expect(salary.text).toMatch(/Pay is never drafted/);
    const nobody = await call(client, 'draft_expense', { ...rent, payee: 'Nobody At All' });
    expect(nobody.error).toBe(true);
    expect(nobody.text).toMatch(/no payee called Nobody At All/);
    const choices = (await call(client, 'expense_choices')).json();
    expect(choices.categories.map((each: { name: string }) => each.name)).not.toContain('Salary');
  });

  it('draft a correction against the entry as it stands, with every value filled in', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    const entry = `expense/${await harbourRentId()}`;
    const wrong = await call(client, 'draft_correction', {
      entry,
      changes: { colour: 'red' },
      reason: 'Testing a field',
    });
    expect(wrong.error).toBe(true);
    expect(wrong.text).toMatch(/has no field colour\. Its fields: amount/);
    const same = await call(client, 'draft_correction', {
      entry,
      changes: { amount: '120.00' },
      reason: 'Same figure',
    });
    expect(same.text).toMatch(/changes nothing/);

    const made = await call(client, 'draft_correction', {
      entry,
      changes: { amount: '125.50' },
      reason: 'The receipt says 125.50',
    });
    expect(made.error, made.text).toBe(false);
    expect(made.json().changes).toEqual([
      expect.objectContaining({ label: 'Amount', after: expect.stringContaining('125.50') }),
    ]);
    const draft = (await getDraft(made.json().draft))!;
    expect(draft).toMatchObject({ kind: 'correct', entryKind: 'expense', entryVersion: 1 });
    expect(draft.proposal).toMatchObject({ amount: '125.50', categoryId: expect.any(String) });
    // Nothing changed: the expense is as it was.
    const { rows } = await owner.query(`SELECT amount_cents, version FROM expenses WHERE id = $1`, [
      await harbourRentId(),
    ]);
    expect(rows[0]).toEqual({ amount_cents: 12_000, version: 1 });
  });

  it('cannot reach another shop’s entry', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    const { rows } = await owner.query<{ id: number }>(
      `SELECT id::int FROM expenses WHERE shop_id = $1 AND payee_id IS NOT NULL`,
      [mill],
    );
    const answer = await call(client, 'draft_void', {
      entry: `expense/${rows[0]!.id}`,
      reason: 'Not ours',
    });
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/There is no expense/);
  });

  it('list this key’s drafts with their state and link', async () => {
    const made = await key([harbour], DRAFTS);
    const client = await connect(made.token);
    await call(client, 'draft_void', {
      entry: `expense/${await harbourRentId()}`,
      reason: 'Entered twice',
    });
    const other = await connect((await key([harbour], DRAFTS)).token);
    await call(other, 'draft_expense', rent);
    const listed = (await call(client, 'drafts')).json().drafts;
    expect(listed).toEqual([
      expect.objectContaining({ kind: 'void', state: 'open', shop: `Service Harbour ${RUN}` }),
    ]);
  });
});

describe('the drafts table', () => {
  async function draftKey(scopes = ['books', 'drafts'], shops: number[] = [harbour]) {
    return key(shops, scopes);
  }
  const proposal = async () => ({
    businessDate: '2031-03-04',
    amountCents: 2_000,
    categoryId: (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM expense_categories WHERE normalized_key = 'premises'`,
      )
    ).rows[0]!.id,
    payeeId: (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM payees WHERE normalized_key = 'fixture payee'`,
      )
    ).rows[0]!.id,
    notes: null,
  });

  it('refuses a draft from a key that cannot draft, or outside its shops (SC079)', async () => {
    const plain = await key([harbour]);
    await expect(
      makeDraft(boss, {
        keyId: plain.id,
        shopId: harbour,
        kind: 'expense',
        proposal: await proposal(),
      }),
    ).rejects.toThrow(/cannot draft/);
    const drafter = await draftKey();
    await expect(
      makeDraft(boss, {
        keyId: drafter.id,
        shopId: mill,
        kind: 'expense',
        proposal: await proposal(),
      }),
    ).rejects.toThrow(/does not read shop/);
    const salary = await owner.query<{ id: number }>(
      `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
    );
    await expect(
      makeDraft(boss, {
        keyId: drafter.id,
        shopId: harbour,
        kind: 'expense',
        proposal: { ...(await proposal()), categoryId: salary.rows[0]!.id },
      }),
    ).rejects.toThrow(/Pay is never drafted/);
  });

  it('keeps at most 50 waiting per key (SC079)', async () => {
    const drafter = await draftKey();
    const body = await proposal();
    for (let n = 0; n < 50; n += 1) {
      await makeDraft(boss, {
        keyId: drafter.id,
        shopId: harbour,
        kind: 'expense',
        proposal: body,
      });
    }
    await expect(
      makeDraft(boss, { keyId: drafter.id, shopId: harbour, kind: 'expense', proposal: body }),
    ).rejects.toThrow(/already has 50 drafts waiting/);
  });

  it('fixes what a draft proposes, closes it once, and never confirms an expired one (SC078)', async () => {
    const drafter = await draftKey();
    const made = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: harbour,
      kind: 'expense',
      proposal: await proposal(),
    });
    await expect(
      withActor(boss, (client) =>
        client.query(`UPDATE claude_drafts SET proposal = '{"amountCents": 1}' WHERE id = $1`, [
          made.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: 'SC078' });
    await expect(
      owner.query(`DELETE FROM claude_drafts WHERE id = $1`, [made.id]),
    ).rejects.toThrow();

    await closeDraft(boss, made.id, 'discarded', 'Wrong shop');
    expect(await getDraft(made.id)).toMatchObject({ state: 'discarded', closeNote: 'Wrong shop' });
    await expect(closeDraft(boss, made.id, 'confirmed')).rejects.toThrow(DraftError);

    const late = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: harbour,
      kind: 'expense',
      proposal: await proposal(),
    });
    await owner.query('ALTER TABLE claude_drafts DISABLE TRIGGER claude_drafts_rules');
    await owner.query(
      `UPDATE claude_drafts SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [late.id],
    );
    await owner.query('ALTER TABLE claude_drafts ENABLE TRIGGER claude_drafts_rules');
    expect(await getDraft(late.id)).toMatchObject({ state: 'expired' });
    expect(await openDraftFor(String(late.id), { shopId: harbour, kind: 'expense' })).toBeNull();
    await expect(closeDraft(boss, late.id, 'confirmed')).rejects.toThrow(/has expired/);
  });

  it('is closed only by the person signed in', async () => {
    const drafter = await draftKey();
    const made = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: harbour,
      kind: 'expense',
      proposal: await proposal(),
    });
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO app_users (email, role, status) VALUES ($1, 'admin', 'active') RETURNING id`,
      [`claude-draft-${randomUUID()}@authtest.local`],
    );
    await expect(
      withActor(boss, (client) =>
        client.query(
          `UPDATE claude_drafts SET closed_at = now(), closed_by = $2, outcome = 'confirmed' WHERE id = $1`,
          [made.id, rows[0]!.id],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SC078' });
    await owner
      .query(`UPDATE app_users SET status = 'disabled' WHERE id = $1`, [rows[0]!.id])
      .catch(() => undefined);
  });

  it('saves a drafted expense once, however often it is confirmed', async () => {
    const drafter = await draftKey();
    const made = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: harbour,
      kind: 'expense',
      proposal: await proposal(),
    });
    const draft = (await getDraft(made.id))!;
    const before = await expenseCount();
    const input = {
      businessDate: '2031-03-04',
      amountCents: 2_000,
      categoryId: (await proposal()).categoryId,
      payeeId: (await proposal()).payeeId,
      notes: null,
      idempotencyKey: draft.idempotencyKey,
    };
    const first = await addExpense(boss, harbour, input);
    const second = await addExpense(boss, harbour, input);
    expect(second).toBe(first);
    expect(await expenseCount()).toBe(before + 1);
    await closeDraft(boss, made.id, 'confirmed');
    expect(await getDraft(made.id)).toMatchObject({ state: 'confirmed' });
    await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
    await owner.query('DELETE FROM expenses WHERE id = $1', [first]);
    await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  });
});

describe('a draft that could never be confirmed', () => {
  const DRAFTS = ['books', 'drafts'];
  const rent = {
    date: '2031-03-03',
    amountCents: 4_500,
    category: 'premises',
    payee: 'Fixture Payee',
  };
  const salaryId = async () =>
    (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM expense_categories WHERE normalized_key = 'salary'`,
      )
    ).rows[0]!.id;
  const drafts = async () => (await owner.query(`SELECT 1 FROM claude_drafts`)).rows.length;

  it('is refused when proposed: an expense dated past the latest day an entry may take', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    // The suites raise the limit to 99,999 days; this is beyond even that.
    const answer = await call(client, 'draft_expense', { ...rent, date: '2400-01-01' });
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/can be dated \d{4}-\d{2}-\d{2} at the latest/);
    expect(await drafts()).toBe(0);
  });

  it('is refused when proposed: a payee who is not listed for the category', async () => {
    const other = await owner.query<{ id: number; name: string }>(
      `SELECT id::int, name FROM expense_categories
        WHERE is_active AND NOT pays_staff AND normalized_key <> 'premises' ORDER BY id LIMIT 1`,
    );
    const client = await connect((await key([harbour], DRAFTS)).token);
    const answer = await call(client, 'draft_expense', { ...rent, category: other.rows[0]!.name });
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/Fixture Payee is not listed for/);
    expect(await drafts()).toBe(0);
  });

  it('is refused when proposed: a correction the form would refuse', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    const answer = await call(client, 'draft_correction', {
      entry: `expense/${await harbourRentId()}`,
      changes: { amount: 'abc' },
      reason: 'Not a figure at all',
    });
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/^Amount: Enter a valid amount/);
    expect(await drafts()).toBe(0);
  });

  it('is refused when proposed: a correction that moves an expense into pay', async () => {
    const client = await connect((await key([harbour], DRAFTS)).token);
    const answer = await call(client, 'draft_correction', {
      entry: `expense/${await harbourRentId()}`,
      changes: { categoryId: String(await salaryId()) },
      reason: 'It was really wages',
    });
    expect(answer.error).toBe(true);
    expect(answer.text).toMatch(/cannot move an expense into a pay category/);
    expect(await drafts()).toBe(0);
  });

  it('is refused by the database too, whatever proposes it (SC079)', async () => {
    const drafter = await key([harbour], DRAFTS);
    const rentId = await harbourRentId();
    const toPay = JSON.stringify({ categoryId: String(await salaryId()) });
    await expect(
      withActor(boss, (client) =>
        client.query(
          `INSERT INTO claude_drafts
             (key_id, made_by, shop_id, kind, entry_kind, entry_id, entry_version, proposal, reason,
              expires_at)
           VALUES ($1, $2, $3, 'correct', 'expense', $4, 1, $5, 'It was really wages', now())`,
          [drafter.id, boss.id, harbour, rentId, toPay],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SC079' });
    await expect(
      makeDraft(boss, {
        keyId: drafter.id,
        shopId: harbour,
        kind: 'expense',
        proposal: {
          businessDate: '2400-01-01',
          amountCents: 2_000,
          categoryId: (
            await owner.query<{ id: number }>(
              `SELECT id::int FROM expense_categories WHERE normalized_key = 'premises'`,
            )
          ).rows[0]!.id,
          payeeId: null,
          notes: null,
        },
      }),
    ).rejects.toThrow(DraftError);
  });
});

describe('what a void would do', () => {
  it('names the day as every page does, not as the database stores it', async () => {
    const client = await connect((await key([harbour], ['books', 'drafts'])).token);
    const answer = await call(client, 'draft_void', {
      entry: `expense/${await harbourRentId()}`,
      reason: 'Entered twice',
    });
    expect(answer.error, answer.text).toBe(false);
    expect(answer.json().effect).toMatch(/expense from Sun 2 Mar 2031\.$/);
    expect(answer.json().effect).not.toContain('2031-03-02');
  });
});

describe('confirming a drafted expense', () => {
  const input = async (idempotencyKey: string) => ({
    businessDate: '2031-03-04',
    amountCents: 2_000,
    categoryId: (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM expense_categories WHERE normalized_key = 'premises'`,
      )
    ).rows[0]!.id,
    staffId: null,
    payeeId: (
      await owner.query<{ id: number }>(
        `SELECT id::int FROM payees WHERE normalized_key = 'fixture payee'`,
      )
    ).rows[0]!.id,
    notes: null,
    idempotencyKey,
  });
  async function drafted() {
    const drafter = await key([harbour], ['books', 'drafts']);
    const base = await input(randomUUID());
    const made = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: harbour,
      kind: 'expense',
      proposal: {
        businessDate: base.businessDate,
        amountCents: base.amountCents,
        categoryId: base.categoryId,
        payeeId: base.payeeId,
        notes: null,
      },
    });
    return (await getDraft(made.id))!;
  }

  it('saves the expense and closes the draft together', async () => {
    const draft = await drafted();
    const before = await expenseCount();
    const id = await confirmExpenseDraft(
      boss,
      harbour,
      draft.id,
      await input(draft.idempotencyKey),
    );
    expect(await expenseCount()).toBe(before + 1);
    expect(await getDraft(draft.id)).toMatchObject({ state: 'confirmed' });
    await owner.query('ALTER TABLE expenses DISABLE TRIGGER expenses_no_delete');
    await owner.query('DELETE FROM expenses WHERE id = $1', [id]);
    await owner.query('ALTER TABLE expenses ENABLE TRIGGER expenses_no_delete');
  });

  it('saves nothing when the draft ran out in the meantime', async () => {
    const draft = await drafted();
    const before = await expenseCount();
    await owner.query('ALTER TABLE claude_drafts DISABLE TRIGGER claude_drafts_rules');
    await owner.query(
      `UPDATE claude_drafts SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [draft.id],
    );
    await owner.query('ALTER TABLE claude_drafts ENABLE TRIGGER claude_drafts_rules');
    await expect(
      confirmExpenseDraft(boss, harbour, draft.id, await input(draft.idempotencyKey)),
    ).rejects.toThrow(/has expired/);
    expect(await expenseCount()).toBe(before);
  });
});

describe('who may open a draft', () => {
  it('is whoever works in its shop, and to anyone else there is none', async () => {
    const drafter = await key([harbour, mill], ['books', 'drafts']);
    const made = await makeDraft(boss, {
      keyId: drafter.id,
      shopId: mill,
      kind: 'void',
      entry: { kind: 'counter', id: 1, version: 1 },
      proposal: {},
      reason: 'Counted twice',
    });
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO app_users (email, role, status, all_shops) VALUES ($1, 'admin', 'active', false)
       RETURNING id`,
      [`claude-draft-${randomUUID()}@authtest.local`],
    );
    const admin = rows[0]!.id;
    await owner.query(`INSERT INTO user_shops (user_id, shop_id) VALUES ($1, $2)`, [
      admin,
      harbour,
    ]);
    try {
      expect(await getDraftFor(admin, made.id)).toBeNull();
      expect(await getDraftFor(boss.id, made.id)).toMatchObject({ id: made.id, shopId: mill });
      await owner.query(`INSERT INTO user_shops (user_id, shop_id) VALUES ($1, $2)`, [admin, mill]);
      expect(await getDraftFor(admin, made.id)).toMatchObject({ id: made.id });
    } finally {
      await owner.query('ALTER TABLE user_shops DISABLE TRIGGER USER');
      await owner.query('DELETE FROM user_shops WHERE user_id = $1', [admin]);
      await owner.query('ALTER TABLE user_shops ENABLE TRIGGER USER');
      await owner
        .query(`UPDATE app_users SET status = 'disabled' WHERE id = $1`, [admin])
        .catch(() => undefined);
    }
  });
});

describe('the record of calls', () => {
  it('finds each key’s last call from an index, not by reading every call', async () => {
    const { rows } = await owner.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE tablename = 'activity_log' AND indexname = 'activity_log_claude_key_idx'`,
    );
    expect(rows[0]?.indexdef).toMatch(/key_id.*occurred_at DESC.*WHERE \(action = 'claude_call'/);
    const used = await key([harbour]);
    const unused = await key([mill]);
    const client = await connect(used.token);
    await call(client, 'overview');
    const summary = await summariseClaudeCalls(owner);
    expect(summary.lastWeek).toBe(1);
    expect(summary.lastUsed.get(used.id)).toBeInstanceOf(Date);
    expect(summary.lastUsed.has(unused.id)).toBe(false);
    expect(summary.lastAt).toEqual(summary.lastUsed.get(used.id));
  });

  it('notes each call and refusal, with no figure', async () => {
    const made = await key([harbour]);
    const client = await connect(made.token);
    await call(client, 'report_summary', { from: '2031-03-01', to: '2031-03-07' });
    await call(client, 'report_summary', {
      shop: String(mill),
      from: '2031-03-01',
      to: '2031-03-07',
    });

    const { rows } = await owner.query<{ detail: Record<string, unknown>; actor_id: string }>(
      `SELECT detail, actor_id FROM activity_log WHERE action = 'claude_call' ORDER BY id`,
    );
    expect(rows.map((row) => row.detail)).toEqual([
      expect.objectContaining({
        key_id: made.id,
        tool: 'report_summary',
        shop_id: harbour,
        from: '2031-03-01',
        outcome: 'ok',
      }),
      expect.objectContaining({
        key_id: made.id,
        tool: 'report_summary',
        shop_id: null,
        outcome: 'refused',
      }),
    ]);
    expect(rows.every((row) => row.actor_id === boss.id)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('41250');
  });

  it('reads back for the owner’s page: newest first, with the key and shop named', async () => {
    const made = await key([harbour]);
    const client = await connect(made.token);
    await call(client, 'report_summary', { from: '2031-03-01', to: '2031-03-07' });
    await call(client, 'stock_levels', { shop: String(mill) });

    const calls = await listClaudeCalls(owner);
    expect(calls.map((each) => [each.tool, each.outcome])).toEqual([
      ['stock_levels', 'refused'],
      ['report_summary', 'ok'],
    ]);
    expect(calls[1]).toMatchObject({
      keyId: made.id,
      keyLabel: `Service ${RUN}`,
      shopId: harbour,
      from: '2031-03-01',
      to: '2031-03-07',
    });
    expect(calls[1]!.shopName).toMatch(/\S/);
    expect(calls[1]!.rows).toEqual(expect.any(Number));

    const summary = await summariseClaudeCalls(owner);
    expect(summary.lastWeek).toBe(2);
    expect(summary.lastAt).toEqual(calls[0]!.at);
    expect(summary.lastUsed.get(made.id)).toEqual(calls[0]!.at);
  });
});
