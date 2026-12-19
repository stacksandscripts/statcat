import Link from 'next/link';
import { currentUser } from '@/lib/auth/current';
import { AppShell } from '@/components/app-shell';

const MESSAGE =
  'Your account does not have access to this page. If you think it should, ask an administrator.';

/**
 * Rendered by forbidden(), with a real 403 status. A signed-in person stays
 * inside the app, with the menu beside the message, so the way on is one tap
 * away rather than a lone card with one link.
 */
export default async function Forbidden() {
  const user = await currentUser();
  if (!user) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>Not allowed</h1>
          <p className="muted">{MESSAGE}</p>
          <p style={{ marginTop: '1.5rem' }}>
            <Link href="/" className="button-link">
              Back to the dashboard
            </Link>
          </p>
        </div>
      </main>
    );
  }
  return (
    <AppShell user={user}>
      <main className="page page-narrow">
        <div className="page-head">
          <div>
            <p className="page-eyebrow">Access</p>
            <h1>Not allowed</h1>
            <p>{MESSAGE}</p>
          </div>
        </div>
        <p>
          <Link href="/" className="button-link">
            Back to the dashboard
          </Link>
        </p>
      </main>
    </AppShell>
  );
}
