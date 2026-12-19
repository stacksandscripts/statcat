import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import type { Principal } from '@/lib/auth/authorize';
import type { Shop } from '@/lib/shops/shops';
import { closeDatabase } from '@/lib/db/client';
import { form, request, reset, signIn } from '../../unit/actions/harness';
import { scene, withoutTriggers } from './scene';

vi.mock('next/cache', () => import('../../unit/actions/harness'));
vi.mock('next/navigation', () => import('../../unit/actions/harness'));
vi.mock('@/lib/auth/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/shops/current', () => import('../../unit/actions/harness'));
vi.mock('@/lib/features', () => import('../../unit/actions/harness'));
// The bank's address is looked up before anything is sent, so a name that
// stands for this network is refused. Here the lookup is a stand-in too.
const dns = vi.hoisted(() => ({ address: '93.184.215.14' }));
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: dns.address, family: 4 }],
}));

const actions = await import('@/app/bank/actions');

/**
 * The Bank page's forms (app/bank/actions.ts) against the real database, with
 * SimpleFIN stood in for: connecting keeps the access sealed and reads the
 * accounts, the owner alone may do any of it (SC074), and what goes wrong at
 * SimpleFIN or here comes back as a sentence. Every bank, account, figure and
 * credential is invented, and the sealing key is generated for this run.
 */

const here = scene('Bank Actions');
const PRIOR = {};
const OWNER_ONLY = { error: 'Only the owner can see or change bank balances.' };
const CLAIM = 'https://bridge.example.org/simplefin/claim/action-test';
const TOKEN = Buffer.from(CLAIM).toString('base64');
const ACCESS = `https://${randomBytes(6).toString('hex')}:${randomBytes(12).toString('hex')}@bridge.example.org/simplefin`;

let shop: Shop;
let owner: Principal;
let admin: Principal;
let previousKey: string | undefined;

const simplefin = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const target = String(url);
  if (target === CLAIM && init?.method === 'POST') return new Response(ACCESS);
  if (target.startsWith('https://bridge.example.org/simplefin/accounts')) {
    return new Response(
      JSON.stringify({
        errlist: [],
        connections: [{ conn_id: 'C1', name: 'Example Savings Bank', org_id: 'O', sfin_url: 'x' }],
        accounts: [
          {
            id: 'CHK-1',
            name: 'Everyday',
            conn_id: 'C1',
            currency: 'USD',
            balance: '1520.75',
            'balance-date': 1_765_000_000,
          },
        ],
      }),
    );
  }
  return new Response('', { status: 404 });
});

const as = (who: Principal) => signIn(who.role, { id: who.id, email: who.email });

async function sweep(): Promise<void> {
  for (const table of ['bank_balances', 'bank_accounts', 'bank_links']) {
    await withoutTriggers(here.owner, table, () => here.owner.query(`DELETE FROM ${table}`));
  }
}

async function link() {
  const { rows } = await here.owner.query<{ id: number; disconnected: boolean }>(
    'SELECT id::int, ended_at IS NOT NULL AS disconnected FROM bank_links ORDER BY id DESC',
  );
  return rows[0] ?? null;
}

async function account() {
  const { rows } = await here.owner.query<{
    id: number;
    hidden: boolean;
    shop_id: number | null;
    version: number;
    balance_cents: number;
  }>('SELECT id::int, hidden, shop_id::int, version, balance_cents::int FROM bank_accounts');
  return rows[0]!;
}

async function connect(): Promise<void> {
  as(owner);
  const result = await actions.connectBankAction(PRIOR, form({ token: TOKEN }));
  expect(result, JSON.stringify(result)).toMatchObject({
    notice: expect.stringMatching(/^Connected/),
  });
}

beforeAll(async () => {
  previousKey = process.env.BANK_LINK_KEY;
  process.env.BANK_LINK_KEY = randomBytes(32).toString('hex');
  vi.stubGlobal('fetch', simplefin);
  shop = await here.shop('Harbour');
  owner = await here.account('owner');
  admin = await here.account('admin');
  here.later(sweep);
  here.later(() =>
    withoutTriggers(here.owner, 'revenue_audit', () =>
      here.owner.query(
        `DELETE FROM revenue_audit
          WHERE table_name IN ('bank_links', 'bank_accounts', 'bank_balances')`,
      ),
    ),
  );
});

afterAll(async () => {
  await here.teardown();
  await closeDatabase();
  vi.unstubAllGlobals();
  if (previousKey === undefined) delete process.env.BANK_LINK_KEY;
  else process.env.BANK_LINK_KEY = previousKey;
});

beforeEach(async () => {
  reset();
  here.at(shop);
  await sweep();
});

describe('connectBankAction', () => {
  it('connects, reads the accounts, and refreshes the Bank and Settings pages', async () => {
    await connect();
    expect(await link()).toMatchObject({ disconnected: false });
    expect((await account()).balance_cents).toBe(152075);
    expect(request.revalidated).toEqual(['/bank', '/settings']);
  });

  it('is the owner’s alone, and connects nothing for anyone else', async () => {
    as(admin);
    expect(await actions.connectBankAction(PRIOR, form({ token: TOKEN }))).toEqual(OWNER_ONLY);
    expect(await link()).toBeNull();
  });

  it('asks for the token when none was pasted', async () => {
    as(owner);
    expect(await actions.connectBankAction(PRIOR, form({ token: '  ' }))).toEqual({
      fieldErrors: { token: 'Paste the setup token from SimpleFIN Bridge.' },
    });
  });

  it('puts what is wrong with a token beside the token', async () => {
    as(owner);
    const result = await actions.connectBankAction(PRIOR, form({ token: 'not a token' }));
    expect(result.fieldErrors?.token).toBeTruthy();
    expect(await link()).toBeNull();
  });

  it('refuses a token whose address points inside this network', async () => {
    as(owner);
    dns.address = '10.0.0.5';
    try {
      const result = await actions.connectBankAction(PRIOR, form({ token: TOKEN }));
      expect(result.fieldErrors?.token).toMatch(/points inside this network/);
    } finally {
      dns.address = '93.184.215.14';
    }
    expect(await link()).toBeNull();
  });

  it('says so when a bank is already connected', async () => {
    await connect();
    expect((await actions.connectBankAction(PRIOR, form({ token: TOKEN }))).error).toMatch(
      /already open/,
    );
  });

  it('says the machine is not set up when the sealing key is missing', async () => {
    const key = process.env.BANK_LINK_KEY;
    delete process.env.BANK_LINK_KEY;
    try {
      as(owner);
      expect((await actions.connectBankAction(PRIOR, form({ token: TOKEN }))).error).toMatch(
        /BANK_LINK_KEY is missing/,
      );
    } finally {
      process.env.BANK_LINK_KEY = key;
    }
  });
});

describe('the connected accounts', () => {
  it('waits an hour between checks, as SimpleFIN asks', async () => {
    await connect();
    expect((await actions.checkBalancesAction(PRIOR, form({}))).notice).toMatch(
      /^Checked within the last hour/,
    );
  });

  it('says when there is nothing to check', async () => {
    as(owner);
    expect(await actions.checkBalancesAction(PRIOR, form({}))).toEqual({
      error: 'No bank is connected. Reload the page.',
    });
  });

  it('hides an account, and assigns it to a shop or to every shop', async () => {
    await connect();
    const { id } = await account();
    expect(
      await actions.setAccountHiddenAction(PRIOR, form({ id: String(id), hidden: 'true' })),
    ).toEqual({});
    expect((await account()).hidden).toBe(true);

    const { version } = await account();
    expect(
      await actions.setAccountShopAction(
        PRIOR,
        form({ id: String(id), version: String(version), shop: String(shop.id) }),
      ),
    ).toEqual({ notice: 'Saved.' });
    expect((await account()).shop_id).toBe(shop.id);

    const again = await account();
    await actions.setAccountShopAction(
      PRIOR,
      form({ id: String(id), version: String(again.version), shop: 'all' }),
    );
    expect((await account()).shop_id).toBeNull();
  });

  it('refuses a shop that is not one, and a change over a newer one', async () => {
    await connect();
    const { id, version } = await account();
    expect(
      await actions.setAccountShopAction(
        PRIOR,
        form({ id: String(id), version: String(version), shop: 'mine' }),
      ),
    ).toEqual({ fieldErrors: { shop: 'Choose a shop from the list.' } });

    await actions.setAccountShopAction(
      PRIOR,
      form({ id: String(id), version: String(version), shop: String(shop.id) }),
    );
    const stale = await actions.setAccountShopAction(
      PRIOR,
      form({ id: String(id), version: String(version), shop: 'all' }),
    );
    expect(stale.error).toBeTruthy();
    expect((await account()).shop_id).toBe(shop.id);
  });

  it('changes no account for an administrator', async () => {
    await connect();
    const { id, version } = await account();
    as(admin);
    expect(
      await actions.setAccountHiddenAction(PRIOR, form({ id: String(id), hidden: 'true' })),
    ).toEqual(OWNER_ONLY);
    expect(
      await actions.setAccountShopAction(
        PRIOR,
        form({ id: String(id), version: String(version), shop: 'all' }),
      ),
    ).toEqual(OWNER_ONLY);
    expect((await account()).hidden).toBe(false);
  });

  it('disconnects for the owner only', async () => {
    await connect();
    const { id } = (await link())!;
    as(admin);
    expect(await actions.disconnectBankAction(PRIOR, form({ linkId: String(id) }))).toEqual(
      OWNER_ONLY,
    );
    expect((await link())!.disconnected).toBe(false);

    as(owner);
    expect(
      (await actions.disconnectBankAction(PRIOR, form({ linkId: String(id) }))).notice,
    ).toMatch(/^Disconnected/);
    expect((await link())!.disconnected).toBe(true);
  });
});
