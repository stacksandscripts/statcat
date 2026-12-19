import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { safeRedirectPath } from '@/lib/auth/redirect';
import { currentUser } from '@/lib/auth/current';
import { challengeAccount } from '@/lib/auth/two-step';
import { CHALLENGE_COOKIE } from '@/lib/auth/session';
import { getBusinessSettings } from '@/lib/settings/business';
import { SignInSign } from '@/components/sign-in-sign';
import { PoweredBy } from '@/components/powered-by';
import { TwoStepForm } from './two-step-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Sign in: second step' };

/**
 * Asks for the second step of a sign-in whose password was right. Reachable
 * only with a live challenge cookie: without one there is nothing to finish,
 * and the visitor is sent back to sign in.
 */
export default async function TwoStepPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  if (await currentUser()) redirect('/');
  const account = await challengeAccount((await cookies()).get(CHALLENGE_COOKIE)?.value);
  if (!account) redirect('/login?again=1');
  const { next } = await searchParams;
  const business = await getBusinessSettings();

  return (
    <main className="signin">
      <SignInSign business={business} />

      <section className="signin-panel" aria-labelledby="signin-title">
        <div className="signin-form">
          <h2 id="signin-title">One more step</h2>
          <p className="signin-lede">
            Signing in as <strong>{account.email}</strong>.
          </p>
          <TwoStepForm next={safeRedirectPath(next)} />
          <p className="muted small signin-aside">
            <Link href="/login">Start again</Link>
          </p>
        </div>
        <PoweredBy />
      </section>
    </main>
  );
}
