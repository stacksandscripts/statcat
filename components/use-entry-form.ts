'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { CONNECTION_LOST_ENTRY, keepOnLostConnection } from './form-connection';
import { focusRefusal } from './focus-refusal';
import { useOpenedVersion } from './use-opened-version';

/** The hidden field an entry form carries its submission key in. */
const SUBMISSION_KEY = 'idempotencyKey';

interface EntryState {
  readonly ok?: boolean;
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
}

/**
 * An entry form that keeps what was typed until it is saved, and says what it
 * saved.
 *
 * Given `action={...}`, React clears a form whenever its action finishes,
 * refused or not, so one bad figure in an eight-field credit sale meant typing
 * all eight again — and the second attempt is where a sale lands on the wrong
 * buyer or date. Here the form submits through onSubmit instead, which React
 * does not follow with a reset, and the form is cleared only once the server
 * says the entry was saved.
 *
 * The confirmation names the entry, from `describe` ("Expense of $42.10
 * (Tab)"), because "Saved." does not answer "did my last one go in?". It goes
 * as soon as anything in the form is typed, so it never sits beside an entry
 * that has not been saved.
 *
 * `action` stays on the form, so it still submits before the page's script has
 * loaded. Anything a component keeps in its own state, such as a running
 * total, is cleared from the form's onReset.
 *
 * A save whose answer is lost on the way back leaves the form as it was,
 * submission key included, so saving again resolves to the entry the first
 * save stored rather than adding a second (see form-connection.ts). The key
 * is held here from then on, because the page's own changes each time it is
 * drawn.
 *
 * A form that changes a record passes its `version` and the `values` it edits
 * as the server has them, and sends the `version` this returns (see
 * use-opened-version.ts).
 */
export function useEntryForm<State extends EntryState>(
  save: (state: Awaited<State>, formData: FormData) => State | Promise<State>,
  initial: Awaited<State>,
  describe?: (formData: FormData) => string | null,
  {
    resetOnSave = true,
    version,
    values = '',
  }: {
    /** False for a form that edits a record: what was saved is what it should go on showing. */
    resetOnSave?: boolean;
    /** The record's version as the page has it, for a form that changes one. */
    version?: number;
    /** What the form edits, as the server has it now. */
    values?: string;
  } = {},
) {
  // The form's own action, for a submission made before the page's script
  // has loaded; once it has, saves go through the guarded copy below.
  const [fallback, action] = useActionState<State, FormData>(save, initial);
  const [reached, dispatch, pending] = useActionState<State, FormData>(
    keepOnLostConnection(save, CONNECTION_LOST_ENTRY),
    initial,
  );
  const state = reached === initial ? fallback : reached;
  const ref = useRef<HTMLFormElement>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [typedSince, setTypedSince] = useState(false);
  const [edited, setEdited] = useState(false);
  const [reply, setReply] = useState(state);

  // A new reply is shown, whatever was typed before it. Done while rendering,
  // as React suggests for state that follows a changed value.
  if (state !== reply) {
    setReply(state);
    setTypedSince(false);
    if (state.ok) setEdited(false);
  }
  const openedVersion = useOpenedVersion(version, values, edited);

  // Each reply is a new object, so this runs once per save that succeeded.
  useEffect(() => {
    if (state.ok && resetOnSave) ref.current?.reset();
  }, [state, resetOnSave]);

  // A refusal puts focus on what to fix (focus-refusal.ts).
  const refused = state !== initial && Boolean(state.error || state.fieldErrors);
  useEffect(() => {
    if (refused) focusRefusal(ref.current);
  }, [state, refused]);

  // The submission key of a save that may have been stored. The page hands
  // the form a new key each time it is drawn, and it is drawn again whenever
  // anything on it is saved or the day changes; saving again with the new key
  // recorded the entry twice. The lost save's key is sent until an answer
  // comes back.
  const sentKey = useRef<string | null>(null);
  const unanswered = useRef<string | null>(null);
  useEffect(() => {
    unanswered.current = state.error === CONNECTION_LOST_ENTRY ? sentKey.current : null;
  }, [state]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    // A dialog's own form, portalled out of this one in the page but still
    // inside it in React's tree, bubbles its submit here (the add-product
    // dialog in a sale). That submission is the dialog's, not this form's.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    // Read now: the fields are disabled while the save is pending, and a
    // disabled field is left out of the form's data.
    const formData = new FormData(
      event.currentTarget,
      (event.nativeEvent as SubmitEvent).submitter,
    );
    if (unanswered.current !== null) formData.set(SUBMISSION_KEY, unanswered.current);
    const key = formData.get(SUBMISSION_KEY);
    sentKey.current = typeof key === 'string' ? key : null;
    setSaved(describe?.(formData) ?? null);
    startTransition(() => dispatch(formData));
  }

  function markEdited() {
    setTypedSince(true);
    setEdited(true);
  }

  return {
    state,
    pending,
    /** The version to send; see use-opened-version.ts. */
    version: openedVersion,
    /** For a change made other than by typing, such as adding a line. */
    markEdited,
    form: { ref, action, onSubmit, onInput: markEdited },
    /** For FormMessage: a refusal stays until the next try; a success goes on typing. */
    message: {
      error: state.error,
      /** Shown by FormMessage where the form has no place of its own for them. */
      fieldErrors: state.fieldErrors,
      ok: Boolean(state.ok) && !typedSince,
      saved,
    },
  };
}
