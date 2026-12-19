import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { bankLinkKey, BankKeyError, seal, unseal } from '@/lib/bank/seal';

/**
 * The SimpleFIN access URL is sealed before it reaches the database
 * (lib/bank/seal.ts), so a copy of the database or a backup alone never
 * reads the bank. Keys are generated for each run; none is written here.
 */

const key = () => randomBytes(32);
// Invented: the shape of an access URL, with made-up credentials.
const ACCESS = `https://${randomBytes(6).toString('hex')}:${randomBytes(12).toString('hex')}@bridge.example.org/simplefin`;

describe('sealing the bank access', () => {
  it('opens with the key it was sealed with', () => {
    const k = key();
    const sealed = seal(ACCESS, k);
    expect(unseal(sealed, k)).toBe(ACCESS);
  });

  it('never holds the access in the clear', () => {
    const sealed = seal(ACCESS, key());
    expect(sealed).not.toContain('bridge.example.org');
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('seals the same value differently each time', () => {
    const k = key();
    expect(seal(ACCESS, k)).not.toBe(seal(ACCESS, k));
  });

  it('does not open with another key', () => {
    expect(unseal(seal(ACCESS, key()), key())).toBeNull();
  });

  it('does not open once changed', () => {
    const k = key();
    const parts = seal(ACCESS, k).split('.');
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 1;
    parts[3] = body.toString('base64url');
    expect(unseal(parts.join('.'), k)).toBeNull();
    expect(unseal('not sealed', k)).toBeNull();
  });
});

describe('BANK_LINK_KEY', () => {
  it('is optional', () => {
    expect(bankLinkKey({})).toBeNull();
    expect(bankLinkKey({ BANK_LINK_KEY: '  ' })).toBeNull();
  });

  it('is 32 bytes of hex', () => {
    const hex = randomBytes(32).toString('hex');
    expect(bankLinkKey({ BANK_LINK_KEY: hex })?.equals(Buffer.from(hex, 'hex'))).toBe(true);
  });

  it('refuses anything else, naming the key but never its value', () => {
    const short = randomBytes(16).toString('hex');
    expect(() => bankLinkKey({ BANK_LINK_KEY: short })).toThrow(BankKeyError);
    try {
      bankLinkKey({ BANK_LINK_KEY: short });
    } catch (error) {
      expect((error as Error).message).toContain('BANK_LINK_KEY');
      expect((error as Error).message).not.toContain(short);
    }
  });
});
