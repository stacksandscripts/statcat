import { getPool } from '@/lib/db/client';
import { hashSessionToken } from '@/lib/auth/session';

/**
 * The shops, and which one a session is working in.
 *
 * The owner works in every shop. Anyone else works in the shops the owner
 * gives them, or in all of them (lib/shops/access.ts, migration 0018), with
 * the role they already hold. Which of those shops a session is working in is
 * chosen at sign in and kept on the session row, and the database refuses a
 * session in a shop its account does not work in (SC051). Changing it later means entering the
 * password again on the change-shop page: a shop is never one tap away, because
 * an entry made in the wrong shop looks right everywhere it appears.
 */

export interface Shop {
  readonly id: number;
  readonly name: string;
  /** Its colour, 1 to SHOP_TONES (lib/shops/tone.ts). */
  readonly tone: number;
  /**
   * Retired shops keep their history, which an administrator or the owner can
   * still open and correct, but take no new entries (SC027).
   */
  readonly retired: boolean;
}

/** Every shop, trading or retired, in the order they were added. */
export async function listShops(): Promise<Shop[]> {
  const { rows } = await getPool().query<{
    id: number;
    name: string;
    tone: number;
    retired: boolean;
  }>(
    `SELECT id::int AS id, name, tone::int AS tone, retired_at IS NOT NULL AS retired
       FROM shops ORDER BY id`,
  );
  return rows;
}

/** The shops still trading: the ones anyone can sign in to and record in. */
export function tradingShops(shops: readonly Shop[]): Shop[] {
  return shops.filter((shop) => !shop.retired);
}

/**
 * The shops a person may choose to work in. Everyone may choose a trading
 * shop. A retired one is offered only to those who may correct entries, so
 * they can look back over its books and fix them.
 */
export function choosableShops(shops: readonly Shop[], mayOpenRetired: boolean): Shop[] {
  const trading = tradingShops(shops);
  return mayOpenRetired ? [...trading, ...shops.filter((shop) => shop.retired)] : trading;
}

/**
 * The shops a person could move to from the one they are working in.
 *
 * Empty means there is nothing to ask: with a single shop open to them, the
 * change-shop link is left out of the shell and the change-shop page sends
 * them home.
 */
export function otherShops(
  shops: readonly Shop[],
  current: Shop | null,
  mayOpenRetired: boolean,
): Shop[] {
  return choosableShops(shops, mayOpenRetired).filter((shop) => shop.id !== current?.id);
}

/**
 * The shop a session works in: the one it chose, while that shop exists.
 *
 * Null when there is more than one trading shop and the session has not
 * chosen one that exists. That session is asked to choose rather than given
 * the first shop: falling back quietly is how a day at one shop gets recorded
 * at the other. With a single trading shop there is nothing to choose.
 *
 * A retired shop is kept only while the session chose it, which only someone
 * allowed to open one can do; retiring a shop clears the sessions in it.
 *
 * Null too when the business has no shop yet (an install whose accounts were
 * made from the command line): the change-shop page sends the owner to add
 * one, and tells everyone else to ask them.
 */
export function pickShop(shops: readonly Shop[], chosenId: number | null): Shop | null {
  const chosen = shops.find((shop) => shop.id === chosenId);
  if (chosen) return chosen;
  const trading = tradingShops(shops);
  return trading.length === 1 ? trading[0]! : null;
}

/** The shop the session holding this cookie token chose, or null. */
export async function chosenShopId(token: string | undefined): Promise<number | null> {
  return (await sessionShopChoice(token))?.shopId ?? null;
}

/**
 * The account behind this cookie token's session, and the shop it chose, or
 * null without a live session.
 */
export async function sessionShopChoice(
  token: string | undefined,
): Promise<{ userId: string; shopId: number | null } | null> {
  if (!token) return null;
  const { rows } = await getPool().query<{ user_id: string; shop_id: number | null }>(
    `SELECT user_id, shop_id FROM sessions
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashSessionToken(token)],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, shopId: row.shop_id } : null;
}

/**
 * Puts a session that has not chosen a shop in this one. False when the
 * session has already chosen, or has ended: a chosen shop is changed only on
 * the change-shop page, with the password. The database still refuses a shop
 * the account does not work at (SC051).
 */
export async function startSessionIn(
  token: string,
  userId: string,
  shopId: number,
): Promise<boolean> {
  const { rowCount } = await getPool().query(
    `UPDATE sessions SET shop_id = $3
      WHERE token_hash = $1 AND user_id = $2 AND shop_id IS NULL
        AND revoked_at IS NULL AND expires_at > now()`,
    [hashSessionToken(token), userId, shopId],
  );
  return rowCount === 1;
}

/**
 * The shop a sign-in or a change of shop asked for, if it is one of these.
 * With a single shop to choose from the answer is that shop whatever was
 * sent, since there is no choice to get wrong.
 */
export function requestedShop(
  shops: readonly Shop[],
  submitted: FormDataEntryValue | null,
): Shop | null {
  if (shops.length === 1) return shops[0] ?? null;
  if (typeof submitted !== 'string' || !/^[1-9][0-9]{0,9}$/.test(submitted)) return null;
  return shops.find((shop) => shop.id === Number(submitted)) ?? null;
}
