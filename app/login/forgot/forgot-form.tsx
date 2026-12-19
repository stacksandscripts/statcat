'use client';

import { startTransition, useActionState, type FormEvent } from 'react';
import { forgotAction, type ForgotState } from './actions';

const INITIAL: ForgotState = {};

/** `minutes`: how long an emailed link lasts (EMAILED_RESET_TTL_MS). */
export function ForgotForm({ minutes }: { minutes: number }) {
  const [state, formAction, pending] = useActionState(forgotAction, INITIAL);

  if (state.sent) {
    return (
      <p className="notice" role="status">
        If that address has an account here, a link to choose a new password is on its way. It works
        once, within {minutes} minutes. Nothing arrived? Check spam, or ask the owner or an
        administrator.
      </p>
    );
  }

  // Submitted from onSubmit, so a refusal keeps the address that was typed;
  // `action` stays for a submission made before the page's script has loaded.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  return (
    <form action={formAction} onSubmit={onSubmit} className="auth-form">
      <label htmlFor="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        maxLength={320}
        required
        autoFocus
        disabled={pending}
      />
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" disabled={pending}>
        {pending ? 'Sending…' : 'Email me a link'}
      </button>
    </form>
  );
}
