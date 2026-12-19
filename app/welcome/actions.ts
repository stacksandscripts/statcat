'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta } from '@/lib/auth/current';
import { SESSION_ABSOLUTE_MS, SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth/session';
import {
  checkSetupCode,
  completeFirstRun,
  reservedCategoryNames,
  SETUP_CODE_MESSAGES,
  setupNeeded,
} from '@/lib/setup/first-run';
import { normalizeSetupCode } from '@/lib/setup/setup-code';
import { parseWelcome } from '@/lib/setup/welcome-input';
import type { WelcomeStep } from '@/lib/setup/welcome-limits';

/**
 * The /welcome page's two actions: checking the setup code before the rest of
 * the page opens, and saving the whole setup at the end.
 *
 * Neither trusts the page. The code is checked again, and counted, when the
 * setup is saved; and both send to sign in once any account exists.
 */

export interface WelcomeState {
  /** Bumped on every reply, so the page can tell a new one from the last. */
  readonly seq: number;
  readonly error?: string;
  /** The step to show: where the refusal is, or the next one. */
  readonly step?: WelcomeStep;
  readonly fieldErrors?: Record<string, string>;
}

/** Longest code worth checking; anything longer cannot be one. */
const MAX_CODE = 40;

export async function checkCodeAction(
  prev: WelcomeState,
  formData: FormData,
): Promise<WelcomeState> {
  await assertSameOrigin();
  if (!(await setupNeeded())) redirect('/login');

  const typed = String(formData.get('code') ?? '');
  // Not shaped like a code: refused without costing a try.
  if (typed.length > MAX_CODE || !normalizeSetupCode(typed)) {
    const message = 'Type the 12-character code shown when the install finished.';
    return { seq: prev.seq + 1, step: 'code', fieldErrors: { code: message } };
  }
  const status = await checkSetupCode(typed, await requestMeta());
  if (status === 'done') redirect('/login');
  if (status !== 'ok') {
    const message = SETUP_CODE_MESSAGES[status];
    return { seq: prev.seq + 1, step: 'code', fieldErrors: { code: message } };
  }
  return { seq: prev.seq + 1, step: 'business' };
}

export async function completeWelcomeAction(
  prev: WelcomeState,
  formData: FormData,
): Promise<WelcomeState> {
  await assertSameOrigin();
  if (!(await setupNeeded())) redirect('/login');

  const parsed = parseWelcome(formData, await reservedCategoryNames());
  if (!parsed.ok) {
    return {
      seq: prev.seq + 1,
      step: parsed.step,
      error: 'Check the highlighted fields.',
      fieldErrors: parsed.fieldErrors,
    };
  }

  const result = await completeFirstRun(parsed.input, await requestMeta());
  if (!result.ok) {
    if (result.status === 'done') redirect('/login');
    const message = SETUP_CODE_MESSAGES[result.status];
    return { seq: prev.seq + 1, step: 'code', fieldErrors: { code: message } };
  }

  const store = await cookies();
  store.set(SESSION_COOKIE, result.token, {
    ...sessionCookieOptions,
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  });
  // Every page names the business and formats its money.
  revalidatePath('/', 'layout');
  redirect('/');
}
