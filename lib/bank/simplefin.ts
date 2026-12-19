import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { MAX_MONEY_CENTS } from '@/lib/money';

/**
 * The SimpleFIN protocol (https://www.simplefin.org/protocol.html), as far as
 * Statcat needs it: claim a setup token once for an access URL, then ask that
 * URL for every account's balance.
 *
 * Everything here is pure or takes its `fetch`, so it is tested without a
 * network. The rules the protocol sets are kept: HTTPS only, certificates
 * verified (Node's default), and a failed claim told to the owner as a token
 * that may be compromised. Strings that come back are shown through React,
 * which escapes them, and are cut to a length the database accepts.
 */

export type Fetch = typeof fetch;

export type SimplefinFailure = 'token' | 'claimed' | 'access' | 'payment' | 'network' | 'answer';

export class SimplefinError extends Error {
  readonly kind: SimplefinFailure;

  constructor(message: string, kind: SimplefinFailure) {
    super(message);
    this.name = 'SimplefinError';
    this.kind = kind;
  }
}

const TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 2_000_000;

/**
 * Whether a URL may be asked for: https, a named host (not an address or a
 * name that only means this machine), and no port but the default. A setup
 * token is pasted in, so without this a crafted one would make the app send
 * a request to anything it can reach.
 */
export function allowedUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '') return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.')) return null;
  if (/^[0-9.]+$/.test(host) || host.startsWith('[')) return null;
  if (/(^|\.)(localhost|local|internal|lan|home|arpa|ts\.net)$/.test(host)) return null;
  return url;
}

/** The claim URL a setup token holds: the token is the URL in base64. */
export function claimUrlFromToken(token: string): URL {
  const compact = token.replace(/\s+/g, '');
  if (compact === '' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) || compact.length > 2000) {
    throw new SimplefinError(
      'That is not a SimpleFIN setup token. Copy it again from SimpleFIN Bridge.',
      'token',
    );
  }
  const decoded = Buffer.from(compact, 'base64').toString('utf8').trim();
  const url = allowedUrl(decoded);
  if (!url || url.username || url.password) {
    throw new SimplefinError(
      'That is not a SimpleFIN setup token. Copy it again from SimpleFIN Bridge.',
      'token',
    );
  }
  return url;
}

/** The access URL split into where to ask and how to sign in. */
export interface Access {
  readonly base: string;
  readonly authorization: string;
}

export function parseAccessUrl(raw: string): Access {
  const url = allowedUrl(raw.trim());
  if (!url || !url.username || !url.password) {
    throw new SimplefinError(
      'SimpleFIN answered with something that is not an access URL.',
      'answer',
    );
  }
  const user = decodeURIComponent(url.username);
  const pass = decodeURIComponent(url.password);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return {
    base: url.toString().replace(/\/+$/, ''),
    authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`,
  };
}

/**
 * The answer's text, read a piece at a time and given up on as soon as it is
 * larger than any real answer, so an endless one is never held in memory.
 */
export async function readText(response: Response): Promise<string> {
  const tooMuch = () => new SimplefinError('SimpleFIN answered with too much.', 'answer');
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_ANSWER_BYTES) throw tooMuch();
  if (!response.body) return '';
  const reader = response.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooMuch();
    }
    pieces.push(value);
  }
  return Buffer.concat(pieces).toString('utf8');
}

/** The addresses a host name stands for. */
export type Resolve = (host: string) => Promise<readonly string[]>;

const systemResolve: Resolve = async (host) =>
  (await lookup(host, { all: true })).map((each) => each.address);

// Addresses that are this machine, its own networks or the tailnet, never a bank.
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv6');
}

/** Whether an address is one only this machine or its own networks can reach. */
export function privateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const plain = mapped ?? address;
  const family = isIP(plain);
  if (family === 0) return true;
  return PRIVATE.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Refuses a host whose name stands for a private address. allowedUrl judges
 * the name; a public-looking name can still point inside, so its addresses
 * are looked up before anything is sent. The lookup and the request are two
 * steps, so this narrows that door rather than sealing it; only the owner can
 * paste a token at all.
 */
async function refusePrivateHost(url: string, resolve: Resolve): Promise<void> {
  let addresses: readonly string[];
  try {
    addresses = await resolve(new URL(url).hostname);
  } catch {
    throw new SimplefinError(
      'SimpleFIN could not be reached. Check that this machine is online, then try again.',
      'network',
    );
  }
  if (addresses.length === 0 || addresses.some(privateAddress)) {
    throw new SimplefinError(
      'That address is not SimpleFIN’s: it points inside this network. Copy the setup token again from SimpleFIN Bridge.',
      'token',
    );
  }
}

/**
 * The lookup that goes with a fetch: the system's for the real one. A fetch
 * handed in by a test reaches no network, so it has nothing to look up
 * unless the test gives a lookup of its own.
 */
function resolveFor(fetchFn: Fetch, resolve: Resolve | undefined): Resolve | null {
  return resolve ?? (fetchFn === fetch ? systemResolve : null);
}

async function ask(
  fetchFn: Fetch,
  url: string,
  init: RequestInit,
  resolve: Resolve | null,
): Promise<Response> {
  if (resolve) await refusePrivateHost(url, resolve);
  try {
    return await fetchFn(url, {
      ...init,
      // A redirect could lead anywhere; SimpleFIN has no reason to send one.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new SimplefinError(
      'SimpleFIN could not be reached. Check that this machine is online, then try again.',
      'network',
    );
  }
}

/**
 * Trades a setup token for its access URL. A token works once: a refusal
 * means it was used already, perhaps by someone else, so the owner is told
 * to look at their SimpleFIN Bridge account.
 */
export async function claimAccessUrl(
  token: string,
  fetchFn: Fetch = fetch,
  resolve?: Resolve,
): Promise<string> {
  const claim = claimUrlFromToken(token);
  const response = await ask(
    fetchFn,
    claim.toString(),
    { method: 'POST', headers: { 'content-length': '0' } },
    resolveFor(fetchFn, resolve),
  );
  if (response.status === 403) {
    throw new SimplefinError(
      'SimpleFIN says this setup token was already used. If you did not use it, someone else may have: ' +
        'sign in to SimpleFIN Bridge, remove that connection and make a new token.',
      'claimed',
    );
  }
  if (!response.ok) {
    throw new SimplefinError(
      `SimpleFIN refused the setup token (status ${response.status}).`,
      'token',
    );
  }
  const access = (await readText(response)).trim();
  parseAccessUrl(access); // Refuses anything that is not one.
  return access;
}

// --- The accounts answer -------------------------------------------------------

const decimalText = z.union([z.string(), z.number()]).transform(String);

const accountSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().max(5000),
  conn_id: z.string().optional(),
  org: z.object({ name: z.string().optional() }).loose().optional(),
  currency: z.string().max(500),
  balance: decimalText,
  'available-balance': decimalText.optional(),
  'balance-date': z.number(),
});

const answerSchema = z.object({
  errlist: z
    .array(z.object({ code: z.string().optional(), msg: z.string().optional() }).loose())
    .optional(),
  errors: z.array(z.string()).optional(),
  connections: z
    .array(z.object({ conn_id: z.string(), name: z.string().optional() }).loose())
    .optional(),
  accounts: z.array(z.unknown()),
});

/** One account as Statcat keeps it. */
export interface BankAccountReading {
  readonly remoteId: string;
  readonly institution: string | null;
  readonly name: string;
  readonly currency: string;
  readonly balanceCents: number | null;
  readonly availableCents: number | null;
  readonly balanceAt: Date;
  readonly readError: string | null;
}

export interface AccountsAnswer {
  readonly accounts: readonly BankAccountReading[];
  /** What SimpleFIN said went wrong, such as a bank that needs signing in again. */
  readonly problems: readonly string[];
}

/** Printable text, cut to a length: these strings come from a bank. */
export function clean(text: string | undefined, max: number): string | null {
  if (text === undefined) return null;
  // Control characters out; whitespace runs to one space.
  const flat = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat === '') return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * A balance in cents, exactly, or null. A bank's figure is a decimal string;
 * anything with a fraction finer than a cent that is not zeros is refused
 * rather than rounded, and so is anything that is not plainly a number.
 */
export function balanceToCents(text: string): number | null {
  const match = /^(-)?(\d{1,15})(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > 2 && !/^0+$/.test(fraction.slice(2))) return null;
  const cents = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_MONEY_CENTS) return null;
  return sign && cents !== 0 ? -cents : cents;
}

export function parseAccounts(json: unknown): AccountsAnswer {
  const answer = answerSchema.safeParse(json);
  if (!answer.success) {
    throw new SimplefinError('SimpleFIN answered in a way Statcat does not understand.', 'answer');
  }
  const names = new Map(
    (answer.data.connections ?? []).map((each) => [each.conn_id, each.name] as const),
  );
  const problems = [
    ...(answer.data.errlist ?? []).map((each) => each.msg ?? each.code ?? ''),
    ...(answer.data.errors ?? []),
  ]
    .map((each) => clean(each, 200))
    .filter((each): each is string => each !== null);

  const accounts: BankAccountReading[] = [];
  for (const raw of answer.data.accounts) {
    const parsed = accountSchema.safeParse(raw);
    if (!parsed.success) {
      problems.push('One account came back incomplete and was left out.');
      continue;
    }
    const each = parsed.data;
    const currency = each.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      problems.push(
        `${clean(each.name, 80) ?? 'An account'} is not in a currency Statcat knows and was left out.`,
      );
      continue;
    }
    const balanceCents = balanceToCents(each.balance);
    const available = each['available-balance'];
    const availableCents = available === undefined ? null : balanceToCents(available);
    const unreadable =
      balanceCents === null || (available !== undefined && availableCents === null);
    accounts.push({
      remoteId: each.id,
      institution: clean(
        (each.conn_id !== undefined ? names.get(each.conn_id) : undefined) ?? each.org?.name,
        200,
      ),
      name: clean(each.name, 200) ?? 'Account',
      currency,
      balanceCents,
      availableCents: unreadable ? null : availableCents,
      balanceAt: new Date(each['balance-date'] * 1000),
      readError: unreadable
        ? 'The bank’s figure was not an exact amount, so it is not shown.'
        : null,
    });
  }
  return { accounts, problems };
}

/** Every account's balance, without transactions. */
export async function fetchAccounts(
  accessUrl: string,
  fetchFn: Fetch = fetch,
  resolve?: Resolve,
): Promise<AccountsAnswer> {
  const access = parseAccessUrl(accessUrl);
  const response = await ask(
    fetchFn,
    `${access.base}/accounts?balances-only=1&version=2`,
    {
      method: 'GET',
      headers: { authorization: access.authorization, accept: 'application/json' },
    },
    resolveFor(fetchFn, resolve),
  );
  if (response.status === 403) {
    throw new SimplefinError(
      'SimpleFIN no longer accepts this connection. It may have been removed on SimpleFIN Bridge: disconnect here and connect again with a new setup token.',
      'access',
    );
  }
  if (response.status === 402) {
    throw new SimplefinError(
      'SimpleFIN Bridge says the subscription needs paying. Renew it on SimpleFIN Bridge, then check again.',
      'payment',
    );
  }
  if (!response.ok) {
    throw new SimplefinError(
      `SimpleFIN could not give the balances (status ${response.status}).`,
      'answer',
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(await readText(response));
  } catch (error) {
    if (error instanceof SimplefinError) throw error;
    throw new SimplefinError('SimpleFIN answered in a way Statcat does not understand.', 'answer');
  }
  return parseAccounts(json);
}
