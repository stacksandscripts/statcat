import { createHash, randomBytes } from 'node:crypto';

/**
 * Session tokens.
 *
 * The cookie carries a random opaque token. Only its SHA-256 hash is stored, so
 * neither a database read nor a restored backup yields a session anyone can
 * use. There is nothing to sign: the token is meaningless without the row, and
 * every request reads that row anyway to pick up the current role and status.
 */

/** 256 bits of entropy, url-safe. */
export function createSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/**
 * The session cookie's name, which differs between production and the
 * development server.
 *
 * Browsers keep cookies per host, not per port, and production and development
 * can share a host, with development on another port. Under one name, signing
 * in to development would replace the production session cookie, and the
 * next production request would carry a token production never issued. The end-to-end suite runs a production build, so it uses production's
 * name, in a browser of its own.
 */
export function sessionCookieName(nodeEnv: string | undefined): string {
  return nodeEnv === 'production' ? '__Host-statcat_session' : '__Host-statcat_dev_session';
}

export const SESSION_COOKIE = sessionCookieName(process.env.NODE_ENV);

/** Sliding window, refreshed while a session stays in use. */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

/** Ceiling the sliding window can never push past; forces a periodic re-login. */
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;

/** Rewriting the cookie on every request is wasteful; only extend past this. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const sessionCookieOptions = {
  httpOnly: true,
  // The __Host- prefix requires Secure and a root path with no Domain. Tailscale
  // Serve terminates TLS, so the browser always sees https.
  secure: true,
  sameSite: 'lax',
  path: '/',
} as const;

/**
 * The cookie that carries a sign-in waiting for its second step
 * (lib/auth/two-step.ts). Short-lived, and named apart from the session cookie
 * so holding one never looks like being signed in.
 */
export const CHALLENGE_COOKIE =
  process.env.NODE_ENV === 'production'
    ? '__Host-statcat_challenge'
    : '__Host-statcat_dev_challenge';
