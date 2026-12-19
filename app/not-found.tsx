import Link from 'next/link';

export const metadata = { title: 'Page not found' };

/**
 * An address that leads nowhere, in the app's own voice. Without this file
 * Next.js answers with its stock black-on-white "404", the one page that did
 * not look like the rest.
 */
export default function NotFound() {
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>Page not found</h1>
        <p className="muted">
          Nothing lives at this address. It may have been mistyped, or the page may have moved.
        </p>
        <p style={{ marginTop: '1.5rem' }}>
          <Link href="/" className="button-link">
            Back to the dashboard
          </Link>
        </p>
      </div>
    </main>
  );
}
