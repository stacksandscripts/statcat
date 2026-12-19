import Link from 'next/link';
import type { Principal } from '@/lib/auth/authorize';
import { twoStepState } from '@/lib/auth/two-step';

const ROLE: Record<Principal['role'], string> = {
  owner: 'Owner',
  admin: 'Administrator',
  member: 'Member',
};

/**
 * Who is signed in, beside the account's own forms.
 *
 * The account pages are one short form each, and a form stretched across the
 * page is harder to fill, so the form keeps its width and this card takes the
 * rest of the row at a desk: the account, and the two things it can change
 * here, each one link from the other (UI review, 2026-12-19).
 */
export async function AccountAside({
  user,
  current,
}: {
  user: Principal;
  current: 'password' | 'security';
}) {
  const twoStep = await twoStepState(user.id);
  return (
    <aside className="panel account-aside" aria-labelledby="account-aside">
      <div className="panel-head">
        <h2 id="account-aside">Your account</h2>
        <span className="badge">{ROLE[user.role]}</span>
      </div>
      <div className="panel-body">
        <dl className="account-facts">
          {user.displayName ? (
            <div>
              <dt>Name</dt>
              <dd>{user.displayName}</dd>
            </div>
          ) : null}
          <div>
            <dt>Signs in as</dt>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt>Password</dt>
            <dd>
              {current === 'password' ? (
                'Changed on this page'
              ) : (
                <Link href="/account/password">Change your password</Link>
              )}
            </dd>
          </div>
          <div>
            <dt>Two-step sign-in</dt>
            <dd>
              {current === 'security' ? (
                twoStep.enabled ? (
                  'On'
                ) : (
                  'Off'
                )
              ) : (
                <Link href="/account/security">{twoStep.enabled ? 'On' : 'Off'} · manage</Link>
              )}
            </dd>
          </div>
        </dl>
      </div>
    </aside>
  );
}
