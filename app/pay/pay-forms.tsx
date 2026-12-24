'use client';

import { ControlledSelect } from '@/components/controlled';
import { useRef, useState } from 'react';
import { formatCents, centsToDecimal } from '@/lib/money';
import { useBusinessFormat } from '@/components/business-format';
import { describeExpense } from '@/components/entry-summary';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { useEntryForm } from '@/components/use-entry-form';
import { useKeptForm } from '@/components/use-kept-form';
import { ShopChoice } from '@/app/users/user-forms';
import {
  PAY_AMOUNT_LABELS,
  PAY_BASES,
  PAY_BASIS_LABELS,
  PAY_CYCLES,
  PAY_CYCLE_LABELS,
  PAY_KINDS,
  PAY_KIND_LABELS,
  payForUnits,
  periodDays,
  rateSuffix,
  type PayBasis,
  type PayKind,
  type PayPeriod,
  type PayTerms,
} from '@/lib/revenue/pay-terms';
import {
  recordPayAction,
  savePayProfileAction,
  type PayFormState,
  type RecordPayState,
} from './actions';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { KeyField } from '@/components/key-field';

const EMPTY: PayFormState = {};

/** A stored amount as it is typed: whole units and two places, no symbol. */
function amountText(cents: number | null): string {
  if (cents === null) return '';
  return centsToDecimal(cents);
}

export interface PayProfileValues extends PayTerms {
  readonly allShops: boolean;
  readonly shopIds: readonly number[];
  readonly userId: string | null;
}

/**
 * A person's pay profile: what they are usually paid, where they work and
 * their account. Every pay field is optional: someone paid now and then has
 * no usual amount, and a start date is often not known.
 *
 * With one shop there is nothing to choose, so the shops are not shown and
 * the person's are sent as they stand.
 */
export function PayProfileForm({
  person,
  profile,
  shops,
  accounts,
}: {
  person: { id: number; name: string; version: number };
  profile: PayProfileValues;
  shops: readonly { id: number; name: string; retired: boolean }[];
  accounts: readonly { id: string; label: string }[];
}) {
  const { state, pending, form } = useKeptForm(savePayProfileAction, EMPTY);
  const chooseShops = shops.length > 1;
  const [basis, setBasis] = useState<PayBasis>(profile.payBasis ?? 'fixed');

  const problem = (name: string) =>
    state.fieldErrors?.[name] ? (
      <p className="error" id={`pay-${name}-error`}>
        {state.fieldErrors[name]}
      </p>
    ) : null;
  const described = (name: string) =>
    state.fieldErrors?.[name]
      ? { 'aria-invalid': true, 'aria-describedby': `pay-${name}-error` }
      : {};

  return (
    <form
      // Built afresh from what was stored after each save: a select keeps the
      // choice it was first drawn with, so one left in place went back to its
      // old value when the form was cleared, and the next save stored it.
      key={JSON.stringify([person.version, profile])}
      {...form}
      aria-busy={pending}
      className="stack pay-profile-form"
      aria-label={`Pay profile for ${person.name}`}
    >
      <ShopField />
      <input type="hidden" name="id" value={person.id} />
      <input type="hidden" name="version" value={person.version} />

      <fieldset className="entry-fieldset">
        <legend>Usual pay</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="pay-basis">Worked out as</label>
            <ControlledSelect
              id="pay-basis"
              name="basis"
              value={basis}
              onChange={(event) => setBasis(event.target.value as PayBasis)}
              disabled={pending}
              {...described('basis')}
            >
              {PAY_BASES.map((each) => (
                <option key={each} value={each}>
                  {PAY_BASIS_LABELS[each]}
                </option>
              ))}
            </ControlledSelect>
            {problem('basis')}
          </div>
          <div className="field">
            <label htmlFor="pay-amount">{PAY_AMOUNT_LABELS[basis]}</label>
            <input
              id="pay-amount"
              name="pay"
              inputMode="decimal"
              placeholder="0.00"
              defaultValue={amountText(profile.payCents)}
              disabled={pending}
              {...described('pay')}
            />
            {problem('pay')}
          </div>
          <div className="field">
            <label htmlFor="pay-cycle">Paid</label>
            <select
              id="pay-cycle"
              name="cycle"
              defaultValue={profile.payCycle ?? ''}
              disabled={pending}
              {...described('cycle')}
            >
              <option value="">Not set</option>
              {PAY_CYCLES.map((cycle) => (
                <option key={cycle} value={cycle}>
                  {PAY_CYCLE_LABELS[cycle]}
                </option>
              ))}
            </select>
            {problem('cycle')}
          </div>
          <div className="field">
            <label htmlFor="pay-started">First day</label>
            <input
              id="pay-started"
              name="startedOn"
              type="date"
              defaultValue={profile.startedOn ?? ''}
              disabled={pending}
              {...described('startedOn')}
            />
            {problem('startedOn')}
          </div>
          <div className="field">
            <label htmlFor="pay-ended">Last day</label>
            <input
              id="pay-ended"
              name="endedOn"
              type="date"
              defaultValue={profile.endedOn ?? ''}
              disabled={pending}
              {...described('endedOn')}
            />
            {problem('endedOn')}
          </div>
        </div>
      </fieldset>

      {chooseShops ? (
        <ShopChoice
          idPrefix="pay"
          shops={shops}
          allShops={profile.allShops}
          shopIds={profile.shopIds}
          disabled={pending}
          error={state.fieldErrors?.shops}
          help="Salary recorded in a shop can name only the people who work there."
        />
      ) : (
        <>
          {profile.allShops ? <input type="hidden" name="allShops" value="on" /> : null}
          {profile.shopIds.map((id) => (
            <input key={id} type="hidden" name="shops" value={id} />
          ))}
        </>
      )}

      <div className="field">
        <label htmlFor="pay-account">
          Their sign-in account <span className="muted small">optional</span>
        </label>
        <select
          id="pay-account"
          name="userId"
          defaultValue={profile.userId ?? ''}
          disabled={pending}
          {...described('userId')}
        >
          <option value="">No account</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label}
            </option>
          ))}
        </select>
        {problem('userId')}
      </div>

      <div className="form-actions">
        {state.error ? (
          <p className="error" role="alert">
            {state.error}
          </p>
        ) : null}
        {state.notice ? (
          <p className="notice" role="status">
            {state.notice}
          </p>
        ) : null}
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save profile'}
        </button>
      </div>
    </form>
  );
}

const NOTHING_RECORDED: RecordPayState = {};

/**
 * Recording pay for one person, from their Pay page.
 *
 * The same ledger entry the expense forms make, with what they cannot say:
 * what kind of pay it was and the days it was for. Regular pay comes filled
 * in with the person's usual amount and the next period they are due for; a
 * bonus is for no period, so it has none.
 */
export function RecordPayForm({
  submissionKey,
  person,
  categories,
  defaultDate,
  usualPay,
  basis,
  daily,
  period,
  advanceOwed,
}: {
  submissionKey: string;
  person: { id: number; name: string };
  categories: readonly { id: number; name: string }[];
  defaultDate: string;
  usualPay: number | null;
  /** How `usualPay` is meant: a fixed amount, or a rate per day or hour. */
  basis: PayBasis;
  /** Paid daily, so the days due are the days worked unless said otherwise. */
  daily: boolean;
  period: PayPeriod | null;
  /** What the person owes in advances, in cents; the form offers to take some off. */
  advanceOwed: number;
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(
    recordPayAction,
    NOTHING_RECORDED,
    (data) => describeExpense(data, categories, money).replace(/^Expense/, 'Pay'),
  );
  const shopLabel = useShopLabel();
  const [kind, setKind] = useState<PayKind>('regular');
  const problem = (name: string) => <FieldError message={state.fieldErrors?.[name]} />;

  // Someone on a rate is paid for the days or hours worked: typing those
  // fills in the amount, which can still be changed.
  const rated = basis !== 'fixed' && usualPay !== null;
  const unitsNoun = basis === 'hour' ? 'Hours' : 'Days';
  const startingUnits = rated && basis === 'day' && daily && period ? periodDays(period) : null;
  const startingAmount = !rated
    ? amountText(usualPay)
    : startingUnits !== null
      ? amountText(payForUnits(startingUnits, usualPay))
      : '';
  const amount = useRef<HTMLInputElement>(null);
  const fillAmount = (typed: string) => {
    if (!rated || !amount.current || !/^\d{1,4}(\.\d{1,2})?$/.test(typed.trim())) return;
    amount.current.value = amountText(payForUnits(Number(typed), usualPay));
  };

  return (
    <form
      {...form}
      onReset={() => setKind('regular')}
      aria-busy={pending}
      className="stack entry-form record-pay-form"
      aria-label={`Record pay for ${person.name}`}
    >
      <ShopField />
      <KeyField value={submissionKey} />
      <input type="hidden" name="staffId" value={person.id} />
      {categories.length === 1 ? (
        <input type="hidden" name="categoryId" value={categories[0]!.id} />
      ) : null}

      <fieldset className="entry-fieldset">
        <legend>Payment</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor="rp-date">Date paid</label>
            <input
              id="rp-date"
              name="businessDate"
              type="date"
              defaultValue={defaultDate}
              required
              disabled={pending}
            />
            {problem('businessDate')}
          </div>
          {rated && kind === 'regular' ? (
            <div className="field">
              <label htmlFor="rp-units">{unitsNoun} worked</label>
              <input
                id="rp-units"
                name="payUnits"
                inputMode="decimal"
                placeholder="0"
                defaultValue={startingUnits ?? ''}
                onChange={(event) => fillAmount(event.target.value)}
                disabled={pending}
                aria-describedby="rp-units-help"
              />
              <p className="muted small" id="rp-units-help">
                At {formatCents(usualPay, money)}
                {rateSuffix(basis)}. Fills in the amount, which you can still change.
              </p>
              {problem('payUnits')}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="rp-amount">Amount</label>
            <input
              id="rp-amount"
              ref={amount}
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              defaultValue={startingAmount}
              required
              disabled={pending}
            />
            {problem('amountCents')}
          </div>
          <div className="field">
            <label htmlFor="rp-kind">Kind of pay</label>
            <ControlledSelect
              id="rp-kind"
              name="payKind"
              value={kind}
              onChange={(event) => setKind(event.target.value as PayKind)}
              disabled={pending}
            >
              {PAY_KINDS.map((each) => (
                <option key={each} value={each}>
                  {PAY_KIND_LABELS[each]}
                </option>
              ))}
            </ControlledSelect>
            {problem('payKind')}
          </div>
          {categories.length > 1 ? (
            <div className="field">
              <label htmlFor="rp-category">Category</label>
              <select id="rp-category" name="categoryId" required disabled={pending}>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
              {problem('categoryId')}
            </div>
          ) : null}
        </div>
      </fieldset>

      {kind === 'regular' ? (
        <fieldset className="entry-fieldset">
          <legend>Days it is for (optional)</legend>
          <div className="fields">
            <div className="field">
              <label htmlFor="rp-from">First day</label>
              <input
                id="rp-from"
                name="payPeriodStart"
                type="date"
                defaultValue={period?.start ?? ''}
                disabled={pending}
              />
              {problem('payPeriodStart')}
            </div>
            <div className="field">
              <label htmlFor="rp-to">Last day</label>
              <input
                id="rp-to"
                name="payPeriodEnd"
                type="date"
                defaultValue={period?.end ?? ''}
                disabled={pending}
              />
              {problem('payPeriodEnd')}
            </div>
          </div>
          <p className="muted small">
            The next pay falls due after the last day. Left empty, it follows the date paid.
          </p>
        </fieldset>
      ) : null}

      {kind === 'advance' ? (
        <p className="muted small">
          Pay handed over early. Take it off their later pay when you record that pay.
        </p>
      ) : advanceOwed > 0 ? (
        <div className="field">
          <label htmlFor="rp-advance">
            Taken off for advances <span className="muted small">optional</span>
          </label>
          <input
            id="rp-advance"
            name="advanceSettled"
            inputMode="decimal"
            placeholder="0.00"
            disabled={pending}
            aria-describedby="rp-advance-help"
          />
          <p className="muted small" id="rp-advance-help">
            {person.name} owes {formatCents(advanceOwed, money)} in advances. The amount above is
            what you pay now, after taking this off.
          </p>
          {problem('advanceSettledCents')}
        </div>
      ) : null}

      <div className="field">
        <label htmlFor="rp-notes">Notes</label>
        <input id="rp-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
      </div>
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Recording…' : shopLabel('Record pay')}
        </button>
      </div>
    </form>
  );
}
