'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { CONNECTION_LOST, keepOnLostConnection } from './form-connection';
import { focusRefusal } from './focus-refusal';
import { useOpenedVersion } from './use-opened-version';

interface KeptState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
}

/**
 * A settings or list form that keeps what was typed when a save is refused.
 *
 * Given `action={...}` alone, React clears a form whenever its action
 * finishes, refused or not, so one bad field in the business settings put
 * every other change back to what was stored, beside an error about a value
 * no longer shown. Submitting from onSubmit does not; the form is cleared only
 * once a save succeeds, as before. `action` stays on the form, so it still
 * submits before the page's script has loaded. useEntryForm does the same for
 * entry forms, with a confirmation that names the entry.
 *
 * A save whose answer is lost on the way back leaves the form as it was and
 * says so (see form-connection.ts).
 *
 * A form that changes a record passes its `version` and the `values` it edits
 * as the server has them, and sends the `version` this returns (see
 * use-opened-version.ts).
 */
export function useKeptForm<State extends KeptState>(
  save: (state: Awaited<State>, formData: FormData) => State | Promise<State>,
  initial: Awaited<State>,
  {
    version,
    values = '',
  }: {
    /** The record's version as the page has it, for a form that changes one. */
    version?: number;
    /** What the form edits, as the server has it now. */
    values?: string;
  } = {},
) {
  const [fallback, action] = useActionState<State, FormData>(save, initial);
  const [reached, dispatch, pending] = useActionState<State, FormData>(
    keepOnLostConnection(save, CONNECTION_LOST),
    initial,
  );
  const state = reached === initial ? fallback : reached;
  const ref = useRef<HTMLFormElement>(null);
  const [edited, setEdited] = useState(false);
  const [reply, setReply] = useState(state);
  const succeeded = state !== initial && !state.error && !state.fieldErrors;

  if (state !== reply) {
    setReply(state);
    if (succeeded) setEdited(false);
  }
  const openedVersion = useOpenedVersion(version, values, edited);

  // Each reply is a new object, so this runs once per save that succeeded.
  useEffect(() => {
    if (succeeded) ref.current?.reset();
  }, [state, succeeded]);

  // A refusal puts focus on what to fix (focus-refusal.ts).
  const refused = state !== initial && Boolean(state.error || state.fieldErrors);
  useEffect(() => {
    if (refused) focusRefusal(ref.current);
  }, [state, refused]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    // A dialog's own form, portalled out of this one, still bubbles here.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    // Read now: the fields are disabled while the save is pending, and a
    // disabled field is left out of the form's data.
    const formData = new FormData(
      event.currentTarget,
      (event.nativeEvent as SubmitEvent).submitter,
    );
    startTransition(() => dispatch(formData));
  }

  return {
    state,
    pending,
    /** The version to send; see use-opened-version.ts. */
    version: openedVersion,
    form: { ref, action, onSubmit, onInput: () => setEdited(true) },
  };
}
