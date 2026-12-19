import { describe, expect, it } from 'vitest';
import { safeRedirectPath } from '@/lib/auth/redirect';

/**
 * Where a person lands after signing in.
 *
 * The security review found that `/login?next=/%5Cevil.example` sent someone
 * off-site straight after they entered their password on the genuine page. The
 * old check refused `//host` and nothing else a browser treats the same way.
 */

describe('safeRedirectPath', () => {
  it.each([
    '/',
    '/reports',
    '/days/2026-03-01',
    '/reports?from=2026-01-01&to=2026-01-31',
    '/search#top',
  ])('keeps an ordinary path: %s', (path) => {
    expect(safeRedirectPath(path)).toBe(path);
  });

  it.each([
    ['protocol-relative', '//evil.example'],
    ['backslash', '/\\evil.example'],
    ['encoded backslash', '/%5Cevil.example'],
    ['encoded backslash, lower case', '/%5cevil.example'],
    ['tab before the host', '/\t/evil.example'],
    ['newline before the host', '/\n/evil.example'],
    ['encoded double slash', '/%2F/evil.example'],
    ['absolute URL', 'https://evil.example/'],
    ['scheme without slashes', 'javascript:alert(1)'],
    ['not a path at all', 'reports'],
  ])('refuses a %s', (_label, next) => {
    // Every one of these leaves the site in at least one browser.
    expect(safeRedirectPath(next)).toBe('/');
  });

  it('refuses anything that is not a string', () => {
    expect(safeRedirectPath(undefined)).toBe('/');
    expect(safeRedirectPath(null)).toBe('/');
    expect(safeRedirectPath(42)).toBe('/');
  });

  it('refuses malformed encoding rather than guessing', () => {
    expect(safeRedirectPath('/%E0%A4%A')).toBe('/');
  });

  it('refuses something absurdly long', () => {
    expect(safeRedirectPath(`/${'a'.repeat(3000)}`)).toBe('/');
  });
});
