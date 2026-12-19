import { describe, expect, it } from 'vitest';
import {
  fakeVerify,
  hashPassword,
  needsRehash,
  PasswordFormatError,
  validatePasswordStrength,
  verifyPassword,
} from '@/lib/auth/password';

describe('hashPassword', () => {
  it('produces a self-describing scrypt hash', async () => {
    const hash = await hashPassword('a-perfectly-fine-password');
    const parts = hash.split('$');
    expect(parts[0]).toBe('scrypt');
    expect(Number(parts[1])).toBeGreaterThanOrEqual(65536);
    expect(parts).toHaveLength(6);
  });

  it('salts, so the same password never yields the same hash', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same-password-twice'),
      hashPassword('same-password-twice'),
    ]);
    expect(a).not.toBe(b);
  });
});

describe('verifyPassword', () => {
  it('accepts the correct password', async () => {
    const hash = await hashPassword('correct-horse-battery');
    await expect(verifyPassword('correct-horse-battery', hash)).resolves.toBe(true);
  });

  it('rejects a wrong password, including near misses', async () => {
    const hash = await hashPassword('correct-horse-battery');
    for (const attempt of [
      'Correct-horse-battery',
      'correct-horse-batter',
      'correct-horse-battery ',
      '',
    ]) {
      await expect(verifyPassword(attempt, hash)).resolves.toBe(false);
    }
  });

  it('treats unicode-equivalent passwords as equal', async () => {
    // Composed vs decomposed forms of the same characters must not lock a user out.
    const hash = await hashPassword('passé-longue-ici');
    await expect(verifyPassword('passé-longue-ici', hash)).resolves.toBe(true);
  });

  it('raises on a corrupt stored hash rather than reporting a wrong password', async () => {
    // Silently returning false would disguise data corruption as a normal
    // failed login, which is exactly the case that needs to be noticed.
    for (const bad of ['', 'not-a-hash', 'scrypt$1$2$3', 'bcrypt$1$2$3$4$5']) {
      await expect(verifyPassword('anything', bad)).rejects.toBeInstanceOf(PasswordFormatError);
    }
  });

  it('verifies against the parameters recorded in the hash, not the current ones', async () => {
    // Build a genuine hash at a lower cost than today's default, the way an
    // older deployment would have written it, and confirm it still verifies.
    const { scrypt } = await import('node:crypto');
    const { promisify } = await import('node:util');
    const derive = promisify(scrypt) as (
      password: string,
      salt: Buffer,
      keylen: number,
      options: { N: number; r: number; p: number; maxmem: number },
    ) => Promise<Buffer>;

    const N = 16384;
    const r = 8;
    const p = 1;
    const salt = Buffer.from('sixteen-byte-salt');
    const derived = await derive('legacy-password-here', salt, 32, {
      N,
      r,
      p,
      maxmem: 128 * N * r * 2,
    });
    const legacyHash = `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;

    await expect(verifyPassword('legacy-password-here', legacyHash)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password-here', legacyHash)).resolves.toBe(false);
    // ...and it is flagged for upgrading on next successful login.
    expect(needsRehash(legacyHash)).toBe(true);
  });
});

describe('needsRehash', () => {
  it('flags hashes weaker than the current parameters', async () => {
    expect(needsRehash('scrypt$16384$8$1$abc$def')).toBe(true);
    expect(needsRehash('not-a-hash')).toBe(true);
    expect(needsRehash(await hashPassword('current-parameters-ok'))).toBe(false);
  });
});

describe('fakeVerify', () => {
  it('completes without throwing, so a missing account costs comparable work', async () => {
    await expect(fakeVerify('whatever-was-typed')).resolves.toBeUndefined();
  });
});

describe('validatePasswordStrength', () => {
  it('accepts a reasonable password', () => {
    expect(validatePasswordStrength('a-long-enough-passphrase')).toBeNull();
  });

  it('requires meaningful length', () => {
    expect(validatePasswordStrength('short')).toMatch(/at least 12/);
    expect(validatePasswordStrength('a'.repeat(11))).toMatch(/at least 12/);
  });

  it('rejects obvious and degenerate choices', () => {
    expect(validatePasswordStrength('password')).toBeTruthy();
    expect(validatePasswordStrength('aaaaaaaaaaaaaaaa')).toMatch(/repeated character/);
  });

  it('rejects the name of the business or a shop, however it is dressed up', () => {
    const words = ['Lantern Supply Co', 'Riverside Annex'];
    for (const password of ['LanternSupplyCo', 'lantern supply co 2026', 'Riverside-Annex!!7']) {
      expect(validatePasswordStrength(password, words), password).toMatch(/name of the business/);
    }
    expect(validatePasswordStrength('riverside annex is my favourite', words)).toBeNull();
    // A name too short to matter is not a reason to refuse.
    expect(validatePasswordStrength('abc123456789012', ['abc'])).toBeNull();
  });

  it('rejects absurdly long input rather than hashing it', () => {
    expect(validatePasswordStrength('x'.repeat(257))).toMatch(/256 characters/);
  });
});
