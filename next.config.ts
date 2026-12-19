import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import { dirname } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// Pin the workspace root to this project. Without it Turbopack walks up the
// filesystem looking for a lockfile and can settle on an unrelated directory.
const projectRoot = dirname(fileURLToPath(import.meta.url));

/**
 * Content Security Policy.
 *
 * `default-src 'self'` is the part that earns its keep here: nothing loads from
 * another origin, so an injected tag cannot fetch a script or exfiltrate to a
 * third party, and `form-action 'self'` stops a form being retargeted.
 *
 * `script-src` allows inline because Next's hydration bootstrap is an inline
 * script. Tightening that needs per-request nonces, which needs middleware.
 * That is worth doing, and is not done here: the application renders no
 * user-supplied HTML anywhere (there is no dangerouslySetInnerHTML in the
 * codebase), so the injection surface this would close is currently empty.
 *
 * The development server alone also allows `eval`. React's development build
 * needs it, and without it the page renders but never hydrates — so every form
 * fell back to a plain HTML post, which is how signing in to the development
 * server broke. A production build never calls eval, and never gets it.
 */
function contentSecurityPolicy(dev: boolean): string {
  return [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * Extra hostnames the development server answers to, from STATCAT_DEV_ORIGINS
 * (comma-separated, no scheme or port; `host:port` for the action check).
 *
 * The development server serves its own assets and accepts form submissions
 * only from the address it was started on. Opening it from a phone over
 * Tailscale Serve means a second address, and that one has to be listed. Only
 * ever read in development: production's origin checks are not configurable
 * from the environment.
 */
/** The environment, as the configuration reads it (only STATCAT_DEV_ORIGINS). */
export type ConfigEnv = Readonly<Record<string, string | undefined>>;

function devOrigins(env: ConfigEnv): string[] {
  return (env.STATCAT_DEV_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function configFor(phase: string, env: ConfigEnv = process.env): NextConfig {
  const dev = phase === PHASE_DEVELOPMENT_SERVER;
  const extraOrigins = dev ? devOrigins(env) : [];

  return {
    // Emits a self-contained server bundle so the production image does not need
    // node_modules. Keeps the ARM64 runtime image small.
    output: 'standalone',

    turbopack: { root: projectRoot },

    // Fail the production build on type errors rather than shipping them.
    // Linting is a separate CI step; Next 16 no longer runs it during build.
    typescript: { ignoreBuildErrors: false },

    poweredByHeader: false,

    // Hostnames only: the dev server matches the Origin's hostname here.
    ...(extraOrigins.length > 0
      ? { allowedDevOrigins: extraOrigins.map((origin) => origin.replace(/:\d+$/, '')) }
      : {}),

    experimental: {
      // Enables forbidden(), so an authorization failure renders a real 403 page
      // instead of surfacing as an unhandled error and a 500 with a stack trace.
      authInterrupts: true,

      serverActions: {
        // Host plus port: the action check matches the Origin's host.
        ...(extraOrigins.length > 0 ? { allowedOrigins: extraOrigins } : {}),
      },
    },

    // Packs became Delivery checks; an old bookmark still lands on the page.
    async redirects() {
      return [{ source: '/packs', destination: '/deliveries', permanent: true }];
    },

    async headers() {
      return [
        {
          source: '/:path*',
          headers: [
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'X-Frame-Options', value: 'DENY' },
            // same-origin, not no-referrer. Under no-referrer a browser sends
            // `Origin: null` with a plain form post, and Next refuses any server
            // action whose Origin is null — so signing in before the page's
            // JavaScript had loaded failed with a 500. same-origin still sends
            // nothing to any other site.
            { key: 'Referrer-Policy', value: 'same-origin' },
            {
              key: 'Permissions-Policy',
              value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
            },
            { key: 'Content-Security-Policy', value: contentSecurityPolicy(dev) },
            // Tailscale Serve terminates TLS, so the browser always sees https.
            {
              key: 'Strict-Transport-Security',
              value: 'max-age=31536000; includeSubDomains',
            },
          ],
        },
      ];
    },
  };
}

const nextConfig = (phase: string): NextConfig => configFor(phase);

export default nextConfig;
