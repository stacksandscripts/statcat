import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  otpauthUri,
  stepAt,
  totpCode,
  verifyTotp,
} from '@/lib/auth/totp';

/**
 * Two-step codes, checked against RFC 6238's own test vectors so the codes
 * agree with every authenticator app, not merely with themselves.
 */

// RFC 6238 appendix B: the ASCII secret "12345678901234567890", SHA-1, 8 digits.
// Six digits are the last six of the eight.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const RFC_VECTORS: [number, string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
];

describe('totpCode', () => {
  it.each(RFC_VECTORS)('matches RFC 6238 at %i seconds', (seconds, eight) => {
    expect(totpCode(RFC_SECRET, stepAt(new Date(seconds * 1000)))).toBe(eight.slice(2));
  });
});

describe('base32', () => {
  it('round-trips, and reads a secret typed with spaces or in lower case', () => {
    const bytes = Buffer.from('any twenty bytes!!!!');
    const text = base32Encode(bytes);
    expect(base32Decode(text)).toEqual(bytes);
    expect(base32Decode(text.toLowerCase().replace(/(.{4})/g, '$1 '))).toEqual(bytes);
  });

  it('refuses anything that is not base32', () => {
    expect(() => base32Decode('NOT-BASE-32-018!')).toThrow();
  });
});

describe('verifyTotp', () => {
  const secret = generateTotpSecret();
  const now = new Date('2026-12-05T12:00:10Z');
  const step = stepAt(now);

  it('accepts the current code, and one step either side for a drifting clock', () => {
    expect(verifyTotp(secret, totpCode(secret, step), now, null)).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step - 1), now, null)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 1), now, null)).toBe(step + 1);
  });

  it('refuses a code two steps away', () => {
    expect(verifyTotp(secret, totpCode(secret, step - 2), now, null)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 2), now, null)).toBeNull();
  });

  it('never accepts a code a second time, or an older one after it', () => {
    expect(verifyTotp(secret, totpCode(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step - 1), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 1), now, step)).toBe(step + 1);
  });

  it('takes spaces, and refuses anything that is not six digits', () => {
    const code = totpCode(secret, step);
    expect(verifyTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, now, null)).toBe(step);
    for (const bad of ['', '12345', '1234567', 'abcdef']) {
      expect(verifyTotp(secret, bad, now, null)).toBeNull();
    }
  });

  it('makes a 160-bit secret each time', () => {
    const one = generateTotpSecret();
    expect(base32Decode(one)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(one);
  });
});

describe('otpauthUri', () => {
  it('names the business and the account, and carries the secret', () => {
    const uri = otpauthUri('Corner Shop', 'sam@example.test', 'JBSWY3DPEHPK3PXP');
    expect(uri.startsWith('otpauth://totp/Corner%20Shop%3Asam%40example.test?')).toBe(true);
    const params = new URL(uri).searchParams;
    expect(params.get('secret')).toBe('JBSWY3DPEHPK3PXP');
    expect(params.get('issuer')).toBe('Corner Shop');
    expect(params.get('digits')).toBe('6');
  });
});

describe('recovery codes', () => {
  it('gives ten different codes in a form that is easy to copy', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
      expect(looksLikeRecoveryCode(code)).toBe(true);
    }
  });

  it('hashes the same code the same way however it is typed', () => {
    expect(hashRecoveryCode('abcde-fghij')).toBe(hashRecoveryCode(' ABCDE FGHIJ '));
    expect(hashRecoveryCode('abcde-fghij')).not.toBe(hashRecoveryCode('abcde-fghik'));
  });

  it('is told apart from a six-digit code', () => {
    expect(looksLikeRecoveryCode('123456')).toBe(false);
  });
});

describe('twoStepRequiredRoles', () => {
  it('asks it of the owner and administrators unless told otherwise', async () => {
    const { twoStepRequiredRoles } = await import('@/lib/auth/two-step');
    expect([...twoStepRequiredRoles({})].sort()).toEqual(['admin', 'owner']);
    expect([...twoStepRequiredRoles({ TWO_STEP_REQUIRED_ROLES: '' })]).toEqual([]);
    expect([...twoStepRequiredRoles({ TWO_STEP_REQUIRED_ROLES: ' owner ,member' })].sort()).toEqual(
      ['member', 'owner'],
    );
    expect(() => twoStepRequiredRoles({ TWO_STEP_REQUIRED_ROLES: 'boss' })).toThrow(/boss/);
  });
});
