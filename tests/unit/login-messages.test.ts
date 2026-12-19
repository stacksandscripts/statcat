import { describe, expect, it } from 'vitest';
import { loginFailureMessage } from '@/lib/auth/login-messages';

/**
 * What a refused sign-in says when the password was right but the account does
 * not work at the shop chosen (migration 0018). Only ever said after the right
 * password, so it names the shop and the way forward.
 */
describe('signing in to a shop not given', () => {
  it('names the shop and who can add it', () => {
    expect(loginFailureMessage({ ok: false, reason: 'shop_not_assigned' }, 'Harbour Road')).toBe(
      'You are not set up to work at Harbour Road. Choose a shop you work at, or ask the owner to add this one to your account.',
    );
  });

  it('still reads when the shop is not known', () => {
    expect(loginFailureMessage({ ok: false, reason: 'shop_not_assigned' })).toMatch(
      /^You are not set up to work at that shop\./,
    );
  });

  it('keeps a wrong password as vague as before', () => {
    expect(loginFailureMessage({ ok: false, reason: 'invalid_credentials' }, 'Harbour Road')).toBe(
      'Email address or password is incorrect.',
    );
  });
});
