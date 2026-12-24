'use client';

import { ControlledCheckbox } from '@/components/controlled';
import { useActionState, useRef, useState } from 'react';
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
import { useFormReset } from '@/components/use-form-reset';
import { useKeptForm } from '@/components/use-kept-form';
import { formatCents, parseMoneyToCents, centsToDecimal } from '@/lib/money';
import { BILL_CYCLES, type BillCycle } from '@/lib/revenue/schemas';
import {
  addAllDueBillsAction,
  addScheduledBillAction,
  pauseBillScheduleAction,
  saveBillSchedule,
  skipBillPeriodAction,
  updateBillScheduleAction,
  voidBillSkipAction,
} from './schedule-actions';
import type { FormState } from '@/app/days/actions';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { KeyField } from '@/components/key-field';

const EMPTY: FormState = {};

const CYCLE_LABELS: Record<BillCycle, string> = {
  weekly: 'Weekly',
  fortnightly: 'Every two weeks',
  monthly: 'Monthly',
  quarterly: 'Every three months',
  yearly: 'Yearly',
};

/** Cents as the money field reads them: whole units, a point, two digits. */
function typed(cents: number): string {
  return centsToDecimal(cents);
}

/** A schedule as its form shows it, for one being changed. */
export interface ScheduleValues {
  readonly id: number;
  readonly version: number;
  readonly categoryId: number;
  readonly payeeId: number;
  readonly cycle: BillCycle;
  readonly firstDate: string;
  readonly endsOn: string | null;
  readonly dueDays: number;
  readonly amountCents: number | null;
  readonly paidAutomatically: boolean;
  readonly notes: string | null;
  /** A period was added or skipped, so its cycle and first date are fixed. */
  readonly used: boolean;
}

function ScheduleFields({
  idPrefix,
  categories,
  payees,
  today,
  values,
  pending,
  fieldErrors,
}: {
  idPrefix: string;
  categories: readonly CategoryOption[];
  payees: readonly PayeeOption[];
  today: string;
  values: ScheduleValues | null;
  pending: boolean;
  fieldErrors: Record<string, string> | undefined;
}) {
  const amountVaries = values ? values.amountCents === null : false;
  const [varies, setVaries] = useState(amountVaries);
  const howMuch = useRef<HTMLFieldSetElement>(null);
  // Goes with the other fields when the form is cleared after a save.
  useFormReset(howMuch, () => setVaries(amountVaries));
  const fixed = values?.used ?? false;
  const id = (name: string) => `${idPrefix}-${name}`;

  return (
    <>
      <fieldset className="entry-fieldset expense-recipient">
        <legend>Who it is from</legend>
        <div className="fields">
          <ExpenseCategoryFields
            idPrefix={idPrefix}
            categories={categories}
            staff={[]}
            payees={payees}
            disabled={pending}
            payeeLabel="From"
            {...(values
              ? { initialCategoryId: values.categoryId, initialPayeeId: values.payeeId }
              : {})}
          />
        </div>
        <FieldError message={fieldErrors?.categoryId ?? fieldErrors?.payeeId} />
      </fieldset>
      <fieldset className="entry-fieldset">
        <legend>When it comes</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor={id('cycle')}>How often</label>
            <select
              id={id('cycle')}
              name={fixed ? undefined : 'cycle'}
              defaultValue={values?.cycle ?? 'monthly'}
              required
              disabled={pending || fixed}
            >
              {BILL_CYCLES.map((cycle) => (
                <option key={cycle} value={cycle}>
                  {CYCLE_LABELS[cycle]}
                </option>
              ))}
            </select>
            {fixed ? <input type="hidden" name="cycle" value={values!.cycle} /> : null}
            <FieldError message={fieldErrors?.cycle} />
          </div>
          <div className="field">
            <label htmlFor={id('first')}>First bill on</label>
            <input
              id={id('first')}
              name={fixed ? undefined : 'firstDate'}
              type="date"
              defaultValue={values?.firstDate ?? today}
              required
              disabled={pending || fixed}
            />
            {fixed ? <input type="hidden" name="firstDate" value={values!.firstDate} /> : null}
            <FieldError message={fieldErrors?.firstDate} />
          </div>
          <div className="field">
            <label htmlFor={id('due')}>Due after (days)</label>
            <input
              id={id('due')}
              name="dueDays"
              type="number"
              inputMode="numeric"
              min={0}
              max={365}
              step={1}
              defaultValue={values?.dueDays ?? 0}
              required
              disabled={pending}
            />
            <FieldError message={fieldErrors?.dueDays} />
          </div>
          <div className="field">
            <label htmlFor={id('ends')}>Last bill on or before</label>
            <input
              id={id('ends')}
              name="endsOn"
              type="date"
              defaultValue={values?.endsOn ?? ''}
              disabled={pending}
            />
            <FieldError message={fieldErrors?.endsOn} />
          </div>
        </div>
        {fixed ? (
          <p className="muted small">
            How often it comes and its first date are fixed once a bill has been added or a period
            skipped. To change them, set a last date here and set up a new one.
          </p>
        ) : (
          <p className="muted small">
            A bill on the 29th, 30th or 31st falls on the last day of a shorter month. Leave the
            last date empty if it carries on.
          </p>
        )}
      </fieldset>
      <fieldset ref={howMuch} className="entry-fieldset">
        <legend>How much</legend>
        <div className="fields">
          <div className="field">
            <label htmlFor={id('amount')}>Usual amount</label>
            <input
              id={id('amount')}
              name="amount"
              inputMode="decimal"
              placeholder={varies ? 'Typed in each time' : '0.00'}
              defaultValue={values && values.amountCents !== null ? typed(values.amountCents) : ''}
              required={!varies}
              disabled={pending || varies}
            />
            <FieldError message={fieldErrors?.amountCents} />
          </div>
        </div>
        <div className="schedule-options">
          <label className="schedule-option" htmlFor={id('varies')}>
            <ControlledCheckbox
              id={id('varies')}
              name="amountVaries"
              checked={varies}
              onChange={(event) => setVaries(event.target.checked)}
              disabled={pending}
            />
            <span>
              <strong>Amount varies</strong>
              <span className="muted small">Typed in when each bill is added.</span>
            </span>
          </label>
          <label className="schedule-option" htmlFor={id('automatic')}>
            <input
              id={id('automatic')}
              type="checkbox"
              name="paidAutomatically"
              defaultChecked={values?.paidAutomatically ?? false}
              disabled={pending || varies}
            />
            <span>
              <strong>Paid automatically</strong>
              <span className="muted small">
                By direct debit or card. Adding a bill also records its payment on the day it is
                due.
              </span>
            </span>
          </label>
        </div>
        <FieldError message={fieldErrors?.paidAutomatically} />
      </fieldset>
      <div className="field">
        <label htmlFor={id('notes')}>Notes</label>
        <input
          id={id('notes')}
          name="notes"
          maxLength={NOTES_MAX}
          defaultValue={values?.notes ?? ''}
          disabled={pending}
        />
      </div>
    </>
  );
}

/** Sets up a repeating bill, for an administrator or the owner. */
export function NewScheduleForm({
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
  const shopLabel = useShopLabel();
  const { state, pending, form, message } = useEntryForm(saveBillSchedule, EMPTY, (data) => {
    const payee = payees.find((each) => String(each.id) === data.get('payeeId'));
    return payee ? `Repeating bill from ${payee.name}` : 'Repeating bill';
  });
  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack entry-form"
      aria-label="Set up a repeating bill"
    >
      <ShopField />
      <KeyField value={submissionKey} />
      <ScheduleFields
        idPrefix="schedule"
        categories={categories}
        payees={payees}
        today={today}
        values={null}
        pending={pending}
        fieldErrors={state.fieldErrors}
      />
      <div className="form-actions">
        <FormMessage {...message} />
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : shopLabel('Set up repeating bill')}
        </button>
      </div>
    </form>
  );
}

/** Changes a repeating bill; bills already added keep what they were added with. */
export function EditScheduleForm({
  submissionKey,
  categories,
  payees,
  today,
  values,
  label,
}: {
  submissionKey: string;
  categories: readonly CategoryOption[];
  payees: readonly PayeeOption[];
  today: string;
  values: ScheduleValues;
  label: string;
}) {
  const { state, pending, form } = useKeptForm(updateBillScheduleAction, EMPTY);
  return (
    <FinancialAction
      trigger="Edit"
      title={`Change ${label}`}
      description="Bills added from now on follow the change. Bills already added keep their amount, supplier and dates."
    >
      <form
        // Built afresh from what was stored after each save, so its selects
        // show the saved choice and not the one they were first drawn with.
        key={values.version}
        {...form}
        aria-busy={pending}
        className="stack entry-form"
        aria-label={`Change ${label}`}
      >
        <ShopField />
        <input type="hidden" name="id" value={values.id} />
        <input type="hidden" name="version" value={values.version} />
        <KeyField value={submissionKey} />
        <ScheduleFields
          idPrefix={`schedule-${values.id}`}
          categories={categories}
          payees={payees}
          today={today}
          values={values}
          pending={pending}
          fieldErrors={state.fieldErrors}
        />
        <div className="form-actions">
          <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </FinancialAction>
  );
}

/** Pauses a repeating bill from today, or resumes it. */
export function PauseScheduleButton({
  id,
  version,
  paused,
  label,
}: {
  id: number;
  version: number;
  paused: boolean;
  label: string;
}) {
  const [state, action, pending] = useActionState(pauseBillScheduleAction, EMPTY);
  return (
    <form action={action} aria-busy={pending} className="inline-form">
      <ShopField />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      {paused ? <input type="hidden" name="resume" value="true" /> : null}
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Saving…' : paused ? 'Resume' : 'Pause'}
        <span className="visually-hidden"> {label}</span>
      </button>
      <FieldError message={state.error} />
    </form>
  );
}

/** A period that has come due, as the due list offers it. */
export interface DueBillValues {
  readonly scheduleId: number;
  readonly payee: string;
  readonly periodDate: string;
  readonly periodLabel: string;
  readonly dueDate: string;
  readonly dueLabel: string;
  readonly amountCents: number | null;
  readonly paidAutomatically: boolean;
}

/**
 * Adds one period of a repeating bill. The amount starts at the usual one,
 * or is typed when it varies; one paid automatically is recorded as the bill
 * and its payment together.
 */
export function AddDueBillForm({
  bill,
  submissionKey,
}: {
  bill: DueBillValues;
  submissionKey: string;
}) {
  const money = useBusinessFormat();
  const shopLabel = useShopLabel();
  const { state, pending, form, message } = useEntryForm(addScheduledBillAction, EMPTY, (data) => {
    const cents = parseMoneyToCents(String(data.get('amount') ?? ''));
    return cents.ok ? `Bill of ${formatCents(cents.cents, money)} from ${bill.payee}` : null;
  });
  const key = `${bill.scheduleId}-${bill.periodDate}`;
  const automatic = bill.paidAutomatically && bill.amountCents !== null;

  return (
    <FinancialAction
      trigger={automatic ? 'Record paid' : 'Add'}
      title={`${bill.payee}, ${bill.periodLabel}`}
      eyebrow="Repeating bill"
      description={
        automatic
          ? `Records the bill of ${formatCents(bill.amountCents!, money)} and its payment on ${bill.dueLabel}, the day it was taken.`
          : 'Adds the bill as owed. Pay it from the bill, or with Pay supplier.'
      }
    >
      <form
        {...form}
        aria-busy={pending}
        className="stack entry-form"
        aria-label={`Record bill: ${bill.payee}, ${bill.periodLabel}`}
      >
        <ShopField />
        <KeyField value={submissionKey} />
        <input type="hidden" name="scheduleId" value={bill.scheduleId} />
        <input type="hidden" name="periodDate" value={bill.periodDate} />
        {automatic ? (
          <>
            <input type="hidden" name="amount" value={typed(bill.amountCents!)} />
            <input type="hidden" name="dueDate" value={bill.dueDate} />
          </>
        ) : (
          <div className="fields">
            <div className="field">
              <label htmlFor={`due-amount-${key}`}>Amount</label>
              <input
                id={`due-amount-${key}`}
                name="amount"
                inputMode="decimal"
                placeholder="0.00"
                defaultValue={bill.amountCents === null ? '' : typed(bill.amountCents)}
                required
                disabled={pending}
              />
              <FieldError message={state.fieldErrors?.amountCents} />
            </div>
            <div className="field">
              <label htmlFor={`due-date-${key}`}>Due</label>
              <input
                id={`due-date-${key}`}
                name="dueDate"
                type="date"
                min={bill.periodDate}
                defaultValue={bill.dueDate}
                required
                disabled={pending}
              />
              <FieldError message={state.fieldErrors?.dueDate} />
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor={`due-reference-${key}`}>Bill number</label>
          <input
            id={`due-reference-${key}`}
            name="reference"
            maxLength={60}
            placeholder="Optional"
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.reference} />
        </div>
        <div className="form-actions">
          <FormMessage {...message} />
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : shopLabel(automatic ? 'Record bill and payment' : 'Record bill')}
          </button>
        </div>
      </form>
    </FinancialAction>
  );
}

/** Passes over one period that has come due, with why. */
export function SkipDueBillForm({ bill }: { bill: DueBillValues }) {
  const { state, pending, form } = useKeptForm(skipBillPeriodAction, EMPTY);
  const key = `${bill.scheduleId}-${bill.periodDate}`;
  return (
    <FinancialAction
      trigger="Skip"
      title={`Skip ${bill.payee}, ${bill.periodLabel}`}
      eyebrow="Repeating bill"
      description="For a period with no bill: waived, or paid some other way. It stops being listed as due."
    >
      <form
        {...form}
        aria-busy={pending}
        className="stack"
        aria-label={`Skip bill: ${bill.payee}, ${bill.periodLabel}`}
      >
        <ShopField />
        <input type="hidden" name="scheduleId" value={bill.scheduleId} />
        <input type="hidden" name="periodDate" value={bill.periodDate} />
        <div className="field">
          <label htmlFor={`skip-reason-${key}`}>Reason</label>
          <input
            id={`skip-reason-${key}`}
            name="reason"
            maxLength={200}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.reason} />
        </div>
        <div className="form-actions">
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Skipping…' : 'Skip this bill'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </FinancialAction>
  );
}

/** Adds every due bill whose amount is known, in one go. */
export function AddAllDueButton({ count }: { count: number }) {
  const [state, action, pending] = useActionState(addAllDueBillsAction, EMPTY);
  return (
    <form action={action} aria-busy={pending} className="inline-form">
      <ShopField />
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Adding…' : `Add all ${count}`}
      </button>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

/** A period passed over, as the list of skips shows it. */
export interface SkippedValues {
  readonly periodDate: string;
  readonly periodLabel: string;
  readonly reason: string;
}

/** Takes back one skipped period, with why: it is listed as due again. */
function TakeBackSkipForm({ scheduleId, skip }: { scheduleId: number; skip: SkippedValues }) {
  const { state, pending, form } = useKeptForm(voidBillSkipAction, EMPTY);
  const key = `${scheduleId}-${skip.periodDate}`;
  return (
    <li className="stack">
      <p>
        <strong>{skip.periodLabel}</strong> <span className="muted">· {skip.reason}</span>
      </p>
      <form
        {...form}
        aria-busy={pending}
        className="stack"
        aria-label={`Undo skip of ${skip.periodLabel}`}
      >
        <ShopField />
        <input type="hidden" name="scheduleId" value={scheduleId} />
        <input type="hidden" name="periodDate" value={skip.periodDate} />
        <div className="field">
          <label htmlFor={`unskip-reason-${key}`}>Why it is taken back</label>
          <input
            id={`unskip-reason-${key}`}
            name="reason"
            maxLength={500}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.reason} />
        </div>
        <div className="form-actions">
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Undoing…' : 'Undo skip'}
          </button>
        </div>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </li>
  );
}

/**
 * The periods of a repeating bill that were skipped, each of which an
 * administrator or the owner may take back when it was skipped by mistake.
 */
export function SkippedPeriodsButton({
  scheduleId,
  label,
  skips,
}: {
  scheduleId: number;
  label: string;
  skips: readonly SkippedValues[];
}) {
  return (
    <FinancialAction
      trigger={`Skipped (${skips.length})`}
      title={`Skipped: ${label}`}
      eyebrow="Repeating bill"
      description="A period taken back is listed as due again, to add or skip. The skip stays in the history."
    >
      <ul className="stack skip-list">
        {skips.map((skip) => (
          <TakeBackSkipForm key={skip.periodDate} scheduleId={scheduleId} skip={skip} />
        ))}
      </ul>
    </FinancialAction>
  );
}
