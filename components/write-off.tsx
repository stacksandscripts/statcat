'use client';

import type { ReactNode } from 'react';
import { REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { ReviewedForm } from './financial-action';
import { FormMessage } from './form-message';
import { ShopField } from './shop-field';
import { useKeptForm } from './use-kept-form';

interface WriteOffState {
  readonly error?: string;
  readonly fieldErrors?: Record<string, string>;
  readonly ok?: boolean;
}

/**
 * Gives up on money that was really owed and will not be paid: a reason, then
 * a review that says what it gives up, then the write-off. A debt from a
 * credit sale and a cash loan each had this form; they differ only in their
 * words and in the hidden fields that name the row, passed as children.
 */
export function WriteOff({
  save,
  reviewTitle,
  reviewDescription,
  formLabel,
  reasonLabel,
  children,
}: {
  save: (state: WriteOffState, formData: FormData) => Promise<WriteOffState>;
  reviewTitle: string;
  reviewDescription: string;
  /** The form's accessible name: "Write off the loan to …". */
  formLabel: string;
  /** The reason field's accessible name: "Reason for writing off …". */
  reasonLabel: string;
  /** The hidden fields that name the row, and anything said above the reason. */
  children: ReactNode;
}) {
  const { state, pending, form } = useKeptForm(save, EMPTY);

  return (
    <ReviewedForm reviewTitle={reviewTitle} reviewDescription={reviewDescription}>
      <form aria-busy={pending} {...form} className="void-form" aria-label={formLabel}>
        <ShopField />
        {children}
        <label className="field">
          <span>Reason</span>
          <input
            name="reason"
            minLength={REASON_MIN}
            maxLength={REASON_MAX}
            aria-label={reasonLabel}
            disabled={pending}
            required
          />
        </label>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Writing off…' : 'Write off'}
        </button>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </ReviewedForm>
  );
}

const EMPTY: WriteOffState = {};
