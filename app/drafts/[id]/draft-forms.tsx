'use client';

import { useActionState } from 'react';
import { ConfirmAction } from '@/components/confirm-action';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { confirmExpenseDraftAction, discardDraftAction, type DraftFormState } from '../actions';

const EMPTY: DraftFormState = {};

function Refusal({ state }: { state: DraftFormState }) {
  return state.error ? (
    <p className="error" role="alert">
      {state.error}
    </p>
  ) : null;
}

/** Saving a drafted expense as it stands: the person has read it above. */
export function ConfirmExpenseDraftForm({ draftId }: { draftId: number }) {
  const [state, action, pending] = useActionState(confirmExpenseDraftAction, EMPTY);
  const shopLabel = useShopLabel();
  return (
    <form action={action} className="stack" aria-label="Save the drafted expense">
      <ShopField />
      <input type="hidden" name="draft" value={draftId} />
      <Refusal state={state} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Record this expense')}
        </button>
      </div>
    </form>
  );
}

/** Discarding a draft: it stays in the list as discarded, with the note. */
export function DiscardDraftForm({ draftId }: { draftId: number }) {
  const [state, action, pending] = useActionState(discardDraftAction, EMPTY);
  const id = `draft-${draftId}-note`;
  return (
    <div className="draft-discard">
      <ConfirmAction
        trigger="Discard the draft"
        triggerClassName="secondary"
        title="Discard this draft?"
        confirm="Discard draft"
        cancel="Keep the draft"
        action={action}
        pending={pending}
        formLabel="Discard the draft"
        fields={
          <>
            <input type="hidden" name="draft" value={draftId} />
            <div className="field draft-discard-note">
              <label htmlFor={id}>Note (optional)</label>
              <input id={id} name="note" maxLength={300} autoComplete="off" />
            </div>
          </>
        }
      >
        <p>Nothing is saved, and the draft cannot be used again.</p>
      </ConfirmAction>
      <Refusal state={state} />
    </div>
  );
}
