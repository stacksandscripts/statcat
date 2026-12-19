import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from '@/lib/auth/session';
import { SHOP_FIELD, shopMismatch } from './field';
import { shopAccessFor, worksIn } from './access';
import { listShops, pickShop, sessionShopChoice, type Shop } from './shops';

export interface SessionShops {
  /** The shop this session works in, or null until it chooses one. */
  readonly shop: Shop | null;
  /** The shops this account works in, trading or retired, in the order added. */
  readonly shops: Shop[];
  /**
   * Every shop of the business, whoever works there. For naming a shop, and
   * for where stock may be sent: never for choosing where to work.
   */
  readonly everyShop: Shop[];
}

/**
 * The shop the current request works in, or null when the session has not
 * chosen one (see pickShop), with the shops its account works in.
 *
 * Cached per request: the shell and the page both ask, and the answer cannot
 * change halfway through a render.
 */
export const sessionShops = cache(async (): Promise<SessionShops> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const [everyShop, choice] = await Promise.all([listShops(), sessionShopChoice(token)]);
  const access = choice ? await shopAccessFor(choice.userId) : null;
  const shops = everyShop.filter((shop) => worksIn(access, shop.id));
  return { shop: pickShop(shops, choice?.shopId ?? null), shops, everyShop };
});

/** Where a session that has not chosen a shop is sent to choose one. */
export const CHOOSE_SHOP_PATH = '/shop';

/**
 * The shop the current request works in.
 *
 * Every page and route handler that reads shop data asks here, so there is one
 * answer per request. A session without a shop is sent to choose one before
 * anything is shown, so nothing is ever read or exported from a shop nobody
 * picked. Must not be called inside a try block: the redirect is thrown.
 */
export async function currentShops(): Promise<{ shop: Shop } & Omit<SessionShops, 'shop'>> {
  const { shop, shops, everyShop } = await sessionShops();
  if (!shop) redirect(CHOOSE_SHOP_PATH);
  return { shop, shops, everyShop };
}

export async function currentShop(): Promise<Shop> {
  return (await currentShops()).shop;
}

/**
 * For actions: the shop to write to, or the sentence to show instead.
 *
 * Answers rather than redirecting when the session has no shop, because the
 * actions call it inside their own error handling.
 */
export async function shopForForm(
  formData: FormData,
): Promise<{ ok: true; shop: Shop } | { ok: false; error: string }> {
  const { shop, shops, everyShop } = await sessionShops();
  if (!shop) {
    return {
      ok: false,
      error:
        'No shop is chosen, so nothing was saved. Reload the page and choose the shop you are at.',
    };
  }
  const error = shopMismatch(formData.get(SHOP_FIELD), shop, everyShop, shops);
  return error ? { ok: false, error } : { ok: true, shop };
}
