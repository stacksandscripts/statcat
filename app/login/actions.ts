'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { assertSameOrigin, requestMeta } from '@/lib/auth/current';
import { login, logout } from '@/lib/auth/service';
import {
  CHALLENGE_COOKIE,
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth/session';
import { CHALLENGE_TTL_MS } from '@/lib/auth/two-step';
import { safeRedirectPath } from '@/lib/auth/redirect';
import { loginFailureMessage } from '@/lib/auth/login-messages';
import { afterSignIn } from '@/lib/shops/sign-in';

/**
 * Longest input worth checking. RFC 5321 caps an address at 320 characters, and
 * a password longer than 256 cannot be set here, so neither can be correct.
 *
 * Refused before anything else happens. Every failed sign-in writes an
 * append-only row the application can never remove, and this action accepts
 * bodies up to the upload limit — so a looping script with multi-megabyte
 * "emails" could fill the disk, and a multi-megabyte password would still be
 * hashed first.
 */
const MAX_EMAIL = 320;
const MAX_PASSWORD = 256;

export interface LoginState {
  readonly error?: string;
}

/**
 * Signs in with an email address and password. Which shop someone is at is
 * asked next, on its own page, and only of an account that works at more than
 * one (lib/shops/sign-in.ts): the form names no shop before the password is
 * known. See loginFailureMessage for the wording of a refusal.
 */
export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  await assertSameOrigin();

  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const next = String(formData.get('next') ?? '/');

  if (!email || !password) {
    return { error: 'Enter your email address and password.' };
  }
  if (email.length > MAX_EMAIL || password.length > MAX_PASSWORD) {
    // The same message as any wrong password: nothing is recorded, and nothing
    // is revealed about why.
    return { error: 'Email address or password is incorrect.' };
  }

  const result = await login(email, password, await requestMeta());
  const store = await cookies();

  if (!result.ok && result.reason === 'second_step') {
    // The password was right; the code is asked for on a page of its own.
    store.set(CHALLENGE_COOKIE, result.challenge, {
      ...sessionCookieOptions,
      maxAge: Math.floor(CHALLENGE_TTL_MS / 1000),
    });
    redirect(`/login/two-step?next=${encodeURIComponent(safeRedirectPath(next))}`);
  }
  if (!result.ok) {
    return { error: loginFailureMessage(result) };
  }

  store.set(SESSION_COOKIE, result.token, {
    ...sessionCookieOptions,
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  });

  // Only this site (see safeRedirectPath), by way of the shop step when the
  // account works at more than one shop.
  redirect(await afterSignIn(result.principal.id, result.token, next));
}

export async function logoutAction(): Promise<void> {
  // Every other mutating action asserts this; a cross-site forced logout is
  // only a nuisance, but the exception was not deliberate.
  await assertSameOrigin();
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  await logout(token, await requestMeta());
  store.delete(SESSION_COOKIE);
  redirect('/login');
}
