'use client';

import { useActionState, useId, useState } from 'react';
import {
  categoryPayAction,
  categoryOutsideProfitAction,
  categoryStockAction,
  createAction,
  mergeAction,
  payeeCategoriesAction,
  renameAction,
  reorderAction,
  retireAction,
  saveBuyerDetailsAction,
  type ReferenceFormState,
} from './actions';
import type { BuyerDetails } from '@/lib/revenue/buyers';
import { ShopField } from '@/components/shop-field';
import { ConfirmAction } from '@/components/confirm-action';
import { useKeptForm } from '@/components/use-kept-form';
import { LIST_NAME_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: ReferenceFormState = {};

export interface RefRow {
  id: number;
  name: string;
  isActive: boolean;
  version: number;
}

function Feedback({ state }: { state: ReferenceFormState }) {
  return (
    <>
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
    </>
  );
}

export function CreateForm({ kind, label }: { kind: string; label: string }) {
  const { state, pending, form } = useKeptForm(createAction, EMPTY);
  const article = label === 'expense category' ? 'an' : 'a';

  return (
    <>
      <form
        {...form}
        aria-busy={pending}
        className="reference-add-form"
        aria-label={`Add ${article} ${label}`}
      >
        <ShopField />
        <input type="hidden" name="kind" value={kind} />
        <div className="field">
          <label htmlFor={`add-${kind}`}>Name</label>
          <input
            id={`add-${kind}`}
            name="name"
            maxLength={LIST_NAME_MAX}
            required
            disabled={pending}
          />
        </div>
        <button type="submit" disabled={pending}>
          {pending ? 'Adding…' : `Add ${label}`}
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

export function RenameForm({ kind, row }: { kind: string; row: RefRow }) {
  const { state, pending, form, version } = useKeptForm(renameAction, EMPTY, {
    version: row.version,
    values: row.name,
  });

  return (
    <>
      <form {...form} className="inline-form" aria-label={`Rename ${row.name}`}>
        <ShopField />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="id" value={row.id} />
        <input type="hidden" name="version" value={version} />
        <label htmlFor={`rename-${kind}-${row.id}`}>New name</label>
        <input
          id={`rename-${kind}-${row.id}`}
          name="name"
          maxLength={LIST_NAME_MAX}
          defaultValue={row.name}
          required
          disabled={pending}
        />
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Renaming…' : 'Rename'}
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

export function RetireForm({ kind, row }: { kind: string; row: RefRow }) {
  const [state, action, pending] = useActionState(retireAction, EMPTY);
  const fields = (
    <>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={row.id} />
      <input type="hidden" name="version" value={row.version} />
      <input type="hidden" name="active" value={row.isActive ? 'false' : 'true'} />
    </>
  );

  return (
    <>
      {row.isActive ? (
        <div className="inline-form">
          {/* Taking a name out of use asks first; putting it back does not. */}
          <ConfirmAction
            trigger="Retire"
            title={`Retire ${row.name}?`}
            confirm={`Retire ${row.name}`}
            cancel="Keep in use"
            action={action}
            pending={pending}
            fields={fields}
            formLabel={`Retire ${row.name}`}
          >
            <p>{row.name} will stop being offered when a new entry is recorded.</p>
            <p className="muted small">
              Entries already recorded keep the name, and you can reactivate it at any time.
            </p>
          </ConfirmAction>
        </div>
      ) : (
        <form action={action} className="inline-form" aria-label={`Reactivate ${row.name}`}>
          <ShopField />
          {fields}
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Reactivating…' : 'Reactivate'}
          </button>
        </form>
      )}
      <Feedback state={state} />
    </>
  );
}

/**
 * Whether a category pays staff, for the owner.
 *
 * One press, like putting a retired name back: nothing recorded changes,
 * because the setting is fixed once the category has an expense. `fixed`
 * says so in place of the button.
 */
export function CategoryPayForm({
  row,
  paysStaff,
  fixed,
}: {
  row: RefRow;
  paysStaff: boolean;
  fixed: 'in_use' | 'system' | null;
}) {
  const [state, action, pending] = useActionState(categoryPayAction, EMPTY);
  if (fixed) {
    return (
      <p className="muted small">
        {fixed === 'system'
          ? 'The app files into this category itself, so it cannot pay staff.'
          : 'This category already has expenses, so this can no longer change.'}
      </p>
    );
  }
  return (
    <>
      <form action={action} className="inline-form" aria-label={`Staff pay for ${row.name}`}>
        <ShopField />
        <input type="hidden" name="id" value={row.id} />
        <input type="hidden" name="version" value={row.version} />
        <input type="hidden" name="paysStaff" value={paysStaff ? 'false' : 'true'} />
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Working…' : paysStaff ? 'Stop paying staff from this' : 'Use for staff pay'}
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

/**
 * Where profit and loss shows a category's expenses, for the owner
 * (migrations 0031 and 0042): a running cost, stock bought, or money out that
 * is not a cost of the business at all.
 *
 * One press either way: it moves no money. A running cost offers the other
 * two; either of those offers the way back. `blocked` says why a category
 * must stay a running cost, in place of the buttons.
 */
export function CategoryStockForm({
  row,
  buysStock,
  outsideProfit,
  blocked,
}: {
  row: RefRow;
  buysStock: boolean;
  outsideProfit: boolean;
  blocked: 'pays_staff' | 'system' | null;
}) {
  const [stockState, stockAction, stockPending] = useActionState(categoryStockAction, EMPTY);
  const [outsideState, outsideAction, outsidePending] = useActionState(
    categoryOutsideProfitAction,
    EMPTY,
  );
  const pending = stockPending || outsidePending;
  if (blocked) {
    return (
      <p className="muted small">
        {blocked === 'system'
          ? 'The app files into this category itself, so it stays a running cost.'
          : 'This category pays staff, so it stays a running cost.'}
      </p>
    );
  }
  return (
    <>
      <div className="inline-forms">
        {outsideProfit ? null : (
          <form
            action={stockAction}
            className="inline-form"
            aria-label={`Stock bought for ${row.name}`}
          >
            <ShopField />
            <input type="hidden" name="id" value={row.id} />
            <input type="hidden" name="version" value={row.version} />
            <input type="hidden" name="buysStock" value={buysStock ? 'false' : 'true'} />
            <button type="submit" className="secondary" disabled={pending}>
              {stockPending
                ? 'Working…'
                : buysStock
                  ? 'Count as a running cost'
                  : 'Count as stock bought'}
            </button>
          </form>
        )}
        {buysStock ? null : (
          <form
            action={outsideAction}
            className="inline-form"
            aria-label={`Not a business cost for ${row.name}`}
          >
            <ShopField />
            <input type="hidden" name="id" value={row.id} />
            <input type="hidden" name="version" value={row.version} />
            <input type="hidden" name="outsideProfit" value={outsideProfit ? 'false' : 'true'} />
            <button type="submit" className="secondary" disabled={pending}>
              {outsidePending
                ? 'Working…'
                : outsideProfit
                  ? 'Count as a running cost'
                  : 'Not a business cost'}
            </button>
          </form>
        )}
      </div>
      <Feedback state={stockState} />
      <Feedback state={outsideState} />
    </>
  );
}

/**
 * Moving a category up or down the list.
 *
 * Two buttons rather than a drag handle: this is a list of ten read on a phone
 * as often as a desktop, and a drag target needs a pointer and JavaScript to
 * work at all. Each press is one form submission, which is also what makes the
 * move attributable in the audit trail.
 *
 * `atStart` and `atEnd` disable the press that cannot do anything, so the
 * control says where the row already is rather than accepting a click and
 * reporting that nothing happened.
 */
export function ReorderForm({
  kind,
  row,
  atStart,
  atEnd,
}: {
  kind: string;
  row: RefRow;
  atStart: boolean;
  atEnd: boolean;
}) {
  const [state, action, pending] = useActionState(reorderAction, EMPTY);

  return (
    <>
      <form action={action} className="inline-form" aria-label={`Move ${row.name}`}>
        <ShopField />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="id" value={row.id} />
        <input type="hidden" name="version" value={row.version} />
        <button
          type="submit"
          name="direction"
          value="up"
          className="ghost"
          disabled={pending || atStart}
          aria-label={`Move ${row.name} up`}
        >
          ↑
        </button>
        <button
          type="submit"
          name="direction"
          value="down"
          className="ghost"
          disabled={pending || atEnd}
          aria-label={`Move ${row.name} down`}
        >
          ↓
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

/**
 * Absorbing one row into another.
 *
 * The target list excludes this row, so a merge into itself cannot be chosen —
 * the mutation refuses it too, but an option nobody should pick is better not
 * offered. Usage counts are shown beside each name, because absorbing a typo
 * used once is a different decision from absorbing a name half the ledger
 * points at.
 */
export function MergeForm({
  kind,
  row,
  others,
}: {
  kind: string;
  row: RefRow;
  others: (Pick<RefRow, 'id' | 'name'> & { usageCount?: number })[];
}) {
  const [state, action, pending] = useActionState(mergeAction, EMPTY);
  const [targetId, setTargetId] = useState('');
  const formId = useId();
  const target = others.find((other) => String(other.id) === targetId);
  if (others.length === 0) return <p className="muted small">Nothing else to merge into.</p>;

  return (
    <>
      <form
        id={formId}
        action={action}
        className="inline-form"
        aria-busy={pending}
        aria-label={`Merge ${row.name} into another`}
      >
        <ShopField />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="sourceId" value={row.id} />
        <input type="hidden" name="sourceVersion" value={row.version} />
        <label htmlFor={`merge-${kind}-${row.id}`}>Merge into</label>
        <select
          id={`merge-${kind}-${row.id}`}
          name="targetId"
          value={targetId}
          onChange={(event) => setTargetId(event.target.value)}
          required
          disabled={pending}
        >
          <option value="" disabled>
            Choose the one to keep
          </option>
          {others.map((other) => (
            <option key={other.id} value={other.id}>
              {other.name}
              {other.usageCount === undefined ? '' : ` (${other.usageCount})`}
            </option>
          ))}
        </select>
        {/* A merge cannot be taken back, so it is the one that most needs asking. */}
        <ConfirmAction
          trigger="Merge"
          title={`Merge ${row.name} into ${target?.name ?? 'another'}?`}
          confirm={`Merge into ${target?.name ?? 'it'}`}
          cancel="Keep them separate"
          pending={pending}
          formId={formId}
        >
          <p>
            Every entry linked to {row.name} moves to {target?.name ?? 'the name you keep'}, and{' '}
            {row.name} is retired.
          </p>
          <p className="muted small">This cannot be undone.</p>
        </ConfirmAction>
      </form>
      <Feedback state={state} />
    </>
  );
}

/** A category a payee can be tagged with. */
export interface TagOption {
  id: number;
  name: string;
}

/** One checkbox per category, the chosen ones ticked. */
function CategoryChoices({
  idPrefix,
  categories,
  chosen,
  disabled,
}: {
  idPrefix: string;
  categories: readonly TagOption[];
  chosen: readonly number[];
  disabled: boolean;
}) {
  return (
    <fieldset className="entry-fieldset payee-categories">
      <legend className="small muted">Paid under</legend>
      <div className="filter-options">
        {categories.map((category) => (
          <label key={category.id} className="small" htmlFor={`${idPrefix}-${category.id}`}>
            <input
              id={`${idPrefix}-${category.id}`}
              type="checkbox"
              name="categoryId"
              value={category.id}
              defaultChecked={chosen.includes(category.id)}
              disabled={disabled}
            />{' '}
            {category.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Adding a payee, with the categories it is paid under, so a rent expense
 * offers the landlord and not a farm.
 */
export function PayeeCreateForm({ categories }: { categories: readonly TagOption[] }) {
  const { state, pending, form } = useKeptForm(createAction, EMPTY);

  return (
    <>
      <form {...form} aria-busy={pending} className="reference-add-form" aria-label="Add a payee">
        <ShopField />
        <input type="hidden" name="kind" value="payee" />
        <div className="field">
          <label htmlFor="add-payee">Name</label>
          <input id="add-payee" name="name" maxLength={LIST_NAME_MAX} required disabled={pending} />
        </div>
        <CategoryChoices
          idPrefix="add-payee-category"
          categories={categories}
          chosen={[]}
          disabled={pending}
        />
        <button type="submit" disabled={pending}>
          {pending ? 'Adding…' : 'Add payee'}
        </button>
      </form>
      <Feedback state={state} />
    </>
  );
}

/** Changing which categories a payee is paid under. */
export function PayeeCategoriesForm({
  row,
  categories,
  chosen,
}: {
  row: RefRow;
  categories: readonly TagOption[];
  chosen: readonly number[];
}) {
  const { state, pending, form } = useKeptForm(payeeCategoriesAction, EMPTY);

  return (
    <>
      <form {...form} className="stack" aria-label={`Categories for ${row.name}`}>
        <ShopField />
        <input type="hidden" name="id" value={row.id} />
        <CategoryChoices
          idPrefix={`payee-${row.id}-category`}
          categories={categories}
          chosen={chosen}
          disabled={pending}
        />
        <div>
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Saving…' : 'Save categories'}
          </button>
        </div>
      </form>
      <Feedback state={state} />
    </>
  );
}

const BILLING_FIELDS = [
  { name: 'contactName', label: 'Contact person', max: 80 },
  { name: 'email', label: 'Email', max: 120, type: 'email' },
  { name: 'phone', label: 'Phone', max: 40 },
  { name: 'taxNumber', label: 'Tax or registration number', max: 40 },
  { name: 'taxExemptNumber', label: 'Sales tax exemption number', max: 60 },
  { name: 'billingAddress', label: 'Billing address', max: 400, long: true },
] as const;

/**
 * A buyer's billing details: what an invoice to them prints under "Bill to",
 * and the days they are given to pay, which a credit invoice to them starts
 * with. Every field may be left empty.
 */
export function BuyerDetailsForm({ buyer }: { buyer: BuyerDetails }) {
  const { state, pending, form } = useKeptForm(saveBuyerDetailsAction, EMPTY);
  const prefix = `buyer-${buyer.id}`;

  return (
    <>
      <form
        key={buyer.version}
        {...form}
        className="entry-form"
        aria-label={`Billing details for ${buyer.name}`}
      >
        <ShopField />
        <input type="hidden" name="id" value={buyer.id} />
        <input type="hidden" name="version" value={buyer.version} />
        <div className="fields party-details">
          {BILLING_FIELDS.map((field) => (
            <div key={field.name} className={'long' in field ? 'field wide' : 'field'}>
              <label htmlFor={`${prefix}-${field.name}`}>{field.label}</label>
              {'long' in field ? (
                <textarea
                  id={`${prefix}-${field.name}`}
                  name={field.name}
                  defaultValue={buyer[field.name] ?? ''}
                  maxLength={field.max}
                  rows={3}
                  disabled={pending}
                />
              ) : (
                <input
                  id={`${prefix}-${field.name}`}
                  name={field.name}
                  type={'type' in field ? field.type : 'text'}
                  defaultValue={buyer[field.name] ?? ''}
                  maxLength={field.max}
                  disabled={pending}
                />
              )}
              <FieldError message={state.fieldErrors?.[field.name]} />
            </div>
          ))}
          <div className="field">
            <label htmlFor={`${prefix}-terms`}>Days to pay</label>
            <input
              id={`${prefix}-terms`}
              name="paymentTermsDays"
              inputMode="numeric"
              defaultValue={buyer.paymentTermsDays ?? ''}
              disabled={pending}
              aria-describedby={`${prefix}-terms-help`}
            />
            <p id={`${prefix}-terms-help`} className="muted small">
              0 for due on receipt, 30 for net 30. Fills in a new credit invoice to them.
            </p>
            <FieldError message={state.fieldErrors?.paymentTermsDays} />
          </div>
        </div>
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : 'Save billing details'}
          </button>
          <span className="muted small">
            Invoices already issued keep the details they were issued with.
          </span>
        </div>
      </form>
      <Feedback state={state} />
    </>
  );
}
