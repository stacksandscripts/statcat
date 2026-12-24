'use client';

import { ControlledSelect } from '@/components/controlled';
import { useEffect, useRef, useState } from 'react';
import { useBusinessFormat } from '@/components/business-format';
import {
  ExpenseCategoryFields,
  type CategoryOption,
  type PayeeOption,
} from '@/components/expense-category-fields';
import { FinancialAction } from '@/components/financial-action';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { useEntryForm } from '@/components/use-entry-form';
import { useKeptForm } from '@/components/use-kept-form';
import { formatCents, parseMoneyToCents } from '@/lib/money';
import { NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import type { FormState } from '@/app/days/actions';
import { saveMoneyIn, voidMoneyInAction } from './actions';
import { KeyField } from '@/components/key-field';

const EMPTY: FormState = {};

/** The kinds, in the order the form offers them, and what each is. */
const KINDS = [
  ['capital', 'Put in by the owner', 'Your own money paid into the business.'],
  ['borrowed', 'Borrowed', 'A loan the business received. Repaying it is an expense.'],
  [
    'refund',
    'Refund from a supplier',
    'Money a supplier gave back. Profit and loss takes it off the category it was spent under.',
  ],
  [
    'income',
    'Other income',
    'Earned, though not from a sale: rent received, a fee or a commission. Counted as revenue. Say what in the notes.',
  ],
  [
    'other',
    'Other money in',
    'Anything else that came in and is not a sale or income. Say what in the notes.',
  ],
] as const;

function FieldError({ message }: { message: string | undefined }) {
  return message ? (
    <p className="field-error" role="alert">
      {message}
    </p>
  ) : null;
}

/**
 * Records money that came in and is not a sale (migration 0044). A refund
 * asks which supplier and which category it comes off; the other kinds ask
 * for neither.
 */
export function MoneyInForm({
  submissionKey,
  categories,
  payees,
  today,
}: {
  submissionKey: string;
  categories: readonly CategoryOption[];
  payees: readonly PayeeOption[];
  today: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const [kind, setKind] = useState('');
  const ref = useRef<HTMLSelectElement>(null);
  const { state, pending, form, message } = useEntryForm(saveMoneyIn, EMPTY, (data) => {
    const cents = parseMoneyToCents(String(data.get('amount') ?? ''));
    const label = KINDS.find(([value]) => value === data.get('kind'))?.[1];
    return cents.ok && label ? `${label}: ${formatCents(cents.cents, money)}` : null;
  });
  const chosen = KINDS.find(([value]) => value === kind);

  // The form is cleared once an entry is saved, which puts the kind back to
  // "Select kind"; the refund's fields go with it.
  useEffect(() => {
    const node = ref.current?.form;
    if (!node) return;
    const onReset = () => setKind('');
    node.addEventListener('reset', onReset);
    return () => node.removeEventListener('reset', onReset);
  }, []);

  return (
    <form {...form} aria-busy={pending} className="stack entry-form" aria-label="Record money in">
      <ShopField />
      <KeyField value={submissionKey} />
      <fieldset className="entry-fieldset">
        <legend>What came in</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="money-in-date">Date</label>
            <input
              id="money-in-date"
              name="businessDate"
              type="date"
              defaultValue={today}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor="money-in-amount">Amount</label>
            <input
              id="money-in-amount"
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
          <div className="field">
            <label htmlFor="money-in-kind">Kind</label>
            <ControlledSelect
              ref={ref}
              id="money-in-kind"
              name="kind"
              value={kind}
              required
              disabled={pending}
              aria-describedby="money-in-kind-hint"
              onChange={(event) => setKind(event.target.value)}
            >
              {/* Nothing is chosen in advance: the kind decides where profit
                  and loss shows the money. */}
              <option value="" disabled>
                Select kind
              </option>
              {KINDS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </ControlledSelect>
            <p id="money-in-kind-hint" className="muted small">
              {chosen ? chosen[2] : 'Only other income counts as revenue.'}
            </p>
            <FieldError message={state.fieldErrors?.kind} />
          </div>
        </div>
      </fieldset>
      {kind === 'refund' ? (
        <fieldset className="entry-fieldset expense-recipient">
          <legend>Who it is from</legend>
          <div className="fields">
            <ExpenseCategoryFields
              idPrefix="money-in"
              categories={categories}
              staff={[]}
              payees={payees}
              disabled={pending}
              payeeLabel="Supplier"
            />
          </div>
          <FieldError message={state.fieldErrors?.categoryId ?? state.fieldErrors?.payeeId} />
        </fieldset>
      ) : null}
      <div className="field">
        <label htmlFor="money-in-notes">Notes</label>
        <input
          id="money-in-notes"
          name="notes"
          maxLength={NOTES_MAX}
          placeholder={kind === 'borrowed' ? 'Who lent it' : undefined}
          disabled={pending}
        />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Record money in')}
        </button>
      </div>
    </form>
  );
}

/** Voids an entry recorded by mistake, with a reason. */
export function VoidMoneyInForm({ id, version }: { id: number; version: number }) {
  const { state, pending, form } = useKeptForm(voidMoneyInAction, EMPTY);
  return (
    <FinancialAction
      trigger="Void"
      title="Void this entry"
      description="For money in recorded by mistake. It stops counting, and stays on the list as voided. Record it again if only a detail was wrong."
    >
      <form aria-busy={pending} {...form} className="stack" aria-label="Void the entry">
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <div className="field">
          <label htmlFor={`void-money-in-${id}`}>Reason</label>
          <input
            id={`void-money-in-${id}`}
            name="reason"
            minLength={REASON_MIN}
            maxLength={REASON_MAX}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.reason} />
        </div>
        <div className="form-actions">
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Saving…' : 'Void entry'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </FinancialAction>
  );
}
