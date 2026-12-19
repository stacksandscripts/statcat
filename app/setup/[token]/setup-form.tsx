'use client';

import { useActionState } from 'react';
import { completeSetupAction, type SetupState } from './actions';

const INITIAL: SetupState = {};

export function SetupForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(completeSetupAction, INITIAL);

  return (
    <form action={formAction} className="auth-form" aria-label="Choose your password">
      <input type="hidden" name="token" value={token} />

      <label htmlFor="password">New password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={12}
        autoFocus
        disabled={pending}
      />

      <label htmlFor="confirmPassword">Confirm password</label>
      <input
        id="confirmPassword"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        required
        minLength={12}
        disabled={pending}
      />

      <p className="muted small">
        At least 12 characters. Length is what matters; a phrase you can remember beats a short
        password with substitutions in it.
      </p>

      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Set password'}
      </button>
    </form>
  );
}
