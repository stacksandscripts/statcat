'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import Link from 'next/link';
import { loginAction, type LoginState } from './actions';

const INITIAL: LoginState = {};

/** Who someone is, and nothing else: the shop is asked after, of those who have a choice. */
export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const password = useRef<HTMLInputElement>(null);

  // Given `action={...}` alone, React clears the form whenever its action
  // finishes, so a mistyped password meant typing the email again too.
  // Submitting from onSubmit does not; `action` stays so the form still works
  // before the page's script has loaded.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Read now: the fields are disabled while it is pending.
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  // A refusal keeps the email and asks for the password again.
  useEffect(() => {
    if (!state.error || !password.current) return;
    password.current.value = '';
    password.current.focus();
  }, [state]);

  return (
    <form action={formAction} onSubmit={onSubmit} className="auth-form">
      <input type="hidden" name="next" value={next} />

      <label htmlFor="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        required
        autoFocus
        disabled={pending}
      />

      <label htmlFor="password">Password</label>
      <input
        ref={password}
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        disabled={pending}
      />

      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>

      <p className="muted small signin-aside">
        <Link href="/login/forgot">Forgot your password?</Link>
      </p>
    </form>
  );
}
