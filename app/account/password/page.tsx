import { requireUser } from '@/lib/auth/current';
import { AppShell } from '@/components/app-shell';
import { AccountAside } from '@/components/account-aside';
import { PasswordForm } from './password-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Change password' };

export default async function ChangePasswordPage() {
  // skipPasswordGate: this is the page the gate sends people to, so asking it
  // to enforce the gate here would redirect the page to itself.
  const user = await requireUser('/account/password', {
    skipPasswordGate: true,
    skipTwoStepGate: true,
  });

  return (
    <AppShell user={user}>
      <main className="page page-narrow">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Your account</p>
            <h1>Change your password</h1>
            <p className="muted">
              Signing in again afterwards is expected: changing a password ends every session for
              the account, including this one.
            </p>
          </div>
        </div>

        {user.mustChangePassword ? (
          <div className="panel">
            <div className="panel-body">
              <p role="status">
                This account is using a password someone else set. Choose your own before carrying
                on — nothing else is reachable until you do.
              </p>
            </div>
          </div>
        ) : null}

        <div className="panel">
          <div className="panel-body">
            <PasswordForm />
          </div>
        </div>
        <AccountAside user={user} current="password" />
      </main>
    </AppShell>
  );
}
