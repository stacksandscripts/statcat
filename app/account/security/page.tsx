import { requireUser } from '@/lib/auth/current';
import { pendingTwoStepSecret, twoStepRequiredFor, twoStepState } from '@/lib/auth/two-step';
import { otpauthUri } from '@/lib/auth/totp';
import { businessName } from '@/lib/branding';
import { getBusinessSettings } from '@/lib/settings/business';
import { AppShell } from '@/components/app-shell';
import { beginTwoStepAction } from './actions';
import { ConfirmTwoStepForm, TurnOffTwoStepForm } from './security-forms';
import { QrCode } from './qr-code';
import { AccountAside } from '@/components/account-aside';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Sign-in security' };

/** The secret in groups of four, as it is easiest to type into an app by hand. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

export default async function SecurityPage() {
  // skipTwoStepGate: the gate sends people here to set it up.
  const user = await requireUser('/account/security', { skipTwoStepGate: true });
  const [state, pending, business] = await Promise.all([
    twoStepState(user.id),
    pendingTwoStepSecret(user.id),
    getBusinessSettings(),
  ]);
  const required = twoStepRequiredFor(user.role);

  return (
    <AppShell user={user}>
      <main className="page page-narrow">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Your account</p>
            <h1>Sign-in security</h1>
            <p className="muted">
              Two-step sign-in asks for a code from an app on your phone after your password, so a
              password on its own is not enough to get in.
            </p>
          </div>
        </div>

        {user.mustSetUpTwoStep ? (
          <div className="panel">
            <div className="panel-body">
              <p role="status">
                Your role must use two-step sign-in. Set it up now; nothing else opens until you do.
              </p>
            </div>
          </div>
        ) : null}

        <div className="panel">
          <div className="panel-head">
            <h2>Two-step sign-in</h2>
            <span className={state.enabled ? 'badge is-good' : 'badge'}>
              {state.enabled ? 'On' : 'Off'}
            </span>
          </div>
          <div className="panel-body">
            {state.enabled ? (
              <>
                <p>
                  You have {state.recoveryCodesLeft} unused recovery{' '}
                  {state.recoveryCodesLeft === 1 ? 'code' : 'codes'}.
                  {state.recoveryCodesLeft < 3
                    ? ' Turn two-step sign-in off and on again to get a new set.'
                    : ''}
                </p>
                <TurnOffTwoStepForm required={required} />
              </>
            ) : pending ? (
              <ConfirmTwoStepForm>
                <ol className="two-step-steps">
                  <li>
                    Open an authenticator app on your phone (any app that makes six-digit codes) and
                    add an account by scanning this code.
                  </li>
                  <li>Type the six-digit code the app shows to finish.</li>
                </ol>
                <QrCode
                  value={otpauthUri(businessName(business), user.email, pending)}
                  label="QR code to add this account to an authenticator app"
                />
                <p className="muted small">
                  Can’t scan it? Enter this key in the app instead:{' '}
                  <code className="two-step-key">{grouped(pending)}</code>
                </p>
              </ConfirmTwoStepForm>
            ) : (
              <form action={beginTwoStepAction}>
                <button type="submit">Set up two-step sign-in</button>
              </form>
            )}
          </div>
        </div>

        <AccountAside user={user} current="security" />
      </main>
    </AppShell>
  );
}
