import { countOf } from '@/lib/count';
import type { LoginResult } from './service';

/**
 * What to tell someone whose sign-in was refused. Shared by the sign-in form
 * and the change-shop form, which signs in again to change shop.
 *
 * Only ever one generic failure message for a bad email or password. Lockout
 * is reported specifically, because being told to wait is far more useful
 * than a vague refusal and the set of accounts here is not a secret.
 */
export function loginFailureMessage(
  result: Extract<LoginResult, { ok: false }>,
  shopName?: string,
): string {
  switch (result.reason) {
    // Only after the right password, so it tells a stranger nothing.
    case 'shop_not_assigned':
      return `You are not set up to work at ${shopName ?? 'that shop'}. Choose a shop you work at, or ask the owner to add this one to your account.`;
    case 'locked': {
      const minutes = result.retryAfter
        ? Math.max(1, Math.ceil((result.retryAfter.getTime() - Date.now()) / 60000))
        : 15;
      return `Too many failed attempts. Try again in ${countOf(minutes, 'minute')}.`;
    }
    case 'setup_required':
      return 'This account has no password yet. Ask an administrator for a setup link.';
    case 'inactive':
      return 'This account is no longer active.';
    // Handled by sending the browser to the code page; never shown as an error.
    case 'second_step':
      return 'Enter the code from your authenticator app.';
    default:
      return 'Email address or password is incorrect.';
  }
}
