import { safeRedirectPath } from '@/lib/auth/redirect';
import { shopAccessFor, worksIn } from './access';
import { listShops, startSessionIn, tradingShops, type Shop } from './shops';

/**
 * Choosing the shop at sign-in, after the password.
 *
 * The sign-in form asks only who someone is. Which shop they are at is asked
 * next, on a page of its own, and offers only the trading shops their account
 * works in (migration 0018): nobody who has not signed in learns the shops'
 * names, and nobody is shown a shop they would be refused. With one shop to
 * choose from there is nothing to ask, and the step is skipped (pickShop in
 * lib/shops/shops.ts puts the session in it).
 */

/** Where a sign-in goes to say which shop it is at. */
export const SIGN_IN_SHOP_PATH = '/login/shop';

/**
 * The shop step opens before the gates that send an account to change its
 * password or set up two-step sign-in (requireUser): those pages open inside
 * a shop, so a session with none would be sent back and forth between them.
 */
export const PAST_THE_GATES = { skipPasswordGate: true, skipTwoStepGate: true } as const;

/** The shops an account may start a session in: trading, and theirs. */
export async function signInShops(userId: string): Promise<Shop[]> {
  const [shops, access] = await Promise.all([listShops(), shopAccessFor(userId)]);
  return tradingShops(shops).filter((shop) => worksIn(access, shop.id));
}

/** Whether a sign-in by this account is asked which shop it is at. */
export function asksForShop(shops: readonly Shop[]): boolean {
  return shops.length > 1;
}

/**
 * Where a sign-in that has just opened a session goes: on to `next`, or first
 * to say which shop it is at.
 *
 * With one shop to work at, the session is put in it here, so the session
 * row names its shop as it did when the form asked. An account with no
 * trading shop goes on too, and the first page that needs a shop sends it to
 * the change-shop page, which explains.
 */
export async function afterSignIn(userId: string, token: string, next: string): Promise<string> {
  const target = safeRedirectPath(next);
  const shops = await signInShops(userId);
  if (!asksForShop(shops)) {
    if (shops[0]) await startSessionIn(token, userId, shops[0].id);
    return target;
  }
  return target === '/'
    ? SIGN_IN_SHOP_PATH
    : `${SIGN_IN_SHOP_PATH}?next=${encodeURIComponent(target)}`;
}
