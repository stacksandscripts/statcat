import type { PoolClient } from 'pg';
import type { Principal } from '@/lib/auth/authorize';
import { getPool } from '@/lib/db/client';
import { withActor } from '@/lib/db/tx';
import { bankLinkKey, seal, unseal } from './seal';
import {
  claimAccessUrl,
  clean,
  fetchAccounts,
  SimplefinError,
  type BankAccountReading,
  type Fetch,
} from './simplefin';

/**
 * Bank balances read through SimpleFIN Bridge (migration 0035).
 *
 * The owner's alone (bank:read). The database refuses anyone else (SC074) and
 * keeps the records honest (SC075). Nothing in the books reads from here: a
 * failed check leaves the last figures and says what went wrong.
 */

/** SimpleFIN Bridge asks for no more than about one check an hour. */
export const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Older than this, the page checks again on its own when the owner opens it. */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export class BankError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BankError';
  }
}

const NOT_SET_UP =
  'Bank balances are not set up on this machine: BANK_LINK_KEY is missing from .env. See “Bank balances” in the runbook.';

export interface BankLink {
  readonly id: number;
  readonly connectedAt: Date;
  readonly checkedAt: Date | null;
  readonly checkError: string | null;
  readonly version: number;
}

export interface BankAccount {
  readonly id: number;
  readonly institution: string | null;
  readonly name: string;
  readonly currency: string;
  readonly balanceCents: number | null;
  readonly availableCents: number | null;
  readonly balanceAt: Date | null;
  readonly readError: string | null;
  readonly hidden: boolean;
  /** The shop whose money it holds, or null for every shop. */
  readonly shopId: number | null;
  readonly version: number;
}

/**
 * How old the last check is: `stale` asks the page to check again on its own,
 * `recent` means a check now would be too soon.
 */
export function checkFreshness(
  link: Pick<BankLink, 'checkedAt'>,
  now: number = Date.now(),
): { readonly stale: boolean; readonly recent: boolean } {
  if (!link.checkedAt) return { stale: true, recent: false };
  const age = now - link.checkedAt.getTime();
  return { stale: age > STALE_AFTER_MS, recent: age < CHECK_INTERVAL_MS };
}

/** Whether this machine can keep a bank connection at all. */
export function bankSetUp(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return bankLinkKey(env) !== null;
  } catch {
    return false;
  }
}

function key(): Buffer {
  const found = bankLinkKey();
  if (!found) throw new BankError(NOT_SET_UP);
  return found;
}

function refused(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'SC074') throw new BankError('Only the owner can see or change bank balances.');
  if (code === 'SC075') throw new BankError('That bank connection has ended. Reload the page.');
  if (code === '23505') {
    throw new BankError('A bank connection is already open. Reload the page.');
  }
  throw error;
}

export async function getBankLink(): Promise<BankLink | null> {
  const { rows } = await getPool().query<BankLink>(
    `SELECT id, connected_at AS "connectedAt", checked_at AS "checkedAt",
            check_error AS "checkError", version
       FROM bank_links WHERE ended_at IS NULL`,
  );
  return rows[0] ?? null;
}

/** The open connection's accounts, by bank and then by name. */
export async function listBankAccounts(linkId: number): Promise<BankAccount[]> {
  const { rows } = await getPool().query<BankAccount>(
    `SELECT id, institution, name, currency, balance_cents AS "balanceCents",
            available_cents AS "availableCents", balance_at AS "balanceAt",
            read_error AS "readError", hidden, shop_id::int AS "shopId", version
       FROM bank_accounts WHERE link_id = $1
      ORDER BY institution NULLS LAST, lower(name), id`,
    [linkId],
  );
  return rows;
}

/**
 * What the page adds up: the shown accounts in the business's currency whose
 * figure could be read. Accounts in another currency are listed but not
 * added in, since adding them would need a rate Statcat does not have.
 */
export function bankTotal(
  accounts: readonly BankAccount[],
  currency: string,
): { readonly cents: number; readonly counted: number; readonly otherCurrency: number } {
  let cents = 0;
  let counted = 0;
  let otherCurrency = 0;
  for (const each of accounts) {
    if (each.hidden || each.balanceCents === null) continue;
    if (each.currency !== currency) {
      otherCurrency += 1;
      continue;
    }
    cents += each.balanceCents;
    counted += 1;
  }
  return { cents, counted, otherCurrency };
}

export interface ShopBankTotal {
  /** The shop, or null for the accounts every shop shares. */
  readonly shopId: number | null;
  readonly cents: number;
  readonly accounts: number;
}

/**
 * The shown accounts in the business's currency, added up by the shop they
 * belong to, with the accounts every shop shares as their own line. A shop
 * with no account of its own is left out; the shared line is there only when
 * some account is shared.
 */
export function bankTotalsByShop(
  accounts: readonly BankAccount[],
  currency: string,
): ShopBankTotal[] {
  const totals = new Map<number | null, { cents: number; accounts: number }>();
  for (const each of accounts) {
    if (each.hidden || each.balanceCents === null || each.currency !== currency) continue;
    const found = totals.get(each.shopId) ?? { cents: 0, accounts: 0 };
    found.cents += each.balanceCents;
    found.accounts += 1;
    totals.set(each.shopId, found);
  }
  return [...totals.entries()].map(([shopId, total]) => ({ shopId, ...total }));
}

/**
 * Connects with a setup token from SimpleFIN Bridge, then reads the balances
 * once. The token is claimed before anything is stored, and works only once.
 */
export async function connectBank(
  principal: Principal,
  token: string,
  fetchFn: Fetch = fetch,
): Promise<void> {
  const sealingKey = key();
  if (await getBankLink()) {
    throw new BankError('A bank connection is already open. Disconnect it first to use another.');
  }
  const access = await claimAccessUrl(token, fetchFn);
  try {
    await withActor(principal, (client) =>
      client.query(`INSERT INTO bank_links (access_sealed, connected_by) VALUES ($1, $2)`, [
        seal(access, sealingKey),
        principal.id,
      ]),
    );
  } catch (error) {
    refused(error);
  }
  await checkBalances(principal, fetchFn, { force: true });
}

export type CheckOutcome = 'checked' | 'failed' | 'too_soon' | 'not_connected';

/**
 * Asks SimpleFIN for every balance and keeps what came back. At most once
 * an hour unless forced (a new connection). A failure is kept on the
 * connection, with the last figures left as they were.
 */
export async function checkBalances(
  principal: Principal,
  fetchFn: Fetch = fetch,
  { force = false }: { readonly force?: boolean } = {},
): Promise<CheckOutcome> {
  const sealingKey = key();
  const link = await getBankLink();
  if (!link) return 'not_connected';
  if (!force && link.checkedAt && Date.now() - link.checkedAt.getTime() < CHECK_INTERVAL_MS) {
    return 'too_soon';
  }

  let sealed: string | null;
  try {
    sealed = await withActor(principal, async (client) => {
      const { rows } = await client.query<{ sealed: string | null }>(
        'SELECT bank_link_access($1) AS sealed',
        [link.id],
      );
      return rows[0]?.sealed ?? null;
    });
  } catch (error) {
    refused(error);
  }
  if (sealed === null) return 'not_connected';

  const access = unseal(sealed, sealingKey);
  let readings: readonly BankAccountReading[] = [];
  let problem: string | null;
  if (access === null) {
    problem =
      'This connection was saved with a different BANK_LINK_KEY, so it cannot be read. Disconnect and connect again with a new setup token.';
  } else {
    try {
      const answer = await fetchAccounts(access, fetchFn);
      readings = answer.accounts;
      problem = answer.problems.length > 0 ? answer.problems.join(' ') : null;
    } catch (error) {
      if (!(error instanceof SimplefinError)) throw error;
      problem = error.message;
    }
  }

  try {
    await withActor(principal, async (client) => {
      for (const reading of readings) await keepReading(client, link.id, reading, principal);
      await client.query(
        `UPDATE bank_links SET checked_at = now(), check_error = $2
          WHERE id = $1 AND ended_at IS NULL`,
        [link.id, clean(problem ?? undefined, 500)],
      );
    });
  } catch (error) {
    refused(error);
  }
  return problem !== null && readings.length === 0 ? 'failed' : 'checked';
}

async function keepReading(
  client: PoolClient,
  linkId: number,
  reading: BankAccountReading,
  principal: Principal,
): Promise<void> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO bank_accounts
       (link_id, remote_id, institution, name, currency, balance_cents, available_cents,
        balance_at, read_error, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (link_id, remote_id) DO UPDATE SET
       institution = EXCLUDED.institution, name = EXCLUDED.name, currency = EXCLUDED.currency,
       balance_cents = EXCLUDED.balance_cents, available_cents = EXCLUDED.available_cents,
       balance_at = EXCLUDED.balance_at, read_error = EXCLUDED.read_error,
       updated_by = EXCLUDED.updated_by
     RETURNING id`,
    [
      linkId,
      reading.remoteId,
      reading.institution,
      reading.name,
      reading.currency,
      reading.balanceCents,
      reading.availableCents,
      reading.balanceAt,
      reading.readError,
      principal.id,
    ],
  );
  if (reading.balanceCents === null) return;
  // A new history row only when the figure or its date moved.
  await client.query(
    `INSERT INTO bank_balances (account_id, balance_cents, available_cents, balance_at)
     SELECT $1, $2, $3, $4
      WHERE NOT EXISTS (
        SELECT 1 FROM (
          SELECT balance_cents, available_cents, balance_at FROM bank_balances
           WHERE account_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT 1
        ) last
         WHERE last.balance_cents = $2 AND last.available_cents IS NOT DISTINCT FROM $3
           AND last.balance_at = $4
      )`,
    [rows[0]!.id, reading.balanceCents, reading.availableCents, reading.balanceAt],
  );
}

/** Hides an account from the page's total, or shows it again. */
export async function setAccountHidden(
  principal: Principal,
  accountId: number,
  hidden: boolean,
): Promise<void> {
  try {
    await withActor(principal, (client) =>
      client.query(
        `UPDATE bank_accounts SET hidden = $2, updated_by = $3
          WHERE id = $1 AND link_id = (SELECT id FROM bank_links WHERE ended_at IS NULL)`,
        [accountId, hidden, principal.id],
      ),
    );
  } catch (error) {
    refused(error);
  }
}

/**
 * Says which shop's money an account holds, or null for every shop. A
 * retired shop is refused (SC027); an account already in one may stay there.
 */
export async function setAccountShop(
  principal: Principal,
  accountId: number,
  version: number,
  shopId: number | null,
): Promise<void> {
  try {
    const { rowCount } = await withActor(principal, (client) =>
      client.query(
        `UPDATE bank_accounts SET shop_id = $3, updated_by = $4
          WHERE id = $1 AND version = $2
            AND link_id = (SELECT id FROM bank_links WHERE ended_at IS NULL)`,
        [accountId, version, shopId, principal.id],
      ),
    );
    if (rowCount === 0) {
      throw new BankError('That account changed while the page was open. Reload and try again.');
    }
  } catch (error) {
    if (error instanceof BankError) throw error;
    const code = (error as { code?: string })?.code;
    if (code === 'SC027')
      throw new BankError('That shop is retired, so no account can be given to it.');
    if (code === '23503') throw new BankError('That shop does not exist. Reload the page.');
    refused(error);
  }
}

/**
 * Ends the connection. Its accounts and their history stay, and Statcat
 * never asks SimpleFIN again with it. Revoking it on SimpleFIN Bridge is the
 * owner's step there.
 */
export async function disconnectBank(principal: Principal, linkId: number): Promise<void> {
  try {
    const { rowCount } = await withActor(principal, (client) =>
      client.query(
        `UPDATE bank_links SET ended_at = now(), ended_by = $2 WHERE id = $1 AND ended_at IS NULL`,
        [linkId, principal.id],
      ),
    );
    if (rowCount === 0)
      throw new BankError('That bank connection has already ended. Reload the page.');
  } catch (error) {
    if (error instanceof BankError) throw error;
    refused(error);
  }
}
