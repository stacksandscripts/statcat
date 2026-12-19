import { capabilitiesFor, type Capability } from '@/lib/auth/authorize';

/**
 * What a refused action says, from why it was refused.
 *
 * "You are not allowed to…" used to end every one of these, which told a
 * person they could not and left them there. A refusal says who can instead,
 * so the next step is plain, and that nothing was saved.
 *
 * Pure, and given the capability rather than reading it off `authorize`, so
 * action tests that stand in for `authorize` get the same sentences.
 */

/** Who holds a capability: the lowest role that does. */
export function whoCan(capability: Capability): 'everyone' | 'admin' | 'owner' {
  if (capabilitiesFor('member').has(capability)) return 'everyone';
  if (capabilitiesFor('admin').has(capability)) return 'admin';
  return 'owner';
}

/**
 * The sentence for an `authorize` refusal.
 *
 * @param doing what was refused, as a verb phrase: "record bills".
 */
export function refusal(
  auth: { status: 401 | 403 },
  capability: Capability,
  doing: string,
): string {
  if (auth.status === 401) {
    return 'You are signed out, so nothing was saved. Sign in again, then try again.';
  }
  switch (whoCan(capability)) {
    case 'owner':
      return `Only the owner can ${doing}, so nothing was saved.`;
    case 'admin':
      return `Only an administrator or the owner can ${doing}, so nothing was saved.`;
    default:
      // Every active role holds it, so the account itself is held back: a new
      // password or two-step sign-in comes first, or it was suspended.
      return `Your account cannot ${doing} right now, so nothing was saved. Open Account to finish setting it up, or ask the owner.`;
  }
}
