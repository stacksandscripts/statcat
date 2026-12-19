import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { logoutAction } from '@/app/login/actions';
import { requireUser } from '@/lib/auth/current';
import { safeRedirectPath } from '@/lib/auth/redirect';
import { SESSION_COOKIE } from '@/lib/auth/session';
import { getBusinessSettings } from '@/lib/settings/business';
import { sessionShopChoice } from '@/lib/shops/shops';
import { asksForShop, PAST_THE_GATES, signInShops, SIGN_IN_SHOP_PATH } from '@/lib/shops/sign-in';
import { PoweredBy } from '@/components/powered-by';
import { SignInSign } from '@/components/sign-in-sign';
import { SignInShopForm } from './shop-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Choose your shop' };

/**
 * The second half of signing in, for an account that works at more than one
 * shop: which one it is at today. Only that account's trading shops are
 * offered (lib/shops/sign-in.ts). With one there is nothing to ask, and a
 * session that has already chosen goes on.
 */
export default async function SignInShopPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next: requested } = await searchParams;
  const next = safeRedirectPath(requested);
  // Before the password and two-step gates: the pages they send people to
  // open inside a shop, so the shop is asked first, as it was when the
  // sign-in form asked it.
  const user = await requireUser(
    next === '/' ? SIGN_IN_SHOP_PATH : `${SIGN_IN_SHOP_PATH}?next=${encodeURIComponent(next)}`,
    PAST_THE_GATES,
  );
  const choice = await sessionShopChoice((await cookies()).get(SESSION_COOKIE)?.value);
  if (choice && choice.shopId !== null) redirect(next);
  const shops = await signInShops(user.id);
  if (!asksForShop(shops)) redirect(next);
  const business = await getBusinessSettings();

  return (
    <main className="signin">
      <SignInSign business={business} />

      <section className="signin-panel" aria-labelledby="signin-title">
        <div className="signin-form">
          <h2 id="signin-title">Choose your shop</h2>
          <p className="signin-lede">
            Signed in as <strong>{user.email}</strong>. Everything you record goes to the shop you
            choose.
          </p>
          <SignInShopForm next={next} shops={shops} />
          <form action={logoutAction} className="signin-aside signin-switch">
            <button type="submit" className="ghost">
              Not you? Sign out
            </button>
          </form>
        </div>
        <PoweredBy />
      </section>
    </main>
  );
}
