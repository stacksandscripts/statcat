import { cookies, headers } from 'next/headers';
import { forbidden, redirect } from 'next/navigation';
import { can, type Capability, type Principal } from './authorize';
import { resolveSession, type RequestMeta } from './service';
import { SESSION_COOKIE } from './session';
import { clientAddress, trustedProxyHops } from './client-address';
import { isSetupNeeded } from '@/lib/setup/first-run';

/**
 * Request-scoped authentication helpers.
 *
 * Every page, route handler, and server action calls one of these for itself.
 * There is deliberately no single middleware gate: a route added later would
 * silently inherit whatever the gate happened to match, whereas an explicit
 * call cannot be forgotten without the route having no principal at all.
 */

export async function currentUser(): Promise<Principal | null> {
  const store = await cookies();
  return resolveSession(store.get(SESSION_COOKIE)?.value);
}

export interface RequireUserOptions {
  /**
   * Only the change-password page itself sets this. Without it the gate below
   * would redirect that page to itself, forever.
   */
  readonly skipPasswordGate?: boolean;
  /**
   * The two-step set-up page and the change-password page set this, for the
   * same reason: the gate below sends people to them.
   */
  readonly skipTwoStepGate?: boolean;
}

/**
 * For pages: sends anonymous visitors to the login form, or to first-run
 * setup while the install has no accounts at all.
 *
 * Also the one place the must_change_password flag is enforced, so an account
 * flagged to change its password is asked to before anything else. Enforcing
 * it here means every page inherits it,
 * including any added later, which is the same reason authorization is asked
 * for per page rather than assumed from a middleware gate.
 */
export async function requireUser(
  returnTo?: string,
  options: RequireUserOptions = {},
): Promise<Principal> {
  const principal = await currentUser();
  if (!principal) {
    // An install with no accounts has nobody to sign in: it is set up first.
    if (await isSetupNeeded()) redirect('/welcome');
    const target = returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : '/login';
    redirect(target);
  }
  if (principal.mustChangePassword && !options.skipPasswordGate) {
    redirect('/account/password');
  }
  // A role that must sign in with two steps sets up its authenticator before
  // anything else opens (lib/auth/two-step.ts). After the password gate, so a
  // borrowed password is replaced first.
  if (principal.mustSetUpTwoStep && !options.skipTwoStepGate) {
    redirect('/account/security');
  }
  return principal;
}

/**
 * For pages: requires a capability, not merely a session.
 *
 * An anonymous visitor is sent to sign in; a signed-in one who lacks the
 * capability gets a 403 page. Rendering the page without its controls would be
 * worse — it would suggest the work is possible and fail only on submit.
 */
export async function requireCapability(
  capability: Capability,
  returnTo?: string,
): Promise<Principal> {
  const principal = await requireUser(returnTo);
  if (!can(principal, capability)) {
    forbidden();
  }
  return principal;
}

/**
 * For route handlers and server actions.
 *
 * Returns a result rather than redirecting, so an API caller receives a status
 * code instead of an HTML login page.
 */
export async function authorize(
  capability: Capability,
): Promise<{ ok: true; principal: Principal } | { ok: false; status: 401 | 403 }> {
  const principal = await currentUser();
  if (!principal) return { ok: false, status: 401 };
  // An account that must change its password does nothing else first. The
  // pages redirect to the form (requireUser); without this an action or an
  // export posted directly still went through. The change-password action
  // itself does not come this way.
  if (principal.mustChangePassword) return { ok: false, status: 403 };
  if (principal.mustSetUpTwoStep) return { ok: false, status: 403 };
  if (!can(principal, capability)) return { ok: false, status: 403 };
  return { ok: true, principal };
}

/** Client details recorded against login attempts and sessions. */
export async function requestMeta(): Promise<RequestMeta> {
  const list = await headers();
  // Only the entry our own proxy appended is believed; see clientAddress.
  // Bounded: both end up in rows that are never deleted, and the database
  // refuses anything longer.
  return {
    ipAddress: clientAddress(list.get('x-forwarded-for'), trustedProxyHops()),
    userAgent: list.get('user-agent')?.slice(0, 512) ?? undefined,
  };
}

/**
 * Rejects cross-origin form posts.
 *
 * SameSite=Lax already blocks the cross-site cases that matter, so this is a
 * second, explicit check rather than the only defence.
 */
export async function assertSameOrigin(): Promise<void> {
  const list = await headers();
  const origin = list.get('origin');
  if (!origin) return; // Same-origin form posts may omit it entirely.
  const host = list.get('host');
  if (!host || new URL(origin).host !== host) {
    throw new Error('Cross-origin request rejected');
  }
}
