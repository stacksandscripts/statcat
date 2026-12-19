import { describe, expect, it } from 'vitest';
import { countOf } from '@/lib/count';
import { loginFailureMessage } from '@/lib/auth/login-messages';

describe('countOf', () => {
  it('says one thing in the singular and any other number in the plural', () => {
    expect(countOf(1, 'sale')).toBe('1 sale');
    expect(countOf(0, 'sale')).toBe('0 sales');
    expect(countOf(3, 'product')).toBe('3 products');
    expect(countOf(1200, 'session')).toBe('1,200 sessions');
  });

  it('takes an irregular plural', () => {
    expect(countOf(2, 'entry', 'entries')).toBe('2 entries');
  });
});

describe('the lockout message', () => {
  it('does not hedge its plural', () => {
    const one = loginFailureMessage({
      ok: false,
      reason: 'locked',
      retryAfter: new Date(Date.now() + 30_000),
    } as Parameters<typeof loginFailureMessage>[0]);
    expect(one).toBe('Too many failed attempts. Try again in 1 minute.');
    const many = loginFailureMessage({
      ok: false,
      reason: 'locked',
      retryAfter: new Date(Date.now() + 4.5 * 60_000),
    } as Parameters<typeof loginFailureMessage>[0]);
    expect(many).toBe('Too many failed attempts. Try again in 5 minutes.');
  });
});
