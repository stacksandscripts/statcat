import { redirect } from 'next/navigation';
import Link from 'next/link';
import { currentUser } from '@/lib/auth/current';
import { mailAvailable } from '@/lib/mail/settings';
import { EMAILED_RESET_TTL_MS } from '@/lib/auth/password-reset';
import { getBusinessSettings } from '@/lib/settings/business';
import { SignInSign } from '@/components/sign-in-sign';
import { PoweredBy } from '@/components/powered-by';
import { ForgotForm } from './forgot-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Forgot your password' };

/**
 * Asks for an emailed reset link, or, on an install with no mail set up, says
 * who can give one: the owner or an administrator, from the Accounts page, or
 * for the owner, `npm run user -- reset-link` on the install machine.
 */
export default async function ForgotPage() {
  if (await currentUser()) redirect('/');
  const business = await getBusinessSettings();
  const canMail = mailAvailable();

  return (
    <main className="signin">
      <SignInSign business={business} />

      <section className="signin-panel" aria-labelledby="signin-title">
        <div className="signin-form">
          <h2 id="signin-title">Forgot your password?</h2>
          {canMail ? (
            <>
              <p className="signin-lede">
                Enter your email address and we’ll send you a link to choose a new one.
              </p>
              <ForgotForm minutes={Math.round(EMAILED_RESET_TTL_MS / 60_000)} />
            </>
          ) : (
            <p className="signin-lede">
              Ask the owner or an administrator for a reset link. They can make one on the Accounts
              page.
            </p>
          )}
          <p className="muted small signin-aside">
            <Link href="/login">Back to sign in</Link>
          </p>
        </div>
        <PoweredBy />
      </section>
    </main>
  );
}
