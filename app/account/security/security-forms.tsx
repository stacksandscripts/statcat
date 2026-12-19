'use client';

import { useActionState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  confirmTwoStepAction,
  turnOffTwoStepAction,
  type ConfirmTwoStepState,
  type TurnOffTwoStepState,
} from './actions';

const CONFIRM_INITIAL: ConfirmTwoStepState = {};
const TURN_OFF_INITIAL: TurnOffTwoStepState = {};

/**
 * The code that proves the app holds the secret, then the recovery codes,
 * once. `children` is the QR code and key, shown only until set-up finishes.
 */
export function ConfirmTwoStepForm({ children }: { children: ReactNode }) {
  const [state, formAction, pending] = useActionState(confirmTwoStepAction, CONFIRM_INITIAL);

  if (state.recoveryCodes) {
    return (
      <div className="recovery-codes">
        <p role="status">
          <strong>Two-step sign-in is on.</strong> Keep these recovery codes somewhere safe, away
          from your phone. Each one signs you in once if you lose the app. They are not shown again.
        </p>
        <ol className="recovery-code-list" aria-label="Recovery codes">
          {state.recoveryCodes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ol>
        <Link href="/" className="button">
          I have saved them
        </Link>
      </div>
    );
  }

  return (
    <div className="two-step-setup">
      {children}
      <form action={formAction} className="auth-form">
        <label htmlFor="setup-code">Code from the app</label>
        <input
          id="setup-code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={32}
          required
          disabled={pending}
        />
        {state.error ? (
          <p className="error" role="alert">
            {state.error}
          </p>
        ) : null}
        <button type="submit" disabled={pending}>
          {pending ? 'Checking…' : 'Turn on two-step sign-in'}
        </button>
      </form>
    </div>
  );
}

export function TurnOffTwoStepForm({ required }: { required: boolean }) {
  const [state, formAction, pending] = useActionState(turnOffTwoStepAction, TURN_OFF_INITIAL);

  return (
    <form action={formAction} className="auth-form">
      <p className="muted small">
        {required
          ? 'Your role must use two-step sign-in, so turning it off asks you to set up an app again at your next sign-in. Do this to move to a new phone.'
          : 'Turning it off signs you out everywhere. You will sign in with your password alone.'}
      </p>
      <label htmlFor="off-code">Code from the app, or a recovery code</label>
      <input
        id="off-code"
        name="code"
        type="text"
        autoComplete="one-time-code"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={32}
        required
        disabled={pending}
      />
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Turning off…' : 'Turn off two-step sign-in'}
      </button>
    </form>
  );
}
