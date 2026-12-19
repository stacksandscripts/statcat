import { businessName, PRODUCT_NAME } from '@/lib/branding';
import type { BusinessSettings } from '@/lib/settings/options';
import { todayIn } from '@/lib/reporting/today';
import { BrandMark } from '@/components/brand-mark';
import { SignInLogo } from '@/components/sign-in-logo';

/** "Friday 27 November", in the business's language and on its clock. */
function longDate(at: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(at);
}

/**
 * The shop's sign, beside the sign-in form and the shop step after it: its
 * name, set large, and the trading day it is opening on. Everything here comes
 * from the business settings.
 */
export function SignInSign({ business }: { business: BusinessSettings }) {
  const name = businessName(business);
  const now = new Date();
  return (
    <section className="signin-sign signin-sign-logo" aria-labelledby="signin-name">
      <span
        className="signin-watermark"
        data-initial={Array.from(name.trim())[0]?.toUpperCase() ?? ''}
        aria-hidden="true"
      />
      <SignInLogo />
      <div className="signin-sign-body">
        {/* Statcat's logo leads; the business's own logo, if uploaded, sits
            by its name. Its initial would only repeat the name. */}
        {business.logoId !== null ? <BrandMark business={business} size="auth" /> : null}
        <p className="signin-date">
          <time dateTime={todayIn(business.timezone, now)}>
            {longDate(now, business.locale, business.timezone)}
          </time>
        </p>
        {/* Until the business is named its name is Statcat's, which the logo
            above already says: kept for screen readers, not shown twice. */}
        <h1 id="signin-name" className={name === PRODUCT_NAME ? 'visually-hidden' : 'signin-name'}>
          {name}
        </h1>
        <p className="signin-tagline">Takings, spending and stock, kept in one set of books.</p>
      </div>
    </section>
  );
}
