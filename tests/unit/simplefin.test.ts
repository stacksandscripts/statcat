import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  allowedUrl,
  balanceToCents,
  claimAccessUrl,
  claimUrlFromToken,
  clean,
  fetchAccounts,
  parseAccessUrl,
  parseAccounts,
  privateAddress,
  readText,
  SimplefinError,
  type Fetch,
} from '@/lib/bank/simplefin';

/**
 * The SimpleFIN protocol as Statcat speaks it (lib/bank/simplefin.ts), with a
 * stand-in for the network. Every name, figure and credential is invented.
 */

const user = randomBytes(6).toString('hex');
const pass = randomBytes(12).toString('hex');
const ACCESS = `https://${user}:${pass}@bridge.example.org/simplefin`;
const CLAIM = 'https://bridge.example.org/simplefin/claim/demo';
const token = (url: string) => Buffer.from(url).toString('base64');

function answering(
  status: number,
  body: string,
): { fetchFn: Fetch; calls: [string, RequestInit][] } {
  const calls: [string, RequestInit][] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push([String(url), init ?? {}]);
    return new Response(body, { status });
  }) as unknown as Fetch;
  return { fetchFn, calls };
}

describe('setup tokens', () => {
  it('are the claim URL in base64', () => {
    expect(claimUrlFromToken(token(CLAIM)).toString()).toBe(CLAIM);
    expect(claimUrlFromToken(`  ${token(CLAIM)}\n`).toString()).toBe(CLAIM);
  });

  it('refuse anything that does not decode to an https claim URL', () => {
    for (const bad of [
      '',
      'not a token!',
      token('http://bridge.example.org/claim'),
      token('https://127.0.0.1/claim'),
      token('https://localhost/claim'),
      token('https://db/claim'),
      token('https://bridge.example.org:8443/claim'),
      token('https://machine.tail1234.ts.net/claim'),
      token(ACCESS),
    ]) {
      expect(() => claimUrlFromToken(bad), bad).toThrow(SimplefinError);
    }
  });
});

describe('allowedUrl', () => {
  it('lets a named https host through', () => {
    expect(allowedUrl('https://bridge.example.org/simplefin')).not.toBeNull();
  });

  it('keeps the app from being sent at this machine or its network', () => {
    for (const bad of [
      'https://10.0.0.5/x',
      'https://[::1]/x',
      'https://printer.local/x',
      'https://router.lan/x',
      'ftp://bridge.example.org/x',
    ]) {
      expect(allowedUrl(bad), bad).toBeNull();
    }
  });
});

describe('claiming', () => {
  it('posts to the claim URL and returns the access URL', async () => {
    const { fetchFn, calls } = answering(200, `${ACCESS}\n`);
    await expect(claimAccessUrl(token(CLAIM), fetchFn)).resolves.toBe(ACCESS);
    expect(calls[0]![0]).toBe(CLAIM);
    expect(calls[0]![1].method).toBe('POST');
    expect(calls[0]![1].redirect).toBe('error');
  });

  it('says a used token may have been taken by someone else', async () => {
    const { fetchFn } = answering(403, '');
    await expect(claimAccessUrl(token(CLAIM), fetchFn)).rejects.toThrow(
      /already used.*someone else/,
    );
  });

  it('refuses an answer that is not an access URL', async () => {
    const { fetchFn } = answering(200, 'https://bridge.example.org/no-credentials');
    await expect(claimAccessUrl(token(CLAIM), fetchFn)).rejects.toThrow(SimplefinError);
  });

  it('says so when SimpleFIN cannot be reached', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as Fetch;
    await expect(claimAccessUrl(token(CLAIM), fetchFn)).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('the access URL', () => {
  it('becomes a base and a Basic sign-in, never a URL with credentials', () => {
    const access = parseAccessUrl(ACCESS);
    expect(access.base).toBe('https://bridge.example.org/simplefin');
    expect(access.base).not.toContain(pass);
    expect(Buffer.from(access.authorization.replace('Basic ', ''), 'base64').toString()).toBe(
      `${user}:${pass}`,
    );
  });
});

describe('balanceToCents', () => {
  it('reads a bank figure exactly', () => {
    expect(balanceToCents('1234.56')).toBe(123456);
    expect(balanceToCents('-20.5')).toBe(-2050);
    expect(balanceToCents('7')).toBe(700);
    expect(balanceToCents('0.00')).toBe(0);
    expect(balanceToCents('-0.00')).toBe(0);
    expect(balanceToCents('10.2500')).toBe(1025);
  });

  it('refuses rather than rounds', () => {
    expect(balanceToCents('10.255')).toBeNull();
    expect(balanceToCents('1e3')).toBeNull();
    expect(balanceToCents('1,000.00')).toBeNull();
    expect(balanceToCents('')).toBeNull();
    expect(balanceToCents('99999999999999.00')).toBeNull();
  });
});

const ANSWER = {
  errlist: [{ code: 'con.auth', msg: 'Sign in to Example Credit Union again.' }],
  connections: [{ conn_id: 'CON-1', name: 'Example Credit Union', org_id: 'O', sfin_url: 'x' }],
  accounts: [
    {
      id: 'ACT-1',
      name: 'Business checking',
      conn_id: 'CON-1',
      currency: 'USD',
      balance: '1520.75',
      'available-balance': '1400.00',
      'balance-date': 1_765_000_000,
    },
    {
      id: 'ACT-2',
      name: 'Card\u0007 ending 0000',
      conn_id: 'CON-1',
      currency: 'usd',
      balance: '-310.10',
      'balance-date': 1_765_000_000,
    },
    {
      id: 'ACT-3',
      name: 'Odd figure',
      conn_id: 'CON-1',
      currency: 'USD',
      balance: '12.345',
      'balance-date': 1_765_000_000,
    },
    {
      id: 'ACT-4',
      name: 'Points',
      currency: 'https://example.org/points',
      balance: '10',
      'balance-date': 1_765_000_000,
    },
    { id: 'ACT-5' },
  ],
};

describe('parseAccounts', () => {
  const { accounts, problems } = parseAccounts(ANSWER);

  it('keeps each account with its bank, balance and when it was true', () => {
    expect(accounts[0]).toEqual({
      remoteId: 'ACT-1',
      institution: 'Example Credit Union',
      name: 'Business checking',
      currency: 'USD',
      balanceCents: 152075,
      availableCents: 140000,
      balanceAt: new Date(1_765_000_000_000),
      readError: null,
    });
    expect(accounts[1]).toMatchObject({
      balanceCents: -31010,
      availableCents: null,
      currency: 'USD',
    });
  });

  it('cleans what the bank wrote before it is shown', () => {
    expect(accounts[1]!.name).toBe('Card ending 0000');
    expect(clean('x'.repeat(300), 10)).toHaveLength(10);
  });

  it('keeps an account whose figure is not exact, without a figure', () => {
    expect(accounts[2]).toMatchObject({
      balanceCents: null,
      readError: expect.stringMatching(/not an exact amount/),
    });
  });

  it('leaves out what it cannot use, and says so', () => {
    expect(accounts).toHaveLength(3);
    expect(problems).toContain('Sign in to Example Credit Union again.');
    expect(problems.join(' ')).toMatch(/Points is not in a currency/);
    expect(problems.join(' ')).toMatch(/incomplete/);
  });

  it('refuses an answer that is not an account set', () => {
    expect(() => parseAccounts({ nothing: true })).toThrow(SimplefinError);
  });
});

describe('fetchAccounts', () => {
  it('asks for balances only, signed in, and reads them', async () => {
    const { fetchFn, calls } = answering(200, JSON.stringify(ANSWER));
    const answer = await fetchAccounts(ACCESS, fetchFn);
    expect(answer.accounts).toHaveLength(3);
    const [url, init] = calls[0]!;
    expect(url).toBe('https://bridge.example.org/simplefin/accounts?balances-only=1&version=2');
    expect(url).not.toContain(pass);
    expect((init.headers as Record<string, string>).authorization).toMatch(/^Basic /);
  });

  it('explains a refused connection and an unpaid subscription', async () => {
    await expect(fetchAccounts(ACCESS, answering(403, '').fetchFn)).rejects.toMatchObject({
      kind: 'access',
    });
    await expect(fetchAccounts(ACCESS, answering(402, '').fetchFn)).rejects.toMatchObject({
      kind: 'payment',
    });
    await expect(fetchAccounts(ACCESS, answering(200, 'not json').fetchFn)).rejects.toMatchObject({
      kind: 'answer',
    });
  });
});

describe('a name that points inside', () => {
  it('knows this machine’s, its networks’ and the tailnet’s addresses from a public one', () => {
    for (const inside of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.0.10',
      '169.254.169.254',
      '100.101.102.103',
      '::1',
      'fd7a:115c:a1e0::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      'not an address',
    ]) {
      expect(privateAddress(inside), inside).toBe(true);
    }
    for (const outside of ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c']) {
      expect(privateAddress(outside), outside).toBe(false);
    }
  });

  it('is refused before anything is sent, for a setup token and for a check', async () => {
    const { fetchFn, calls } = answering(200, ACCESS);
    const inside = async () => ['93.184.215.14', '10.0.0.7'];
    await expect(claimAccessUrl(token(CLAIM), fetchFn, inside)).rejects.toMatchObject({
      kind: 'token',
    });
    await expect(fetchAccounts(ACCESS, fetchFn, inside)).rejects.toThrow(/points inside/);
    expect(calls).toHaveLength(0);
    const outside = async () => ['93.184.215.14'];
    await expect(claimAccessUrl(token(CLAIM), fetchFn, outside)).resolves.toBe(ACCESS);
  });

  it('is told as unreachable when the name stands for nothing', async () => {
    const { fetchFn, calls } = answering(200, ACCESS);
    const nothing = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(claimAccessUrl(token(CLAIM), fetchFn, nothing)).rejects.toMatchObject({
      kind: 'network',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('an answer with no end', () => {
  it('is given up on at the limit, not read to the end first', async () => {
    let pulled = 0;
    const megabyte = new Uint8Array(1_000_000).fill(0x61);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 5) throw new Error('read past the limit');
        controller.enqueue(megabyte);
      },
    });
    await expect(readText(new Response(endless))).rejects.toThrow(
      'SimpleFIN answered with too much.',
    );
    expect(pulled).toBeLessThanOrEqual(5);
  });

  it('still reads an ordinary answer whole', async () => {
    await expect(readText(new Response('{"accounts":[]}'))).resolves.toBe('{"accounts":[]}');
  });
});
