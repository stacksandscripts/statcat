'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { assertSameOrigin, requestMeta, requireUser } from '@/lib/auth/current';
import { beginTwoStep, confirmTwoStep, turnOffTwoStep } from '@/lib/auth/two-step';
import { SESSION_COOKIE } from '@/lib/auth/session';

/**
 * Setting up and turning off two-step sign-in for the signed-in account.
 *
 * skipTwoStepGate: a role that must have it is sent here by the gate, so the
 * gate must not bounce it out again. The password gate still applies, so a
 * borrowed password is replaced before an authenticator is tied to it.
 */
const OPTIONS = { skipTwoStepGate: true } as const;

export async function beginTwoStepAction(): Promise<void> {
  await assertSameOrigin();
  const user = await requireUser('/account/security', OPTIONS);
  await beginTwoStep(user.id);
  revalidatePath('/account/security');
}

export interface ConfirmTwoStepState {
  readonly error?: string;
  /** Shown once, straight after set-up. Never stored anywhere readable. */
  readonly recoveryCodes?: readonly string[];
}

export async function confirmTwoStepAction(
  _prev: ConfirmTwoStepState,
  formData: FormData,
): Promise<ConfirmTwoStepState> {
  await assertSameOrigin();
  const user = await requireUser('/account/security', OPTIONS);
  const code = String(formData.get('code') ?? '').trim();
  if (!code) return { error: 'Enter the six-digit code your app shows.' };
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
  const codes = await confirmTwoStep(user.id, code.slice(0, 32), token, await requestMeta());
  if (!codes) {
    return {
      error:
        'That code is not right. Check the app is showing the entry you just added, and that this device’s clock is right.',
    };
  }
  return { recoveryCodes: codes };
}

export interface TurnOffTwoStepState {
  readonly error?: string;
}

export async function turnOffTwoStepAction(
  _prev: TurnOffTwoStepState,
  formData: FormData,
): Promise<TurnOffTwoStepState> {
  await assertSameOrigin();
  const user = await requireUser('/account/security', OPTIONS);
  const code = String(formData.get('code') ?? '').trim();
  if (!code) return { error: 'Enter a code from your app, or a recovery code.' };
  const done = await turnOffTwoStep(user.id, code.slice(0, 32), await requestMeta());
  if (done === 'locked') {
    return { error: 'Too many wrong codes. Wait 15 minutes, then try again.' };
  }
  if (done !== 'off') return { error: 'That code is not right.' };
  // Every session of the account ended with it, this one included.
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login?two-step-off=1');
}
