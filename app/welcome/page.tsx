import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth/current';
import { PRODUCT_LOGO, PRODUCT_NAME } from '@/lib/branding';
import { isSetupNeeded } from '@/lib/setup/first-run';
import { getBusinessSettings } from '@/lib/settings/business';
import { CURRENCIES } from '@/lib/settings/options';
import { WelcomeForm } from './welcome-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Set up' };

/**
 * First-run setup: the only page an install with no accounts shows.
 *
 * Opens with the one-time setup code from `npm run setup -- code`, so nobody
 * else on the network can claim the business first, then asks for the
 * business, the owner's account, the shops and the starting categories, and
 * saves them all at once (lib/setup/first-run.ts). Once any account exists it
 * is closed for good and sends to sign in.
 */
export default async function WelcomePage() {
  if (await currentUser()) redirect('/');
  if (!(await isSetupNeeded())) redirect('/login');
  // Nothing saved yet, so these are the install's defaults: the product's
  // name, dollars and the install's APP_TIMEZONE.
  const defaults = await getBusinessSettings();
  const zones = Intl.supportedValuesOf('timeZone');
  const timezones = zones.includes(defaults.timezone) ? zones : [defaults.timezone, ...zones];

  return (
    <main className="signin welcome">
      <section className="signin-sign" aria-labelledby="welcome-name">
        <span
          className="signin-watermark"
          data-initial={Array.from(defaults.name)[0]?.toUpperCase() ?? ''}
          aria-hidden="true"
        />
        <div className="signin-sign-body">
          {/* No business exists yet, so this page is Statcat's own: its logo,
              not a business's mark. A plain img: a fixed file from public/. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="welcome-logo"
            src={PRODUCT_LOGO}
            alt={PRODUCT_NAME}
            width={640}
            height={640}
          />
          <p className="signin-date">First run</p>
          <h1 id="welcome-name" className="signin-name">
            Open the books
          </h1>
          <p className="signin-tagline">
            A few minutes to name the business, make your account and set out its shops. All of it
            can be changed later.
          </p>
        </div>
      </section>

      <section className="signin-panel welcome-panel">
        <WelcomeForm
          currencies={CURRENCIES.map(({ code, label }) => ({ code, label }))}
          timezones={timezones}
          defaults={{ currency: defaults.currency, timezone: defaults.timezone }}
        />
      </section>
    </main>
  );
}
