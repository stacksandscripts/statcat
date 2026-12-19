import { describe, expect, it } from 'vitest';
import {
  createSetupCode,
  formatSetupCode,
  hashSetupCode,
  normalizeSetupCode,
  SETUP_CODE_TTL_MS,
} from '@/lib/setup/setup-code';

describe('createSetupCode', () => {
  it('is twelve unambiguous characters in groups of four', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(createSetupCode()).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
      );
    }
  });

  it('does not repeat', () => {
    const codes = new Set(Array.from({ length: 500 }, () => createSetupCode()));
    expect(codes.size).toBe(500);
  });
});

describe('normalizeSetupCode', () => {
  it('reads a code however it was typed', () => {
    expect(normalizeSetupCode('abcd-efgh-jk23')).toBe('ABCDEFGHJK23');
    expect(normalizeSetupCode('  ABCD EFGH JK23 ')).toBe('ABCDEFGHJK23');
    expect(normalizeSetupCode('abcdefghjk23')).toBe('ABCDEFGHJK23');
  });

  it('reads the letters codes leave out as the digits they look like', () => {
    expect(normalizeSetupCode('OOOO-IIII-LLLL')).toBe('000011111111');
  });

  it('refuses what cannot be a code rather than guessing', () => {
    expect(normalizeSetupCode('')).toBeNull();
    expect(normalizeSetupCode('ABCD-EFGH-JK2')).toBeNull();
    expect(normalizeSetupCode('ABCD-EFGH-JK234')).toBeNull();
    // U is not in the alphabet, and nothing it looks like is.
    expect(normalizeSetupCode('ABCD-EFGH-JKUU')).toBeNull();
    expect(normalizeSetupCode('ABCD-EFGH-JK2!')).toBeNull();
  });

  it('round-trips every code it makes', () => {
    const code = createSetupCode();
    expect(formatSetupCode(normalizeSetupCode(code)!)).toBe(code);
  });
});

describe('hashSetupCode', () => {
  it('is stable, and never the code itself', () => {
    const canonical = normalizeSetupCode(createSetupCode())!;
    expect(hashSetupCode(canonical)).toBe(hashSetupCode(canonical));
    expect(hashSetupCode(canonical)).not.toContain(canonical);
  });

  it('differs between codes', () => {
    expect(hashSetupCode('AAAAAAAAAAAA')).not.toBe(hashSetupCode('AAAAAAAAAAAB'));
  });
});

it('lasts a day', () => {
  expect(SETUP_CODE_TTL_MS).toBe(24 * 60 * 60 * 1000);
});
