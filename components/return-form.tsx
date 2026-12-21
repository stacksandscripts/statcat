'use client';

import { useKeptForm } from '@/components/use-kept-form';
import { useState } from 'react';
import { useBusinessFormat } from '@/components/business-format';
import { FinancialAction } from '@/components/financial-action';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { useEntryForm } from '@/components/use-entry-form';
import { formatCents } from '@/lib/money';
import { formatDay } from '@/lib/reporting/days';
import { refundFor, type LineReturned } from '@/lib/revenue/refund';
import { saveSaleReturn, voidSaleReturnAction } from '@/app/days/return-actions';
import type { FormState } from '@/app/days/actions';
import { REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { KeyField } from '@/components/key-field';

const EMPTY: FormState = {};

/** One sale line as the return form needs it. */
export interface ReturnableLine {
  saleKind: 'bulk' | 'deferred';
  saleId: number;
  saleDate: string;
  /** What was sold, in words: "Harbour Roast (QP)". */
  goods: string;
  quantity: number;
  /** The line after its discount, and its tax. */
  totalCents: number;
  taxCents: number;
  /** A charge (delivery, a fee) is not stock, so nothing goes back on the shelf. */
  charge: boolean;
  /** A credit sale's buyer, for "Off what they owe". */
  buyerName?: string | null;
  returned: LineReturned;
}

/**
 * Goods brought back (migration 0029): how many of the line, the day they
 * came back, how the money goes back, whether they go back on the shelf, and
 * why. The refund is the database's to work out; it is shown here, worked out
 * the same way, before saving.
 */
export function ReturnForm({
  line,
  today,
  submissionKey,
}: {
  line: ReturnableLine;
  today: string;
  submissionKey: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const left = line.quantity - line.returned.quantity;
  const [count, setCount] = useState(left === 1 ? 1 : 0);
  const { state, pending, form, message } = useEntryForm(saveSaleReturn, EMPTY, (data) => {
    const n = Number(data.get('quantity'));
    return `${line.charge ? 'Refund' : 'Return'} of ${n} × ${line.goods}`;
  });
  if (left <= 0) return null;
  const refund = count > 0 && count <= left ? refundFor(line, line.returned, count) : null;
  const id = `return-${line.saleKind}-${line.saleId}`;
  // A charge (delivery, a fee) is not goods: nothing comes back, it is refunded.
  const verb = line.charge ? 'Refund' : 'Return';

  return (
    <FinancialAction
      trigger={verb}
      title={`${verb} ${line.goods}`}
      description={`Sold ${line.quantity} on ${formatDay(line.saleDate)}${
        line.returned.quantity > 0 ? `, ${line.returned.quantity} already back` : ''
      }. The refund is this line's share, after any discount, with its tax.`}
    >
      <form
        {...form}
        // The refund shown is for the number typed; a reset clears it too.
        onReset={() => setCount(left === 1 ? 1 : 0)}
        aria-busy={pending}
        className="stack entry-form"
        aria-label={`${verb} ${line.goods}`}
      >
        <ShopField />
        <KeyField value={submissionKey} />
        <input type="hidden" name="saleKind" value={line.saleKind} />
        <input type="hidden" name="saleId" value={line.saleId} />
        <div className="fields">
          <div className="field">
            <label htmlFor={`${id}-date`}>{line.charge ? 'Refunded on' : 'Came back on'}</label>
            <input
              id={`${id}-date`}
              name="businessDate"
              type="date"
              defaultValue={today < line.saleDate ? line.saleDate : today}
              min={line.saleDate}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-quantity`}>How many</label>
            <input
              id={`${id}-quantity`}
              name="quantity"
              type="number"
              inputMode="numeric"
              min={1}
              max={left}
              step={1}
              defaultValue={left === 1 ? 1 : undefined}
              onChange={(event) => setCount(Number(event.target.value) || 0)}
              required
              disabled={pending}
            />
            <p className="muted small">
              {left === line.quantity ? `Up to ${left}` : `Up to ${left} of ${line.quantity}`}
            </p>
            <FieldError message={state.fieldErrors?.quantity} />
          </div>
          {line.saleKind === 'deferred' ? (
            <div className="field">
              <label htmlFor={`${id}-method`}>Refund</label>
              <select
                id={`${id}-method`}
                name="refundMethod"
                defaultValue="account"
                disabled={pending}
                aria-describedby={`${id}-method-hint`}
              >
                <option value="account">Off what {line.buyerName ?? 'the buyer'} owes</option>
                <option value="cash">Paid back</option>
              </select>
              <p className="muted small" id={`${id}-method-hint`}>
                Any part of it past what is still owed is paid back, up to what was paid.
              </p>
            </div>
          ) : (
            <input type="hidden" name="refundMethod" value="cash" />
          )}
          <div className="field">
            <label htmlFor={`${id}-reason`}>
              {line.charge ? 'Why it is refunded' : 'Why it came back'}
            </label>
            <input id={`${id}-reason`} name="reason" maxLength={200} required disabled={pending} />
            <FieldError message={state.fieldErrors?.reason} />
          </div>
        </div>
        {line.charge ? null : (
          <label className="small" htmlFor={`${id}-restock`}>
            <input
              id={`${id}-restock`}
              name="restock"
              type="checkbox"
              defaultChecked
              disabled={pending}
            />{' '}
            Put it back on the shelf
          </label>
        )}
        <p className="muted small" aria-live="polite">
          {refund
            ? `Refund ${formatCents(refund.cents + refund.taxCents, money)}${
                refund.taxCents > 0 ? `, ${formatCents(refund.taxCents, money)} of it tax` : ''
              }.`
            : 'Enter how many came back to see the refund.'}
        </p>
        <FormMessage {...message} />
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Record return')}
          </button>
        </div>
      </form>
    </FinancialAction>
  );
}

/** Voids a return, for an administrator or the owner, with a reason. */
export function VoidReturnForm({
  id,
  version,
  businessDate,
  goods,
}: {
  id: number;
  version: number;
  businessDate: string;
  goods: string;
}) {
  const { state, pending, form } = useKeptForm(voidSaleReturnAction, EMPTY);
  return (
    <FinancialAction
      trigger="Void"
      title={`Void the return of ${goods}`}
      description="The refund stops counting, and anything put back on the shelf comes off it again."
    >
      <form aria-busy={pending} {...form} className="stack" aria-label="Void the return">
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="businessDate" value={businessDate} />
        <div className="field">
          <label htmlFor={`void-return-${id}`}>Reason</label>
          <input
            id={`void-return-${id}`}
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
            {pending ? 'Voiding…' : 'Void return'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </FinancialAction>
  );
}
