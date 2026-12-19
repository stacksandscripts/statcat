'use client';

import { useActionState } from 'react';
import { changePasswordAction, type ChangePasswordState } from './actions';

const INITIAL: ChangePasswordState = {};

export function PasswordForm() {
  const [state, formAction, pending] = useActionState(changePasswordAction, INITIAL);

  return (
    <form action={formAction} className="auth-form" aria-label="Change your password">
      <label htmlFor="currentPassword">Current password</label>
      <input
        id="currentPassword"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        required
        autoFocus
        disabled={pending}
      />

      <label htmlFor="newPassword">New password</label>
      <input
        id="newPassword"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        required
        minLength={12}
        disabled={pending}
      />

      <label htmlFor="confirmPassword">Confirm new password</label>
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
        {pending ? 'Changing…' : 'Change password'}
      </button>
    </form>
  );
}
