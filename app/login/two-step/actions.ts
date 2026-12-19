'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta } from '@/lib/auth/current';
import { answerChallenge } from '@/lib/auth/service';
import { loginFailureMessage } from '@/lib/auth/login-messages';
import {
  CHALLENGE_COOKIE,
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth/session';
import { afterSignIn } from '@/lib/shops/sign-in';
import { countOf } from '@/lib/count';

export interface TwoStepState {
  readonly error?: string;
}

/**
 * The second step of signing in: a code from the authenticator app, or a
 * recovery code. The sign-in it finishes is the one in the challenge cookie,
 * set when the password was right; nothing on this form says whose it is.
 */
export async function twoStepAction(
  _prev: TwoStepState,
  formData: FormData,
): Promise<TwoStepState> {
  await assertSameOrigin();
  const code = String(formData.get('code') ?? '').trim();
  const next = String(formData.get('next') ?? '/');
  if (!code) return { error: 'Enter the code from your authenticator app.' };
  if (code.length > 32) return { error: 'That code is not right.' };

  const store = await cookies();
  const result = await answerChallenge(
    store.get(CHALLENGE_COOKIE)?.value,
    code,
    await requestMeta(),
  );

  if (!result.ok) {
    switch (result.reason) {
      case 'wrong_code':
        return {
          error: `That code is not right. ${countOf(result.attemptsLeft, 'try', 'tries')} left before you sign in again.`,
        };
      case 'challenge_ended':
        store.delete(CHALLENGE_COOKIE);
        redirect('/login?again=1');
      default:
        return { error: loginFailureMessage(result) };
    }
  }

  store.delete(CHALLENGE_COOKIE);
  store.set(SESSION_COOKIE, result.token, {
    ...sessionCookieOptions,
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  });
  // The password step asked no shop: it is asked next (lib/shops/sign-in.ts).
  redirect(await afterSignIn(result.principal.id, result.token, next));
}
