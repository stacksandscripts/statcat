'use client';

import { useActionState } from 'react';
import { twoStepAction, type TwoStepState } from './actions';

const INITIAL: TwoStepState = {};

export function TwoStepForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(twoStepAction, INITIAL);

  return (
    <form action={formAction} className="auth-form">
      <input type="hidden" name="next" value={next} />

      <label htmlFor="code">Code</label>
      <input
        id="code"
        name="code"
        type="text"
        inputMode="text"
        autoComplete="one-time-code"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={32}
        required
        autoFocus
        disabled={pending}
      />
      <p className="muted small">
        The six digits your authenticator app shows now. Lost your phone? Enter one of your recovery
        codes instead.
      </p>

      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Checking…' : 'Continue'}
      </button>
    </form>
  );
}
