import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import {
  BankError,
  bankTotal,
  checkBalances,
  connectBank,
  disconnectBank,
  getBankLink,
  listBankAccounts,
  setAccountHidden,
  setAccountShop,
  bankTotalsByShop,
} from '@/lib/bank/balances';
import type { Fetch } from '@/lib/bank/simplefin';
import { closeDatabase } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { deleteOrphanTestAudit } from './cleanup';

/**
 * Bank balances (migration 0035): the owner connects SimpleFIN with a setup
 * token, Statcat keeps the access sealed where the application role cannot
 * read it, and every balance is kept as it came. SimpleFIN is a stand-in;
 * every bank, account, figure and credential is invented, and the key is
 * generated for this run.
 */

const OWNER_URL = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL!;
const APP_URL = process.env.DATABASE_URL!;
const CLAIM = 'https://bridge.example.org/simplefin/claim/test';
const TOKEN = Buffer.from(CLAIM).toString('base64');
const ACCESS = `https://${randomBytes(6).toString('hex')}:${randomBytes(12).toString('hex')}@bridge.example.org/simplefin`;

let owner: Pool;
let app: Pool;
const userIds: string[] = [];
let boss: Principal;
let admin: Principal;
let previousKey: string | undefined;
let harbour: number;
let mill: number;
let closed: number;
const RUN = randomUUID().slice(0, 8);

/** What the stand-in SimpleFIN reports; tests change it between checks. */
let balances: Record<string, string>;

const fakeSimplefin = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const target = String(url);
  if (target === CLAIM && init?.method === 'POST') return new Response(ACCESS);
  if (target.startsWith('https://bridge.example.org/simplefin/accounts')) {
    return new Response(
      JSON.stringify({
        errlist: [],
        connections: [{ conn_id: 'C1', name: 'Example Savings Bank', org_id: 'O', sfin_url: 'x' }],
        accounts: Object.entries(balances).map(([id, balance]) => ({
          id,
          name: `Account ${id}`,
          conn_id: 'C1',
          currency: id === 'EUR-1' ? 'EUR' : 'USD',
          balance,
          'balance-date': 1_765_000_000,
        })),
      }),
    );
  }
  return new Response('', { status: 404 });
}) as unknown as Fetch;

async function makeUser(role: Principal['role']): Promise<Principal> {
  const email = `bank-${randomUUID()}@authtest.local`;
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

async function sweep() {
  for (const table of ['bank_balances', 'bank_accounts', 'bank_links']) {
    await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_no_delete`);
    await owner.query(`DELETE FROM ${table}`);
    await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_no_delete`);
  }
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );
}

beforeAll(async () => {
  previousKey = process.env.BANK_LINK_KEY;
  process.env.BANK_LINK_KEY = randomBytes(32).toString('hex');
  owner = new Pool({ connectionString: OWNER_URL, max: 2 });
  app = new Pool({ connectionString: APP_URL, max: 2 });
  await sweep();
  const shop = async (name: string) =>
    (
      await owner.query<{ id: number }>(`INSERT INTO shops (name) VALUES ($1) RETURNING id::int`, [
        name,
      ])
    ).rows[0]!.id;
  harbour = await shop(`Bank Harbour ${RUN}`);
  mill = await shop(`Bank Mill ${RUN}`);
  closed = await shop(`Bank Closed ${RUN}`);
  // A shop is made trading; retiring is a change of its own.
  await owner.query('UPDATE shops SET retired_at = now() WHERE id = $1', [closed]);
  boss = await makeUser('owner');
  admin = await makeUser('admin');
});

beforeEach(async () => {
  await sweep();
  balances = { 'CHK-1': '1520.75', 'CARD-1': '-310.10', 'EUR-1': '99.00' };
});

afterAll(async () => {
  await sweep();
  await owner.query('ALTER TABLE revenue_audit DISABLE TRIGGER revenue_audit_immutable');
  await owner.query(
    `DELETE FROM revenue_audit WHERE table_name IN ('bank_links', 'bank_accounts', 'bank_balances')`,
  );
  await owner.query('ALTER TABLE revenue_audit ENABLE TRIGGER revenue_audit_immutable');
  await owner.query('ALTER TABLE app_users DISABLE TRIGGER app_users_last_owner');
  try {
    await owner.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    await owner.query('ALTER TABLE app_users ENABLE TRIGGER app_users_last_owner');
  }
  await owner.query('DELETE FROM shops WHERE id = ANY($1::bigint[])', [[harbour, mill, closed]]);
  await deleteOrphanTestAudit(owner);
  await owner.end();
  await app.end();
  await closeDatabase();
  if (previousKey === undefined) delete process.env.BANK_LINK_KEY;
  else process.env.BANK_LINK_KEY = previousKey;
});

describe('connecting', () => {
  it('claims the token, keeps the access sealed and reads every account', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const link = (await getBankLink())!;
    expect(link.checkError).toBeNull();
    expect(link.checkedAt).not.toBeNull();

    const accounts = await listBankAccounts(link.id);
    expect(accounts.map((each) => [each.name, each.balanceCents, each.institution])).toEqual([
      ['Account CARD-1', -31010, 'Example Savings Bank'],
      ['Account CHK-1', 152075, 'Example Savings Bank'],
      ['Account EUR-1', 9900, 'Example Savings Bank'],
    ]);
    expect(bankTotal(accounts, 'USD')).toEqual({ cents: 121065, counted: 2, otherCurrency: 1 });

    const { rows } = await owner.query<{ access_sealed: string }>(
      'SELECT access_sealed FROM bank_links',
    );
    expect(rows[0]!.access_sealed).toMatch(/^v1\./);
    expect(rows[0]!.access_sealed).not.toContain('bridge.example.org');
  });

  it('is refused while a connection is open', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    await expect(connectBank(boss, TOKEN, fakeSimplefin)).rejects.toThrow(/already open/);
  });

  it('is the owner’s alone (SC074)', async () => {
    await expect(connectBank(admin, TOKEN, fakeSimplefin)).rejects.toThrow(BankError);
    expect(await getBankLink()).toBeNull();
  });
});

describe('the sealed access', () => {
  it('cannot be selected by the application role', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    expect(await code(app.query('SELECT access_sealed FROM bank_links'))).toBe('42501');
    expect(await code(app.query('SELECT * FROM bank_links'))).toBe('42501');
  });

  it('is handed to the owner only (SC074)', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const link = (await getBankLink())!;
    const read = (who: Principal) =>
      withActor(who, (client) => client.query('SELECT bank_link_access($1) AS sealed', [link.id]));
    expect(await code(read(admin))).toBe('SC074');
    expect((await read(boss)).rows[0].sealed).toMatch(/^v1\./);
  });

  it('never reaches the audit trail', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const { rows } = await owner.query<{ has: boolean }>(
      `SELECT bool_or(row_after ? 'access_sealed' OR row_before ? 'access_sealed') AS has
         FROM revenue_audit WHERE table_name = 'bank_links'`,
    );
    expect(rows[0]!.has).toBe(false);
  });

  it('never changes (SC075)', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const update = withActor(boss, (client) =>
      client.query(`UPDATE bank_links SET access_sealed = $1`, [`v1.${'A'.repeat(60)}`]),
    );
    expect(await code(update)).toBe('SC075');
  });
});

describe('checking', () => {
  it('keeps a history row only when a figure moved, never changed or deleted', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    await checkBalances(boss, fakeSimplefin, { force: true });
    balances['CHK-1'] = '1600.00';
    await checkBalances(boss, fakeSimplefin, { force: true });

    const { rows } = await owner.query<{ balance_cents: number }>(
      `SELECT b.balance_cents FROM bank_balances b JOIN bank_accounts a ON a.id = b.account_id
        WHERE a.remote_id = 'CHK-1' ORDER BY b.id`,
    );
    expect(rows.map((row) => row.balance_cents)).toEqual([152075, 160000]);

    expect(await code(app.query('UPDATE bank_balances SET balance_cents = 1'))).toBe('42501');
    expect(await code(app.query('DELETE FROM bank_balances'))).toBe('42501');
    expect(await code(owner.query('UPDATE bank_balances SET balance_cents = 1'))).toBe('SC075');
  });

  it('waits an hour between checks unless forced', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    await expect(checkBalances(boss, fakeSimplefin)).resolves.toBe('too_soon');
  });

  it('keeps the last figures and says what went wrong when SimpleFIN refuses', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const refusing = vi.fn(async () => new Response('', { status: 403 })) as unknown as Fetch;
    await expect(checkBalances(boss, refusing, { force: true })).resolves.toBe('failed');
    const link = (await getBankLink())!;
    expect(link.checkError).toMatch(/no longer accepts/);
    const accounts = await listBankAccounts(link.id);
    expect(accounts.find((each) => each.name === 'Account CHK-1')?.balanceCents).toBe(152075);
  });

  it('says a connection sealed with another key must be made again', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    process.env.BANK_LINK_KEY = randomBytes(32).toString('hex');
    await expect(checkBalances(boss, fakeSimplefin, { force: true })).resolves.toBe('failed');
    expect((await getBankLink())!.checkError).toMatch(/different BANK_LINK_KEY/);
  });

  it('is refused to an administrator (SC074)', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    await expect(checkBalances(admin, fakeSimplefin, { force: true })).rejects.toThrow(
      /Only the owner/,
    );
  });
});

describe('hiding and disconnecting', () => {
  it('hides an account from the total and shows it again', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const link = (await getBankLink())!;
    const card = (await listBankAccounts(link.id)).find((each) => each.name === 'Account CARD-1')!;
    await setAccountHidden(boss, card.id, true);
    expect(bankTotal(await listBankAccounts(link.id), 'USD').cents).toBe(152075);
    await expect(setAccountHidden(admin, card.id, false)).rejects.toThrow(/Only the owner/);
    await setAccountHidden(boss, card.id, false);
    expect(bankTotal(await listBankAccounts(link.id), 'USD').cents).toBe(121065);
  });

  it('ends the link, keeps its accounts, and never checks it again (SC075)', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const link = (await getBankLink())!;
    await disconnectBank(boss, link.id);
    expect(await getBankLink()).toBeNull();
    await expect(disconnectBank(boss, link.id)).rejects.toThrow(/already ended/);

    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM bank_accounts WHERE link_id = $1',
      [link.id],
    );
    expect(rows[0]!.n).toBe(3);
    const revive = withActor(boss, (client) =>
      client.query('UPDATE bank_links SET ended_at = NULL WHERE id = $1', [link.id]),
    );
    expect(await code(revive)).toBe('SC075');
    const refigure = withActor(boss, (client) =>
      client.query('UPDATE bank_accounts SET balance_cents = 1 WHERE link_id = $1', [link.id]),
    );
    expect(await code(refigure)).toBe('SC075');
    expect(await code(app.query('DELETE FROM bank_links'))).toBe('42501');

    // A new token makes a new connection.
    await connectBank(boss, TOKEN, fakeSimplefin);
    expect((await getBankLink())!.id).not.toBe(link.id);
  });
});

describe('which shop an account belongs to', () => {
  async function accounts() {
    const link = (await getBankLink())!;
    return listBankAccounts(link.id);
  }
  const named = async (name: string) => (await accounts()).find((each) => each.name === name)!;

  it('starts shared by every shop, and the owner gives it to one', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    expect((await accounts()).every((each) => each.shopId === null)).toBe(true);

    const checking = await named('Account CHK-1');
    await setAccountShop(boss, checking.id, checking.version, harbour);
    const card = await named('Account CARD-1');
    await setAccountShop(boss, card.id, card.version, mill);

    expect(bankTotalsByShop(await accounts(), 'USD')).toEqual(
      expect.arrayContaining([
        { shopId: harbour, cents: 152075, accounts: 1 },
        { shopId: mill, cents: -31010, accounts: 1 },
      ]),
    );

    // Back to every shop.
    const moved = await named('Account CARD-1');
    await setAccountShop(boss, moved.id, moved.version, null);
    expect((await named('Account CARD-1')).shopId).toBeNull();
  });

  it('keeps its shop when the balances are checked again', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const checking = await named('Account CHK-1');
    await setAccountShop(boss, checking.id, checking.version, harbour);
    balances['CHK-1'] = '1700.00';
    await checkBalances(boss, fakeSimplefin, { force: true });
    expect(await named('Account CHK-1')).toMatchObject({ shopId: harbour, balanceCents: 170000 });
  });

  it('refuses a retired shop, a stale page, and anyone but the owner', async () => {
    await connectBank(boss, TOKEN, fakeSimplefin);
    const checking = await named('Account CHK-1');
    await expect(setAccountShop(boss, checking.id, checking.version, closed)).rejects.toThrow(
      /retired/,
    );
    await expect(setAccountShop(admin, checking.id, checking.version, mill)).rejects.toThrow(
      /Only the owner/,
    );
    await setAccountShop(boss, checking.id, checking.version, mill);
    await expect(setAccountShop(boss, checking.id, checking.version, harbour)).rejects.toThrow(
      /changed while the page was open/,
    );
  });
});
