'use client';

import { useBusinessFormat } from '@/components/business-format';
import {
  ExpenseCategoryFields,
  type CategoryOption,
  type PayeeOption,
} from '@/components/expense-category-fields';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import { describeExpense } from '@/components/entry-summary';
import { saveExpense, type FormState } from '@/app/days/actions';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { KeyField } from '@/components/key-field';

const EMPTY: FormState = {};

/**
 * Recording an expense without leaving the expenses page.
 *
 * The same server action the day page uses, with the date as a visible field
 * rather than fixed by the route. Previously the page that is entirely about
 * expenses was the one place you could not add one.
 */
export function QuickExpenseForm({
  submissionKey,
  categories,
  staff,
  payees,
  defaultDate,
}: {
  submissionKey: string;
  categories: CategoryOption[];
  staff: { id: number; name: string }[];
  payees: readonly PayeeOption[];
  defaultDate: string;
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveExpense, EMPTY, (data) =>
    describeExpense(data, categories, money),
  );
  const shopLabel = useShopLabel();

  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack entry-form entry-form-quick-expense"
      aria-label="Record an expense"
    >
      <ShopField />
      {/* One key per render, so a double-click resolves to the entry the first
          attempt created rather than adding a second. */}
      <KeyField value={submissionKey} />

      <fieldset className="entry-fieldset">
        <legend>Expense details</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="qx-date">Date</label>
            <input
              id="qx-date"
              name="businessDate"
              type="date"
              defaultValue={defaultDate}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor="qx-amount">Amount</label>
            <input
              id="qx-amount"
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
        </div>
      </fieldset>

      <fieldset className="entry-fieldset expense-recipient">
        <legend>Payment details</legend>
        <div className="fields">
          <ExpenseCategoryFields
            idPrefix="qx"
            categories={categories}
            staff={staff}
            payees={payees}
            disabled={pending}
          />
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="qx-notes">Notes</label>
        <input id="qx-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Record expense')}
        </button>
      </div>
    </form>
  );
}
