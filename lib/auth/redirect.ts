/**
 * Where to send someone after they sign in.
 *
 * `?next=` arrives in a URL anyone can craft, and it decides where a person is
 * sent the moment they have typed their password into the genuine page — the
 * best possible moment to show them a fake "session expired, sign in again".
 *
 * The check this replaces accepted anything starting with `/` but not `//`.
 * Browsers are more generous than that: in an http(s) URL they read `\` as `/`
 * and silently drop tabs and newlines, so `/\evil.example` and `/<tab>/evil`
 * both leave the site. So this does not reason about what a browser might do
 * with the string; it resolves it the way a browser would, against a fixed
 * origin, and accepts it only if it is still on that origin.
 */

/** Stands in for this site. Never contacted; only compared against. */
const HERE = 'http://statcat.invalid';

/** Backslashes and control characters: things a browser normalises away. */
const AMBIGUOUS = /[\\\u0000-\u001f\u007f]/;

export function safeRedirectPath(next: unknown): string {
  if (typeof next !== 'string' || next.length === 0 || next.length > 2048) return '/';
  if (!next.startsWith('/') || next.startsWith('//')) return '/';
  if (AMBIGUOUS.test(next)) return '/';

  // The same checks on the decoded form: %5C is a backslash by the time a
  // browser acts on it.
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return '/';
  }
  if (decoded.startsWith('//') || AMBIGUOUS.test(decoded)) return '/';

  let url: URL;
  try {
    url = new URL(next, HERE);
  } catch {
    return '/';
  }
  if (url.origin !== HERE) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
