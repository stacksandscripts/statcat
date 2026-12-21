'use client';

import { useState } from 'react';
import { useBusinessFormat } from '@/components/business-format';
import { FinancialAction } from '@/components/financial-action';
import { FieldError } from '@/components/field-error';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { useEntryForm } from '@/components/use-entry-form';
import { useKeptForm } from '@/components/use-kept-form';
import { formatCents, parseMoneyToCents, centsToDecimal } from '@/lib/money';
import { tillVerdictText } from '@/lib/revenue/till-verdict';
import { NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { saveTillCheck, voidTillCheckAction, type FormState } from '../actions';
import { KeyField } from '@/components/key-field';

const EMPTY: FormState = {};

const FIELDS = [
  ['float', 'Cash at the start', 'floatCents', 'What was in the till before the day’s trade.'],
  ['cashIn', 'Cash taken', 'cashInCents', 'Cash from sales and payments, not card or transfer.'],
  ['cashOut', 'Cash paid out', 'cashOutCents', 'Expenses, refunds or anything else paid from it.'],
  ['counted', 'Cash counted', 'countedCents', 'What is in the till now.'],
] as const;

/**
 * Records the day's till check (migration 0047): four figures of cash, with
 * what the till should hold and how far the count is from it shown as they
 * are typed. The database works the saved figures out again for itself.
 */
export function TillCheckForm({
  businessDate,
  submissionKey,
  startCents,
  disabled,
}: {
  businessDate: string;
  submissionKey: string;
  /** The cash the till was last counted with, offered as today's start. */
  startCents: number | null;
  disabled: boolean;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const format = (cents: number) => formatCents(cents, money);
  const blank = {
    float: startCents === null ? '' : centsToDecimal(startCents),
    cashIn: '',
    cashOut: '',
    counted: '',
  };
  const [typed, setTyped] = useState<Record<string, string>>(blank);
  const { state, pending, form, message } = useEntryForm(saveTillCheck, EMPTY, (data) => {
    const counted = parseMoneyToCents(String(data.get('counted') ?? ''));
    return counted.ok ? `Till check, ${format(counted.cents)} counted` : 'Till check';
  });

  const cents = (field: string) => {
    const parsed = parseMoneyToCents(typed[field] || '0');
    return parsed.ok ? parsed.cents : null;
  };
  const start = cents('float');
  const taken = cents('cashIn');
  const paid = cents('cashOut');
  const counted = cents('counted');
  const expected = start === null || taken === null || paid === null ? null : start + taken - paid;
  const difference =
    expected === null || counted === null || typed.counted === '' ? null : counted - expected;

  return (
    <form
      {...form}
      onReset={() => setTyped(blank)}
      aria-busy={pending}
      className="stack entry-form"
      aria-label="Check the till"
    >
      <ShopField />
      <input type="hidden" name="businessDate" value={businessDate} />
      <KeyField value={submissionKey} />
      <div className="fields">
        {FIELDS.map(([field, label, key, hint]) => (
          <div className="field" key={field}>
            <label htmlFor={`till-${field}`}>{label}</label>
            <input
              id={`till-${field}`}
              name={field}
              inputMode="decimal"
              placeholder="0.00"
              value={typed[field] ?? ''}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setTyped((current) => ({ ...current, [field]: value }));
              }}
              required={field === 'cashIn' || field === 'counted'}
              disabled={disabled || pending}
              aria-describedby={`till-${field}-hint`}
            />
            <p id={`till-${field}-hint`} className="muted small">
              {hint}
            </p>
            <FieldError message={state.fieldErrors?.[key]} name={field} />
          </div>
        ))}
      </div>
      <dl className="recorded-figures till-sum" aria-live="polite">
        <div>
          <dt>Should be in the till</dt>
          <dd>{expected === null ? '—' : format(expected)}</dd>
        </div>
        <div>
          <dt>Result</dt>
          <dd>{difference === null ? '—' : tillVerdictText(difference, format)}</dd>
        </div>
      </dl>
      <div className="field">
        <label htmlFor="till-notes">Notes</label>
        <input
          id="till-notes"
          name="notes"
          maxLength={NOTES_MAX}
          placeholder="Why it is over or short, if known"
          disabled={disabled || pending}
        />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={disabled || pending}>
          {pending ? 'Saving…' : shopLabel('Record till check')}
        </button>
      </div>
    </form>
  );
}

/** Voids a till check recorded wrongly, so the till can be counted again. */
export function VoidTillCheckForm({
  id,
  version,
  businessDate,
}: {
  id: number;
  version: number;
  businessDate: string;
}) {
  const { state, pending, form } = useKeptForm(voidTillCheckAction, EMPTY);
  return (
    <FinancialAction
      trigger="Void"
      title="Void this till check"
      description="For a check recorded with a wrong figure. It stops counting, and the till can be checked again for the day."
    >
      <form aria-busy={pending} {...form} className="stack" aria-label="Void the till check">
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="businessDate" value={businessDate} />
        <div className="field">
          <label htmlFor={`void-till-${id}`}>Reason</label>
          <input
            id={`void-till-${id}`}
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
            {pending ? 'Saving…' : 'Void till check'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </FinancialAction>
  );
}
