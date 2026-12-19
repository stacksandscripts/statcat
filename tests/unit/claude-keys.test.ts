import { describe, expect, it } from 'vitest';
import {
  cleanDays,
  cleanLabel,
  cleanScopes,
  ClaudeKeyError,
  hashClaudeKey,
  newClaudeKey,
  readBearer,
} from '@/lib/claude/keys';

describe('Claude keys', () => {
  it('are the prefix and 43 random characters, hashed like sessions', () => {
    const key = newClaudeKey();
    expect(key.token).toMatch(/^statcat_ck_[A-Za-z0-9_-]{43}$/);
    expect(key.hash).toBe(hashClaudeKey(key.token));
    expect(key.hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(key.hint).toBe(key.token.slice(-4));
    expect(newClaudeKey().token).not.toBe(key.token);
  });

  it('are read from a Bearer header only when shaped like one of ours', () => {
    const { token } = newClaudeKey();
    expect(readBearer(`Bearer ${token}`)).toBe(token);
    expect(readBearer(`bearer   ${token}  `)).toBe(token);
    expect(readBearer(token)).toBeNull();
    expect(readBearer(`Basic ${token}`)).toBeNull();
    expect(readBearer(`Bearer ${token}x`)).toBeNull();
    expect(readBearer('Bearer statcat_ck_short')).toBeNull();
    expect(readBearer(null)).toBeNull();
  });

  it('read only the scopes named, in a fixed order, never pay or bank by default', () => {
    expect(cleanScopes(['Stock', 'books', 'books'])).toEqual(['books', 'stock']);
    expect(() => cleanScopes([])).toThrow(ClaudeKeyError);
    expect(() => cleanScopes(['everything'])).toThrow(/not something a key can read/);
  });

  it('last 90 days unless told otherwise, and at most 366', () => {
    expect(cleanDays(undefined)).toBe(90);
    expect(cleanDays('30')).toBe(30);
    expect(cleanDays(366)).toBe(366);
    for (const bad of ['0', '367', '1.5', '-3', 'soon']) {
      expect(() => cleanDays(bad)).toThrow(ClaudeKeyError);
    }
  });

  it('have a name', () => {
    expect(cleanLabel('  Office   laptop ')).toBe('Office laptop');
    expect(() => cleanLabel('   ')).toThrow(ClaudeKeyError);
    expect(() => cleanLabel('x'.repeat(81))).toThrow(ClaudeKeyError);
  });
});

describe('the owner’s page offers every scope', () => {
  it('names each one once, ticking only the defaults', async () => {
    const { SCOPE_CHOICES } = await import('@/lib/claude/scope-choices');
    const { CLAUDE_SCOPES, DEFAULT_CLAUDE_SCOPES } = await import('@/lib/claude/keys');
    expect(SCOPE_CHOICES.map((choice) => choice.scope)).toEqual([...CLAUDE_SCOPES]);
    expect(SCOPE_CHOICES.filter((choice) => choice.on).map((choice) => choice.scope)).toEqual([
      ...DEFAULT_CLAUDE_SCOPES,
    ]);
  });
});
