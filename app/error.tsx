'use client';

import Link from 'next/link';

/**
 * What a page shows when something it did not expect goes wrong, in place of
 * the framework's bare default. Nothing about the failure is shown beyond its
 * reference: the server's own message can name tables or values, and the
 * reference is enough to find it in the server's log.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const reference =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  return (
    <main className="auth-shell">
      <div className="auth-card" role="alert">
        <h1>Something went wrong</h1>
        <p className="muted">
          This page could not be shown. Nothing you had already saved is affected. Try again, and if
          it keeps happening, tell an administrator
          {reference ? <> and give them the reference {reference}</> : null}.
        </p>
        <div className="error-actions">
          <button type="button" onClick={() => retry()}>
            Try again
          </button>
          <Link href="/" className="button secondary">
            Back to the dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
