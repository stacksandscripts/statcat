import { describe, expect, it } from 'vitest';
import {
  AccountNotFoundError,
  DuplicateEmailError,
  LastOwnerError,
  NotPermittedError,
  translateAccountError,
} from '@/lib/auth/errors';

/** A database refusal, shaped the way node-postgres delivers one. */
function pgError(code: string, message?: string): Error & { code: string } {
  return Object.assign(new Error(message ?? 'database said no'), { code });
}

describe('translateAccountError', () => {
  it('turns a refused privilege into a NotPermittedError', () => {
    expect(() => translateAccountError(pgError('42501'))).toThrow(NotPermittedError);
  });

  it('carries the database message through, because the refusals differ', () => {
    // "Only the owner may create an account" and "an administrator may not
    // suspend an owner" are different refusals, and the person reading one can
    // act on the difference.
    expect(() =>
      translateAccountError(pgError('42501', 'An administrator may not suspend an owner.')),
    ).toThrow('An administrator may not suspend an owner.');
  });

  it('falls back to a general message when the database gave none', () => {
    const error = Object.assign(new Error(''), { code: '42501' });
    expect(() => translateAccountError(error)).toThrow(
      'Your role cannot do this, so nothing was saved. Ask an administrator or the owner.',
    );
  });

  it('turns a unique violation into a duplicate email', () => {
    expect(() => translateAccountError(pgError('23505'))).toThrow(DuplicateEmailError);
  });

  it('turns a check violation into the last-owner refusal', () => {
    expect(() => translateAccountError(pgError('23514'))).toThrow(LastOwnerError);
  });

  it('names the remedy in the last-owner message', () => {
    expect(() => translateAccountError(pgError('23514'))).toThrow(/promote another account/i);
  });

  it('turns a missing row into an account-not-found', () => {
    expect(() => translateAccountError(pgError('P0002'))).toThrow(AccountNotFoundError);
  });

  it('does not claim 23001, which several guards share', () => {
    // 23001 is restrict_violation, raised by the hard-delete guard and by the
    // append-only guards over revenue_audit, activity_log and auth_events.
    // Neither translator claims it now: the revenue one stopped in migration
    // 0020, which gave the closed-period guard a code of its own. Borrowing a
    // shared code is how a refusal ends up reporting an unrelated cause.
    const error = pgError('23001', 'some restrict violation');
    expect(() => translateAccountError(error)).toThrow(error);
  });

  it('rethrows an unrecognised code untouched, rather than guessing', () => {
    const error = pgError('40P01', 'deadlock detected');
    try {
      translateAccountError(error);
      expect.unreachable('should have thrown');
    } catch (thrown) {
      // The same object, not a lookalike: a message invented for an error
      // nobody anticipated would be a guess presented as an explanation.
      expect(thrown).toBe(error);
    }
  });

  it('rethrows things that are not database errors at all', () => {
    const plain = new Error('something else went wrong');
    expect(() => translateAccountError(plain)).toThrow(plain);
    expect(() => translateAccountError('a string')).toThrow();
    expect(() => translateAccountError(null)).toThrow();
  });
});
