import Link from 'next/link';
import { redirect } from 'next/navigation';
import { logoutAction } from '@/app/login/actions';
import { requireUser } from '@/lib/auth/current';
import { sessionShops } from '@/lib/shops/current';
import { ChangeShopForm } from './change-shop-form';
import { can } from '@/lib/auth/authorize';
import { choosableShops, otherShops, tradingShops } from '@/lib/shops/shops';
import { asksForShop, SIGN_IN_SHOP_PATH } from '@/lib/shops/sign-in';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Change shop' };

/**
 * Where the shop is changed, and where a session that has none is sent.
 *
 * A page of its own, outside the shell, rather than a control on every page:
 * moving to the other shop happens when someone walks between them, a few
 * times a week, and should take a moment's thought each time.
 */
export default async function ShopPage() {
  const user = await requireUser('/shop');
  const { shop, shops: all, everyShop } = await sessionShops();
  // Retired shops are offered to those who may correct their entries, after
  // the trading ones, so their books can still be looked over and fixed.
  // No shop at all yet, as after accounts were made from the command line:
  // the owner is sent to add one, everyone else is told who can.
  if (everyShop.length === 0) {
    if (can(user, 'shops:manage')) redirect('/shops');
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>No shop yet</h1>
          <p className="muted">
            The business has no shop to record in yet. Ask the owner to add one on the Shops page,
            then reload this page.
          </p>
          <div className="auth-foot">
            <form action={logoutAction}>
              <button type="submit" className="ghost">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </main>
    );
  }
  // A session that has not said where it is, with a choice to make: asked on
  // the sign-in shop step, which needs no password because it finishes a
  // sign-in rather than moving a session that is already somewhere.
  if (!shop && asksForShop(tradingShops(all))) redirect(SIGN_IN_SHOP_PATH);
  const mayOpenRetired = can(user, 'revenue:correct');
  const shops = choosableShops(all, mayOpenRetired);
  // The business has shops, but none this person works at, or only retired
  // ones they may not open (migration 0018).
  if (shops.length === 0) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>No shop to work in</h1>
          <p className="muted">
            Your account is not set up to work at any of the business&rsquo;s shops yet. Ask the
            owner to add the shops you work at to your account, then sign in again.
          </p>
          <div className="auth-foot">
            <form action={logoutAction}>
              <button type="submit" className="ghost">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </main>
    );
  }
  // Nowhere else to go: nothing to ask.
  if (shop && otherShops(all, shop, mayOpenRetired).length === 0) redirect('/');

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>{shop ? 'Change shop' : 'Choose your shop'}</h1>
        <p className="muted">
          {shop
            ? shop.retired
              ? `You are looking over ${shop.name}, which is retired: its entries can be corrected, but nothing new can be recorded there.`
              : `You are working in ${shop.name}. Everything you record goes to that shop until you change it here.`
            : 'Say which shop you are at before recording anything.'}
        </p>
        <ChangeShopForm shops={shops} current={shop} />
        <div className="auth-foot">
          {shop ? <Link href="/">Stay in {shop.name}</Link> : null}
          <form action={logoutAction}>
            <button type="submit" className="ghost">
              Sign out
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
