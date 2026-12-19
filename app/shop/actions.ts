'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta, requireUser } from '@/lib/auth/current';
import { endSession, login } from '@/lib/auth/service';
import { loginFailureMessage } from '@/lib/auth/login-messages';
import { SESSION_ABSOLUTE_MS, SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth/session';
import { sessionShops } from '@/lib/shops/current';
import { choosableShops, requestedShop } from '@/lib/shops/shops';
import { can } from '@/lib/auth/authorize';

export interface ChangeShopState {
  readonly error?: string;
}

/**
 * Changes shop by signing in again, into the shop chosen.
 *
 * Asking for the password is the point: changing shop should be a deliberate
 * step someone takes when they move between shops, not a tap made in passing.
 * Going through login means a wrong password counts towards the same lockout
 * as the sign-in form, so this page cannot be used to guess a password from
 * a phone left signed in. The old session ends and the new one replaces it.
 */
export async function changeShopAction(
  _prev: ChangeShopState,
  formData: FormData,
): Promise<ChangeShopState> {
  await assertSameOrigin();
  const user = await requireUser('/shop');

  const { shop: current, shops, everyShop } = await sessionShops();
  // A shop of the business this account does not work at: a page left open
  // while the owner took it away. Said plainly, because with one shop left the
  // choice below would fall to the shop already in use, and the form would go
  // home as if the change had worked.
  const named = requestedShop(everyShop, formData.get('shop'));
  if (everyShop.length > 1 && named && !shops.some((shop) => shop.id === named.id)) {
    return { error: loginFailureMessage({ ok: false, reason: 'shop_not_assigned' }, named.name) };
  }
  const shop = requestedShop(
    choosableShops(shops, can(user, 'revenue:correct')),
    formData.get('shop'),
  );
  if (!shop) {
    return { error: 'Choose the shop you are at.' };
  }
  if (shop.id === current?.id) redirect('/');

  const password = String(formData.get('password') ?? '');
  // No password longer than 256 can be set; see the sign-in action.
  if (!password || password.length > 256) {
    return { error: 'Your password is incorrect.' };
  }

  // This session already proved the account's second step, if it has one
  // (a session that had not is no session: lib/auth/service.ts), so the code
  // is not asked for again to change shop.
  const result = await login(user.email, password, await requestMeta(), shop.id, {
    secondStepProvedFor: user.id,
  });
  if (!result.ok) {
    return {
      error:
        result.reason === 'invalid_credentials'
          ? 'Your password is incorrect.'
          : loginFailureMessage(result, shop.name),
    };
  }

  const store = await cookies();
  await endSession(store.get(SESSION_COOKIE)?.value, 'changed shop');
  store.set(SESSION_COOKIE, result.token, {
    ...sessionCookieOptions,
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  });
  redirect('/');
}
