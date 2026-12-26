'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ShopField } from '@/components/shop-field';

/**
 * What the go-ahead button says while the work runs: its own verb, so
 * "Retire Mill Lane" reads "Retiring…" rather than a vague "Working…" at the
 * one moment a person checks they pressed the right button.
 */
const BUSY: Record<string, string> = {
  Retire: 'Retiring…',
  Merge: 'Merging…',
  Suspend: 'Suspending…',
  Revoke: 'Revoking…',
  Disconnect: 'Disconnecting…',
  Discard: 'Discarding…',
  Remove: 'Removing…',
  End: 'Ending…',
  Update: 'Starting…',
};

export function busyLabel(confirm: string): string {
  return BUSY[confirm.split(' ')[0] ?? ''] ?? 'Working…';
}

/**
 * A step that takes something away from someone asks first.
 *
 * The button on the page only opens this; the form that does the work is
 * inside the dialog, so a slip of the hand on the page changes nothing. The
 * dialog names who it is about and says what will happen, and it opens with
 * the way out focused, so Enter backs away instead of going ahead.
 */
export function ConfirmAction({
  trigger,
  title,
  children,
  confirm,
  cancel,
  action,
  pending,
  fields,
  disabled = false,
  formLabel,
  triggerClassName = 'secondary danger',
  formId,
  tone = 'danger',
}: {
  /** The button on the page. */
  trigger: string;
  /** The question, naming who or what it is about. */
  title: string;
  /** What will happen, in plain words. */
  children: ReactNode;
  /** The button that goes ahead. It names the person too. */
  confirm: string;
  /** The button that backs away. */
  cancel: string;
  /** The work itself. Left out when `formId` names a form on the page. */
  action?: (payload: FormData) => void;
  pending: boolean;
  /** The form's hidden fields. The shop is already said; leave it out. */
  fields?: ReactNode;
  disabled?: boolean;
  formLabel?: string;
  /** How the button on the page is dressed; a row in a table wants it small. */
  triggerClassName?: string;
  /**
   * A form on the page that holds a choice to be made first, such as what to
   * merge into. The question opens only once that form is complete, and the
   * button that goes ahead submits it.
   */
  formId?: string;
  /** "plain" for a step worth asking about that takes nothing away. */
  tone?: 'danger' | 'plain';
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasPending = useRef(false);
  const id = useId();

  // Once the work is done the answer shows on the page, so the dialog goes.
  useEffect(() => {
    if (wasPending.current && !pending) dialog.current?.close();
    wasPending.current = pending;
  }, [pending]);

  const buttons = (
    <>
      <button
        type="button"
        className="secondary"
        autoFocus
        disabled={pending}
        onClick={() => dialog.current?.close()}
      >
        {cancel}
      </button>
      <button
        type="submit"
        form={formId}
        className={tone === 'danger' ? 'confirm-dialog-go' : undefined}
        disabled={pending}
      >
        {pending ? busyLabel(confirm) : confirm}
      </button>
    </>
  );

  return (
    <>
      <button
        ref={opener}
        type="button"
        className={triggerClassName}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          const outer = formId ? document.getElementById(formId) : null;
          if (outer instanceof HTMLFormElement && !outer.reportValidity()) return;
          dialog.current?.showModal();
        }}
      >
        {trigger}
      </button>
      <dialog
        ref={dialog}
        className="financial-dialog confirm-dialog"
        aria-labelledby={id}
        aria-describedby={`${id}-what`}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        onClose={() => opener.current?.focus()}
      >
        <div className="financial-dialog-head">
          <div>
            <p className="eyebrow">Please confirm</p>
            <h2 id={id}>{title}</h2>
          </div>
        </div>
        <div className="financial-dialog-body stack">
          <div id={`${id}-what`} className="confirm-dialog-what">
            {children}
          </div>
          {formId ? (
            <div className="form-actions">{buttons}</div>
          ) : (
            <form
              action={action}
              aria-busy={pending}
              aria-label={formLabel}
              className="form-actions"
            >
              {/* Said here once, so no caller can leave it out: the action
                  refuses a save into any shop but the one the page was
                  opened for. */}
              <ShopField />
              {fields}
              {buttons}
            </form>
          )}
        </div>
      </dialog>
    </>
  );
}
