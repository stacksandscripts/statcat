import { resolveSetupToken } from '@/lib/auth/service';
import { SetupForm } from './setup-form';
import Link from 'next/link';
import { getBusinessSettings } from '@/lib/settings/business';
import { PoweredBy } from '@/components/powered-by';
import { SignInSign } from '@/components/sign-in-sign';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Set your password' };

/**
 * Redeeming a setup link.
 *
 * Deliberately reachable without signing in: the whole point is that the person
 * opening it cannot sign in yet, either because the account has never had a
 * password or because they have forgotten it.
 *
 * An unusable link says only that it is unusable. Distinguishing "no such
 * token" from "expired" from "that account is suspended" would turn this page
 * into a way to ask questions about accounts, and the person holding a genuine
 * link does not need the distinction — the remedy is the same in every case.
 */
export default async function SetupPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const account = await resolveSetupToken(token);
  const business = await getBusinessSettings();

  return (
    <main className="signin">
      <SignInSign business={business} />

      <section className="signin-panel" aria-labelledby="signin-title">
        <div className="signin-form">
          {account ? (
            <>
              <h2 id="signin-title">Set your password</h2>
              <p className="signin-lede">
                Choose a password for <strong>{account.email}</strong>.
              </p>
              <SetupForm token={token} />
            </>
          ) : (
            <>
              <h2 id="signin-title">Set your password</h2>
              <p className="signin-lede">
                This link is not valid. Setup links can only be used once and expire. Ask the owner
                or an administrator for a new one.
              </p>
              <p className="muted small signin-aside">
                <Link href="/login">Go to sign in</Link>
              </p>
            </>
          )}
        </div>
        <PoweredBy />
      </section>
    </main>
  );
}
