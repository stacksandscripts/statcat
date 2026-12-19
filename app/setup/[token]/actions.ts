'use server';

import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta } from '@/lib/auth/current';
import { redeemSetupToken } from '@/lib/auth/service';
import { validatePasswordStrength } from '@/lib/auth/password';
import { localPasswordWords } from '@/lib/auth/password-words';

export interface SetupState {
  readonly error?: string;
}

/**
 * Redeems a setup link by setting the account's password.
 *
 * The token arrives in a hidden field, which is client input, so it is resolved
 * again here rather than trusted from the page that rendered it. Resolving is
 * also what enforces expiry and suspension at the moment of use rather than at
 * the moment the page was opened — a link left sitting in a browser tab does
 * not become valid again.
 *
 * Every failure reads the same, so the form cannot be used to learn whether a
 * token or an account exists.
 */
export async function completeSetupAction(
  _prev: SetupState,
  formData: FormData,
): Promise<SetupState> {
  await assertSameOrigin();

  const token = String(formData.get('token') ?? '');
  const password = String(formData.get('password') ?? '');
  const confirmPassword = String(formData.get('confirmPassword') ?? '');

  if (!password) {
    return { error: 'Choose a password.' };
  }
  if (password !== confirmPassword) {
    return { error: 'The passwords do not match.' };
  }
  const problem = validatePasswordStrength(password, await localPasswordWords());
  if (problem) {
    return { error: problem };
  }

  // Matches the link, sets the password, spends the link, clears any lockout
  // and revokes every existing session, all in one statement's transaction, so
  // two submissions of one link cannot both set a password.
  const redeemed = await redeemSetupToken(token, password, await requestMeta());
  if (!redeemed) {
    return { error: 'This link is no longer valid. Ask for a new one.' };
  }

  redirect('/login?ready=1');
}
