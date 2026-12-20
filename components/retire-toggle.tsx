'use client';

import type { ReactNode } from 'react';
import { ConfirmAction } from './confirm-action';
import { ShopField } from './shop-field';

/**
 * Retire something from the forms, or bring it back; nothing is deleted.
 * Retiring asks first, in a dialog; bringing back is one button. The form it
 * sends carries `fields` (the row's id and version) and `active`, the state it
 * should end in. Products, variants and the product lists each wrote this out.
 */
export function RetireToggle({
  name,
  active,
  action,
  pending,
  error,
  fields,
  noun,
  confirm,
  cancel = 'Keep it on sale',
  explains,
  keeps = 'Nothing is deleted. Past entries keep it, and you can reactivate it.',
}: {
  /** What is being retired, as a sentence names it: "Size M of House Tee". */
  name: string;
  active: boolean;
  action: (formData: FormData) => void;
  pending: boolean;
  error: string | undefined;
  /** The hidden fields that name the row. */
  fields: ReactNode;
  /** After the verb on the buttons, where a row has several: "Retire size". */
  noun?: string | undefined;
  /** The dialog's confirm button. */
  confirm: string;
  cancel?: string;
  /** What retiring does, in the dialog. */
  explains: string;
  /** What it leaves alone, under that. */
  keeps?: string;
}) {
  const suffix = noun ? ` ${noun}` : '';
  const sent = (
    <>
      {fields}
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
    </>
  );
  const problem = error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
  if (active) {
    return (
      <div className="inline-form">
        <ConfirmAction
          trigger={`Retire${suffix}`}
          triggerClassName="ghost small"
          title={`Retire ${name}?`}
          confirm={confirm}
          cancel={cancel}
          action={action}
          pending={pending}
          fields={sent}
          formLabel={`Retire ${name}`}
        >
          <p>{explains}</p>
          <p className="muted small">{keeps}</p>
        </ConfirmAction>
        {problem}
      </div>
    );
  }
  return (
    <form
      action={action}
      className="inline-form"
      aria-busy={pending}
      aria-label={`Reactivate ${name}`}
    >
      <ShopField />
      {sent}
      <button type="submit" className="ghost small" disabled={pending}>
        {pending ? 'Reactivating…' : `Reactivate${suffix}`}
      </button>
      {problem}
    </form>
  );
}
