'use client';

import { useKeptForm } from '@/components/use-kept-form';
import { useState } from 'react';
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
import { formatCents, parseMoneyToCents } from '@/lib/money';
import { payBillAction, paySupplierAction, saveSupplierBill, voidBillAction } from './actions';
import type { FormState } from '@/app/days/actions';
import { NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/**
 * A bill from a supplier: the day on it, when it is due, how much, who sent
 * it and what it was for. The supplier is chosen from those paid under the
 * category, as on an expense, because paying the bill files expenses there.
 */
export function BillForm({
  submissionKey,
  categories,
  payees,
  today,
  defaultDue,
}: {
  submissionKey: string;
  categories: readonly CategoryOption[];
  payees: readonly PayeeOption[];
  today: string;
  defaultDue: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const { state, pending, form, message } = useEntryForm(saveSupplierBill, EMPTY, (data) => {
    const cents = parseMoneyToCents(String(data.get('amount') ?? ''));
    const supplier = payees.find((payee) => String(payee.id) === data.get('payeeId'));
    return cents.ok
      ? `Bill of ${formatCents(cents.cents, money)}${supplier ? ` from ${supplier.name}` : ''}`
      : null;
  });

  return (
    <form {...form} aria-busy={pending} className="stack entry-form" aria-label="Record a bill">
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <fieldset className="entry-fieldset">
        <legend>Bill details</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="bill-date">Dated</label>
            <input
              id="bill-date"
              name="businessDate"
              type="date"
              defaultValue={today}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor="bill-due">Due</label>
            <input
              id="bill-due"
              name="dueDate"
              type="date"
              defaultValue={defaultDue}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.dueDate} />
          </div>
          <div className="field">
            <label htmlFor="bill-amount">Amount</label>
            <input
              id="bill-amount"
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
          <div className="field">
            <label htmlFor="bill-reference">Bill number</label>
            <input
              id="bill-reference"
              name="reference"
              maxLength={60}
              placeholder="Optional"
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.reference} />
          </div>
        </div>
      </fieldset>
      <fieldset className="entry-fieldset expense-recipient">
        <legend>Who it is from</legend>
        <div className="fields">
          <ExpenseCategoryFields
            idPrefix="bill"
            categories={categories}
            staff={[]}
            payees={payees}
            disabled={pending}
            payeeLabel="Supplier"
          />
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="bill-notes">Notes</label>
        <input id="bill-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Record bill')}
        </button>
      </div>
    </form>
  );
}

/**
 * Pays some or all of what is left on a bill: an expense on the day the money
 * went out. The amount starts at what is left.
 */
export function PayBillForm({
  billId,
  billDate,
  openCents,
  today,
  submissionKey,
}: {
  billId: number;
  billDate: string;
  openCents: number;
  today: string;
  submissionKey: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const { state, pending, form, message } = useEntryForm(payBillAction, EMPTY, (data) => {
    const cents = parseMoneyToCents(String(data.get('amount') ?? ''));
    return cents.ok ? `Payment of ${formatCents(cents.cents, money)}` : null;
  });
  // Typed as the form reads money: whole units, a point, two digits of cents.
  const left = `${Math.trunc(openCents / 100)}.${String(openCents % 100).padStart(2, '0')}`;

  return (
    <FinancialAction
      trigger="Pay"
      title="Pay this bill"
      description={`${formatCents(openCents, money)} is left to pay. A payment is recorded as an expense on the day the money went out.`}
    >
      <form {...form} aria-busy={pending} className="stack entry-form" aria-label="Pay the bill">
        <ShopField />
        <input type="hidden" name="idempotencyKey" value={submissionKey} />
        <input type="hidden" name="billId" value={billId} />
        <div className="fields">
          <div className="field">
            <label htmlFor="pay-date">Paid on</label>
            <input
              id="pay-date"
              name="businessDate"
              type="date"
              defaultValue={today < billDate ? billDate : today}
              min={billDate}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor="pay-amount">Amount</label>
            <input
              id="pay-amount"
              name="amount"
              inputMode="decimal"
              defaultValue={left}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="pay-notes">Notes</label>
          <input
            id="pay-notes"
            name="notes"
            maxLength={NOTES_MAX}
            placeholder="How it was paid"
            disabled={pending}
          />
        </div>
        <FormMessage {...message} />
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Record payment')}
          </button>
        </div>
      </form>
    </FinancialAction>
  );
}

/**
 * Pays toward what a supplier is owed (the owner, 2026-12-06): one amount, put
 * against their bills oldest first, as one pays down a running tab. Each part
 * is an expense in its bill's category on the day the money went out.
 */
export function PaySupplierForm({
  suppliers,
  today,
  submissionKey,
}: {
  suppliers: readonly { id: number; name: string; owedCents: number }[];
  today: string;
  submissionKey: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const [chosen, setChosen] = useState('');
  const { state, pending, form, message } = useEntryForm(paySupplierAction, EMPTY, (data) => {
    const cents = parseMoneyToCents(String(data.get('amount') ?? ''));
    const supplier = suppliers.find((each) => String(each.id) === data.get('payeeId'));
    return cents.ok
      ? `Paid ${formatCents(cents.cents, money)}${supplier ? ` to ${supplier.name}` : ''}`
      : null;
  });
  const owed = suppliers.find((each) => String(each.id) === chosen)?.owedCents;

  return (
    <form
      {...form}
      // What the supplier is owed is shown for the one chosen; a reset clears the choice.
      onReset={() => setChosen('')}
      aria-busy={pending}
      className="stack entry-form"
      aria-label="Pay a supplier"
    >
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <div className="fields">
        <div className="field">
          <label htmlFor="supplier-payee">Supplier</label>
          <select
            id="supplier-payee"
            name="payeeId"
            defaultValue=""
            required
            disabled={pending}
            onChange={(event) => setChosen(event.target.value)}
          >
            <option value="" disabled>
              Select supplier
            </option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name} · {formatCents(supplier.owedCents, money)} owed
              </option>
            ))}
          </select>
          <FieldError message={state.fieldErrors?.payeeId} />
        </div>
        <div className="field">
          <label htmlFor="supplier-date">Paid on</label>
          <input
            id="supplier-date"
            name="businessDate"
            type="date"
            defaultValue={today}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.businessDate} />
        </div>
        <div className="field">
          <label htmlFor="supplier-amount">Amount</label>
          <input
            id="supplier-amount"
            name="amount"
            inputMode="decimal"
            placeholder="0.00"
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.amountCents} />
        </div>
      </div>
      <p className="muted small" aria-live="polite">
        {owed === undefined
          ? 'It pays their oldest bills first.'
          : `${formatCents(owed, money)} owed. It pays their oldest bills first.`}
      </p>
      <div className="field">
        <label htmlFor="supplier-notes">Notes</label>
        <input
          id="supplier-notes"
          name="notes"
          maxLength={NOTES_MAX}
          placeholder="How it was paid"
          disabled={pending}
        />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Record payment')}
        </button>
      </div>
    </form>
  );
}

/** Voids a bill entered by mistake, for an administrator or the owner. */
export function VoidBillForm({
  id,
  version,
  businessDate,
}: {
  id: number;
  version: number;
  businessDate: string;
}) {
  const { state, pending, form } = useKeptForm(voidBillAction, EMPTY);
  return (
    <FinancialAction
      trigger="Void bill"
      title="Void this bill"
      description="For a bill entered by mistake. It stops counting as owed. A bill with payments cannot be voided until they are."
    >
      <form aria-busy={pending} {...form} className="stack" aria-label="Void the bill">
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="businessDate" value={businessDate} />
        <div className="field">
          <label htmlFor={`void-bill-${id}`}>Reason</label>
          <input
            id={`void-bill-${id}`}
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
            {pending ? 'Voiding…' : 'Void bill'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </FinancialAction>
  );
}
