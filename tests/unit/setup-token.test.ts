import { describe, expect, it } from 'vitest';
import {
  createSetupToken,
  hashSetupToken,
  INVITE_TTL_MS,
  isSetupTokenExpired,
  RESET_TTL_MS,
  setupPath,
  setupTokenExpiry,
} from '@/lib/auth/setup-token';

describe('createSetupToken', () => {
  it('produces url-safe tokens with 256 bits of entropy', () => {
    const token = createSetupToken();
    // 32 bytes in base64url is 43 characters, and none of them need escaping
    // in the URL the token is handed over in.
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('does not repeat', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => createSetupToken()));
    expect(tokens.size).toBe(200);
  });
});

describe('hashSetupToken', () => {
  it('is stable for the same token', () => {
    const token = createSetupToken();
    expect(hashSetupToken(token)).toBe(hashSetupToken(token));
  });

  it('differs for different tokens', () => {
    expect(hashSetupToken(createSetupToken())).not.toBe(hashSetupToken(createSetupToken()));
  });

  it('never returns the token itself, so the stored value is not a usable link', () => {
    const token = createSetupToken();
    expect(hashSetupToken(token)).not.toBe(token);
  });
});

describe('isSetupTokenExpired', () => {
  const now = new Date('2026-09-20T12:00:00Z');

  it('accepts a token whose expiry is still ahead', () => {
    expect(isSetupTokenExpired(new Date('2026-09-20T12:00:01Z'), now)).toBe(false);
  });

  it('rejects one that has passed', () => {
    expect(isSetupTokenExpired(new Date('2026-09-20T11:59:59Z'), now)).toBe(true);
  });

  it('rejects one expiring exactly now, rather than allowing a last use', () => {
    expect(isSetupTokenExpired(now, now)).toBe(true);
  });

  it('treats a missing expiry as expired', () => {
    // The columns are independently nullable, so a hash with no expiry is
    // reachable through a hand-written UPDATE. Reading that as "never expires"
    // would turn a mistake into a permanent key to the account.
    expect(isSetupTokenExpired(null, now)).toBe(true);
  });
});

describe('setupTokenExpiry', () => {
  const now = new Date('2026-09-20T12:00:00Z');

  it('adds the lifetime to the current moment', () => {
    expect(setupTokenExpiry(RESET_TTL_MS, now).toISOString()).toBe('2026-09-20T13:00:00.000Z');
  });

  it('gives an invitation longer than a reset', () => {
    // A reset answers someone locked out right now; an invitation may wait for
    // a day off.
    expect(INVITE_TTL_MS).toBeGreaterThan(RESET_TTL_MS);
  });

  it('produces an expiry that is not already expired', () => {
    expect(isSetupTokenExpired(setupTokenExpiry(RESET_TTL_MS, now), now)).toBe(false);
  });
});

describe('setupPath', () => {
  it('builds the redemption path the CLI and the UI both use', () => {
    expect(setupPath('abc123')).toBe('/setup/abc123');
  });
});
