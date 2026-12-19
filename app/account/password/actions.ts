'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta, requireUser } from '@/lib/auth/current';
import { changeOwnPassword } from '@/lib/auth/service';
import { validatePasswordStrength } from '@/lib/auth/password';
import { localPasswordWords } from '@/lib/auth/password-words';
import { SESSION_COOKIE } from '@/lib/auth/session';

export interface ChangePasswordState {
  readonly error?: string;
}

/**
 * Changes the signed-in user's own password.
 *
 * Succeeding signs them out. setPassword revokes every session for the account,
 * including this one, which is the point: if the reason for changing it is that
 * someone else has a session, leaving that session alive would make the change
 * decorative. They sign in again with the new password.
 */
export async function changePasswordAction(
  _prev: ChangePasswordState,
  formData: FormData,
): Promise<ChangePasswordState> {
  await assertSameOrigin();
  // skipPasswordGate: a user who must change their password is precisely the
  // one submitting this form, so the gate must not bounce them out of it.
  const user = await requireUser('/account/password', {
    skipPasswordGate: true,
    skipTwoStepGate: true,
  });

  const currentPassword = String(formData.get('currentPassword') ?? '');
  const newPassword = String(formData.get('newPassword') ?? '');
  const confirmPassword = String(formData.get('confirmPassword') ?? '');

  if (!currentPassword || !newPassword) {
    return { error: 'Fill in your current password and the new one twice.' };
  }
  // No password longer than 256 can be set, so a longer "current password" is
  // wrong without hashing it.
  if (currentPassword.length > 256) {
    return { error: 'Your current password is incorrect.' };
  }
  if (newPassword !== confirmPassword) {
    return { error: 'The new passwords do not match.' };
  }
  if (newPassword === currentPassword) {
    return { error: 'The new password must be different from the current one.' };
  }
  const problem = validatePasswordStrength(newPassword, await localPasswordWords());
  if (problem) {
    return { error: problem };
  }

  const outcome = await changeOwnPassword(
    user.id,
    currentPassword,
    newPassword,
    await requestMeta(),
  );
  if (outcome === 'locked') {
    return {
      error: 'Too many wrong passwords. Wait 15 minutes, then try again.',
    };
  }
  if (outcome !== 'changed') {
    return { error: 'Your current password is incorrect.' };
  }

  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login?changed=1');
}
