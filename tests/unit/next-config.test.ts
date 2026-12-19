import { describe, expect, it } from 'vitest';
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from 'next/constants';
import { configFor, type ConfigEnv } from '../../next.config.ts';

/**
 * The security headers, and what the development server alone may relax.
 *
 * Signing in to the development server failed with "Invalid Server Actions
 * request". The CSP forbade eval, which React's development build needs, so the
 * page never hydrated and the form posted as plain HTML; under
 * `Referrer-Policy: no-referrer` that post carries `Origin: null`, which Next
 * refuses. The same refusal reached production for anyone who tapped Sign in
 * before the page's JavaScript had loaded.
 */

async function headersFor(phase: string, env: ConfigEnv = {}) {
  const rules = await configFor(phase, env).headers!();
  return Object.fromEntries(rules[0]!.headers.map((header) => [header.key, header.value]));
}

describe('the referrer policy', () => {
  it.each([PHASE_PRODUCTION_BUILD, PHASE_DEVELOPMENT_SERVER])(
    'lets a form post carry its own origin (%s)',
    async (phase) => {
      // same-origin sends the Origin header to this site and nothing to any
      // other; no-referrer made a plain form post send `Origin: null`.
      expect((await headersFor(phase))['Referrer-Policy']).toBe('same-origin');
    },
  );
});

describe('eval', () => {
  it('is never allowed in production', async () => {
    const csp = (await headersFor(PHASE_PRODUCTION_BUILD))['Content-Security-Policy'];
    expect(csp).toMatch(/script-src 'self' 'unsafe-inline'(;|$)/);
    expect(csp).not.toMatch(/unsafe-eval/);
  });

  it('is allowed by the development server, which React needs to hydrate', async () => {
    const csp = (await headersFor(PHASE_DEVELOPMENT_SERVER))['Content-Security-Policy'];
    expect(csp).toMatch(/script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
  });

  it('leaves the rest of the policy identical in both', async () => {
    const strip = (csp: string) => csp.replace(" 'unsafe-eval'", '');
    expect(strip((await headersFor(PHASE_DEVELOPMENT_SERVER))['Content-Security-Policy']!)).toBe(
      (await headersFor(PHASE_PRODUCTION_BUILD))['Content-Security-Policy'],
    );
  });
});

describe('extra addresses for the development server', () => {
  const env: ConfigEnv = {
    STATCAT_DEV_ORIGINS: 'statcat.tail1234.ts.net:8443, 192.168.0.10:3000',
  };

  it('are accepted by the development server, for assets and for form posts', () => {
    const config = configFor(PHASE_DEVELOPMENT_SERVER, env);
    // Assets match on the hostname alone; actions on the host and port.
    expect(config.allowedDevOrigins).toEqual(['statcat.tail1234.ts.net', '192.168.0.10']);
    expect(config.experimental?.serverActions?.allowedOrigins).toEqual([
      'statcat.tail1234.ts.net:8443',
      '192.168.0.10:3000',
    ]);
  });

  it('are ignored entirely by a production build', () => {
    // Production's origin checks are not configurable from the environment.
    const config = configFor(PHASE_PRODUCTION_BUILD, env);
    expect(config.allowedDevOrigins).toBeUndefined();
    expect(config.experimental?.serverActions?.allowedOrigins).toBeUndefined();
  });

  it('are absent when none are given', () => {
    const config = configFor(PHASE_DEVELOPMENT_SERVER, {});
    expect(config.allowedDevOrigins).toBeUndefined();
    expect(config.experimental?.serverActions?.allowedOrigins).toBeUndefined();
  });
});
