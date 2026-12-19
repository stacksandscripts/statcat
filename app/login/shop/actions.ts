'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requireUser } from '@/lib/auth/current';
import { safeRedirectPath } from '@/lib/auth/redirect';
import { loginFailureMessage } from '@/lib/auth/login-messages';
import { SESSION_COOKIE } from '@/lib/auth/session';
import {
  listShops,
  requestedShop,
  sessionShopChoice,
  startSessionIn,
  tradingShops,
} from '@/lib/shops/shops';
import { PAST_THE_GATES, signInShops, SIGN_IN_SHOP_PATH } from '@/lib/shops/sign-in';

export interface ChooseShopState {
  readonly error?: string;
}

/**
 * Says which shop a session that has just signed in is at.
 *
 * No password: it was given a moment ago, on the sign-in form, and this only
 * finishes that sign-in. Only a session that has not chosen yet may: once in
 * a shop, a session moves only from the change-shop page, which asks for the
 * password again.
 */
export async function chooseShopAction(
  _prev: ChooseShopState,
  formData: FormData,
): Promise<ChooseShopState> {
  await assertSameOrigin();
  const user = await requireUser(SIGN_IN_SHOP_PATH, PAST_THE_GATES);
  const next = safeRedirectPath(String(formData.get('next') ?? '/'));

  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const choice = await sessionShopChoice(token);
  // Chosen already, in another tab: nothing to change here.
  if (!token || (choice && choice.shopId !== null)) redirect(next);

  const shops = await signInShops(user.id);
  // One shop or none: nothing to ask (pickShop puts the session in the one).
  if (shops.length <= 1) redirect(next);
  const shop = requestedShop(shops, formData.get('shop'));
  if (!shop) {
    // A trading shop this account does not work at: a page left open while
    // the owner took it away, or a form altered to name it. Retired shops are
    // never offered here; they are opened from the change-shop page.
    const named = requestedShop(tradingShops(await listShops()), formData.get('shop'));
    return named
      ? { error: loginFailureMessage({ ok: false, reason: 'shop_not_assigned' }, named.name) }
      : { error: 'Choose the shop you are at.' };
  }

  await startSessionIn(token, user.id, shop.id);
  redirect(next);
}
