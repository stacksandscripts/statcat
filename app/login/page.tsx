import { redirect } from 'next/navigation';
import { safeRedirectPath } from '@/lib/auth/redirect';
import { currentUser } from '@/lib/auth/current';
import { LoginForm } from './login-form';
import { getBusinessSettings } from '@/lib/settings/business';
import { PoweredBy } from '@/components/powered-by';
import { SignInSign } from '@/components/sign-in-sign';
import { isSetupNeeded } from '@/lib/setup/first-run';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string;
    changed?: string;
    ready?: string;
    again?: string;
    'two-step-off'?: string;
  }>;
}) {
  if (await currentUser()) redirect('/');
  // Nobody to sign in yet: the install is set up first.
  if (await isSetupNeeded()) redirect('/welcome');
  const { next, changed, ready, again, 'two-step-off': twoStepOff } = await searchParams;
  const business = await getBusinessSettings();

  return (
    <main className="signin">
      <SignInSign business={business} />

      <section className="signin-panel" aria-labelledby="signin-title">
        <div className="signin-form">
          <h2 id="signin-title">Sign in</h2>
          <p className="signin-lede">Use the account the owner set up for you.</p>
          {/* Both paths end every session for the account, so arriving back here
              is the expected outcome rather than a failure. Saying so stops it
              reading as "something went wrong". */}
          {changed ? (
            <p className="notice" role="status">
              Password changed. Sign in with your new password.
            </p>
          ) : null}
          {ready ? (
            <p className="notice" role="status">
              Password set. Sign in to continue.
            </p>
          ) : null}
          {twoStepOff ? (
            <p className="notice" role="status">
              Two-step sign-in is off. Sign in again with your password.
            </p>
          ) : null}
          {again ? (
            <p className="notice" role="status">
              That sign-in has ended. Enter your password again.
            </p>
          ) : null}
          {/* Sanitised before it is reflected into the form, not only when it is
              used: a crafted value should not survive into the page at all. */}
          <LoginForm next={safeRedirectPath(next)} />
        </div>
        <PoweredBy />
      </section>
    </main>
  );
}
