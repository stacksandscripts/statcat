import { createHash, randomBytes } from 'node:crypto';

/**
 * Setup and reset tokens.
 *
 * The same scheme as a session token, deliberately: 256 opaque bits, of which
 * only the SHA-256 hash is stored, so neither a database read nor a restored
 * backup yields a link anyone can use. The two-line primitives are restated
 * here rather than imported from `session.ts` because a setup token is not a
 * session and borrowing the name would mislead at every call site; if the
 * scheme ever changes it must change in both places, which is why it is spelled
 * out rather than hidden.
 *
 * A token is single-use in fact, not by convention: `setPassword` nulls
 * `setup_token_hash` in the same transaction that writes the new password, so
 * the link that set a password cannot set another one.
 *
 * There is no email anywhere in this flow. The owner is handed the link once
 * and passes it on however they already talk to the person, which keeps the
 * shop's authentication working with no internet and no third party told the
 * shop exists.
 */

/** 256 bits of entropy, url-safe — matching the session token. */
export function createSetupToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSetupToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/**
 * An invitation is handed over in person or by message and may wait for a day
 * off; a reset answers someone who is locked out right now and should not
 * outlive the conversation that produced it.
 */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 60 * 60 * 1000;

export function setupTokenExpiry(ttlMs: number, now: Date = new Date()): Date {
  return new Date(now.getTime() + ttlMs);
}

/**
 * A missing expiry counts as expired.
 *
 * The columns are independently nullable, so a row could carry a hash with no
 * expiry — through a hand-written UPDATE, or a bug. Treating that as "never
 * expires" would turn a mistake into a permanent key to the account, so the
 * absent value is read as the safe one.
 */
export function isSetupTokenExpired(expiresAt: Date | null, now: Date = new Date()): boolean {
  if (!expiresAt) return true;
  return expiresAt.getTime() <= now.getTime();
}

/** Where a token is redeemed. Kept here so the CLI and the UI cannot disagree. */
export function setupPath(token: string): string {
  return `/setup/${token}`;
}
