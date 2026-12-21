import { businessPaysStaff } from '@/lib/revenue/pay';
import Link from 'next/link';
import { can, type Principal } from '@/lib/auth/authorize';
import { logoutAction } from '@/app/login/actions';
import { redirect } from 'next/navigation';
import { CHOOSE_SHOP_PATH, sessionShops } from '@/lib/shops/current';
import { otherShops } from '@/lib/shops/shops';
import { businessToday } from '@/lib/reporting/today';
import { addDays } from '@/lib/reporting/range';
import { NavLink } from './nav-link';
import { ShopProvider } from './shop-field';
import { RailGroup } from './rail-group';
import { RailMenu } from './rail-menu';
import { businessName, shortNameOf } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';
import { clientBusiness } from '@/lib/settings/options';
import { BusinessFormatProvider } from './business-format';
import { DayWatcher } from './day-watcher';
import { BrandMark } from './brand-mark';
import { PoweredBy } from './powered-by';
import { getBankLink } from '@/lib/bank/balances';
import {
  countBillsDue,
  countOpenDrafts,
  countOverdueInvoices,
  getDayGlance,
} from '@/lib/reporting/rail';
import { RailDay } from './rail-day';

/**
 * The frame every signed-in page sits in.
 *
 * Navigation lives in a fixed rail on the left, which is what separates a
 * console from a website: the whole map is visible at all times and never
 * competes with the page's own actions for the top edge.
 *
 * Below 60rem the rail becomes a one-row header: the name, the shop, and a
 * Menu button that opens the links and the account (RailMenu). Laid out in
 * full they took a third of a phone's first screen on every page.
 */
/**
 * Written as a total map rather than a conditional, so adding a role fails to
 * compile until someone decides what it is called. The previous version asked
 * `role === 'admin'` and silently labelled the owner a Member.
 */
/** The admin pages, in the menu's order, with what each needs. */
const ADMIN_PAGES = [
  // Money in that is not a sale is bookkeeping about the business, done now
  // and then: an administrator's and the owner's.
  ['/money-in', 'money-in:write'],
  ['/periods', 'period:close'],
  ['/import', 'entries:import'],
  ['/backups', 'backups:read'],
  ['/users', 'users:read'],
  ['/reference', 'reference:edit'],
  ['/shops', 'shops:manage'],
  ['/settings', 'settings:edit'],
  ['/ai', 'claude:manage'],
] as const;

const ADMIN_LABEL: Record<string, string> = {
  '/money-in': 'Other money in',
  '/periods': 'Periods',
  '/import': 'Import',
  '/backups': 'Backups',
  '/users': 'Accounts',
  '/reference': 'Lists',
  '/shops': 'Shops',
  '/settings': 'Settings',
  '/ai': 'AI access',
};

const ROLE_LABEL: Record<Principal['role'], string> = {
  owner: 'Owner',
  admin: 'Administrator',
  member: 'Member',
};

export async function AppShell({ user, children }: { user: Principal; children: React.ReactNode }) {
  // The shop every page in the shell is showing. It is named only once there
  // is a second shop, so a single shop looks as it always has.
  // A business with no shop yet (accounts made from the command line) still
  // shows the shell, so the owner can reach the Shops page to add one; every
  // page that reads shop data asks currentShop itself and is sent away.
  const { shop, shops, everyShop } = await sessionShops();
  if (!shop && shops.length > 0) redirect(CHOOSE_SHOP_PATH);
  const business = await getBusinessSettings();
  const short = shortNameOf(business);
  const { features } = business;
  // Named once the business has a second shop, trading or retired, whether
  // or not this person works there: a retired shop's entries still say which
  // shop they were, and someone kept to one shop still sees which it is.
  const named = everyShop.length > 1;
  const tone = named && shop ? shop.tone : null;
  // Only a link when there is somewhere to go. With one shop open to this
  // person, the others retired, the tag still names the shop but asks nothing.
  const mayChange = otherShops(shops, shop, can(user, 'revenue:correct')).length > 0;
  // The tag reads "Shop Kiln Lane" aloud; on screen the dot in the shop's
  // colour says "shop", and only a retired one is labelled.
  const tagBody = shop ? (
    <>
      <span className="shop-tag-dot" aria-hidden="true" />
      <span className="visually-hidden">Shop</span>
      <span className="shop-tag-name" title={shop.name}>
        {shop.name}
      </span>
      {shop.retired ? <span className="shop-tag-retired">Retired</span> : null}
    </>
  ) : null;

  // Each link asks for the capability that guards the page it opens, rather
  // than one flag standing in for all three. Today an administrator and an
  // owner both hold all of them, so the rail is identical; asking per link is
  // what keeps it that way when one of them changes.
  const canAdminister =
    can(user, 'period:close') ||
    can(user, 'backups:read') ||
    can(user, 'users:read') ||
    can(user, 'reference:edit') ||
    can(user, 'shops:manage') ||
    can(user, 'settings:edit');

  const showPay = can(user, 'pay:read') && (await businessPaysStaff());
  // Shown once a bank is connected; Settings is where the owner starts.
  const showBank = can(user, 'bank:read') && (await getBankLink()) !== null;
  const admin = canAdminister
    ? ADMIN_PAGES.filter(([, capability]) => can(user, capability)).map(([href]) => href)
    : [];

  // What waits for someone, beside the link to where it is done: only for a
  // person who may open that page, in the shop the page is showing, and only
  // where the business has the feature switched on.
  const today = await businessToday();
  const reads = shop !== null && can(user, 'revenue:read');
  const [billsDue, invoicesOverdue, draftsOpen, glance] = await Promise.all([
    reads ? countBillsDue(shop.id, today) : 0,
    reads && features.stock ? countOverdueInvoices(shop.id, today) : 0,
    admin.includes('/ai') ? countOpenDrafts() : 0,
    // Yesterday: the last day that is over, and so the last one with its figures in.
    reads ? getDayGlance(shop.id, addDays(today, -1)) : null,
  ]);
  const adminCounts: Record<string, { n: number; says: string } | undefined> = {
    '/ai': {
      n: draftsOpen,
      says: `${draftsOpen} ${draftsOpen === 1 ? 'draft' : 'drafts'} waiting to be confirmed`,
    },
  };

  return (
    <div className="shell">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      {/* The banner landmark: the business's name, the shop, the menu and who
          is signed in are all inside a landmark, as the page's own content is
          inside its main. */}
      <header className="rail">
        {/* The business and the shop, side by side at the top: the shop's
            name sits under the business's, beside its mark, on a wide screen
            and in the phone's one-row header alike. */}
        <div className="rail-head">
          {/* Named for screen readers by the full name: on a phone that name is
              hidden and the short one shown in its place is aria-hidden, which
              left the link with no name at all. */}
          <Link href="/" className="brand" aria-label={businessName(business)}>
            <BrandMark business={business} />
            {/* The full name in the rail; the short one, if the owner set one,
                in the phone's one-row header. */}
            <span
              className="brand-name"
              data-has-short={short !== business.name ? 'true' : undefined}
            >
              {businessName(business)}
            </span>
            {short !== business.name ? (
              <span className="brand-name-short" aria-hidden="true">
                {short}
              </span>
            ) : null}
          </Link>
          {/* Which shop everything on the page belongs to, in that shop's
              colour, so it is always one tap away. It opens the page that
              changes shop, which asks for the password again; there is no
              switch here, and no link when there is no other shop to go to. */}
          {tone ? (
            <div className="shop-tag" data-tone={tone} role="region" aria-label="Current shop">
              {mayChange ? (
                <Link href="/shop" className="shop-tag-link">
                  {tagBody}
                  <span className="shop-tag-change">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m8 9 4-4 4 4 M8 15l4 4 4-4" />
                    </svg>
                    <span className="visually-hidden">Change shop</span>
                  </span>
                </Link>
              ) : (
                <div className="shop-tag-link shop-tag-static">{tagBody}</div>
              )}
            </div>
          ) : null}
        </div>

        <RailMenu>
          {glance ? <RailDay glance={glance} format={business} /> : null}

          <nav className="nav" aria-label="Main">
            <span className="rail-section">Daily</span>
            {can(user, 'revenue:read') ? (
              <NavLink href={`/days/${today}`}>Record today</NavLink>
            ) : null}
            <NavLink href="/">Days</NavLink>

            {/* A feature the business switched off in Settings has no link,
                and its pages answer 404 (lib/features.ts). */}
            {/* Bills are in every business, so Trade always has a link. */}
            <span className="rail-section">Trade</span>
            {features.stock ? <NavLink href="/stock">Stock</NavLink> : null}
            {features.packs ? <NavLink href="/deliveries">Deliveries</NavLink> : null}
            {features.stock ? (
              <NavLink
                href="/invoices"
                count={{
                  n: invoicesOverdue,
                  says: `${invoicesOverdue} ${invoicesOverdue === 1 ? 'invoice' : 'invoices'} overdue`,
                }}
              >
                Invoices
              </NavLink>
            ) : null}
            <NavLink
              href="/bills"
              count={{
                n: billsDue,
                says: `${billsDue} ${billsDue === 1 ? 'bill' : 'bills'} late or due this week`,
              }}
            >
              Bills
            </NavLink>
            {features.credit ? <NavLink href="/deferred">Credit</NavLink> : null}
            {features.loans && can(user, 'loans:manage') ? (
              <NavLink href="/loans">Loans</NavLink>
            ) : null}

            <span className="rail-section">Analysis</span>
            <NavLink href="/reports">Reports</NavLink>
            {/* Figures at cost are the owner's. */}
            {can(user, 'cost:read') ? <NavLink href="/profit">Profit and loss</NavLink> : null}
            <NavLink href="/expenses">Expenses</NavLink>
            {/* Who was paid what is the owner's, and only a business that
                records staff pay has the page. */}
            {showPay ? <NavLink href="/pay">Pay</NavLink> : null}
            {showBank ? <NavLink href="/bank">Bank</NavLink> : null}
            <NavLink href="/search">Search</NavLink>
            <NavLink href="/corrections">Corrections</NavLink>

            {admin.length > 0 ? (
              <RailGroup
                label="Admin"
                hrefs={admin}
                waiting={admin.reduce((sum, href) => sum + (adminCounts[href]?.n ?? 0), 0)}
              >
                {admin.map((href) => (
                  <NavLink key={href} href={href} count={adminCounts[href]}>
                    {ADMIN_LABEL[href]}
                  </NavLink>
                ))}
              </RailGroup>
            ) : null}
          </nav>

          <div className="rail-foot">
            <div className="whoami">
              <span className="whoami-name">{user.displayName ?? user.email}</span>
              {/* Worth showing: an administrator can edit closed periods and run
                imports, and an owner can also administer accounts. Both should
                know which hat they are wearing. */}
              {/* On the role's line, so the rail foot keeps its height and Sign
                  out stays in view on a short screen. */}
              <span className="whoami-role">
                {ROLE_LABEL[user.role]} ·{' '}
                <Link href="/account/security" className="whoami-security">
                  Sign-in security
                </Link>
              </span>
            </div>
            <form action={logoutAction}>
              <button type="submit" className="ghost rail-sign-out">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4 M10 16l-4-4 4-4 M6 12h10" />
                </svg>
                Sign out
              </button>
            </form>
            <PoweredBy />
          </div>
        </RailMenu>
      </header>

      <div className="main" id="main-content" tabIndex={-1}>
        {/* A thin line in the shop's colour along the top of the screen, for
            narrow screens, where the navigation and the shop scroll away. */}
        {tone ? <div className="shop-stripe" data-tone={tone} aria-hidden="true" /> : null}
        <DayWatcher timeZone={business.timezone} dayEndsHour={business.dayEndsHour} />
        <BusinessFormatProvider business={clientBusiness(business)}>
          {shop ? (
            <ShopProvider shopId={shop.id} shopName={named ? shop.name : null}>
              {children}
            </ShopProvider>
          ) : (
            children
          )}
        </BusinessFormatProvider>
      </div>
    </div>
  );
}
