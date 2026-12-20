'use client';

import { useActionState } from 'react';
import { useKeptForm } from '@/components/use-kept-form';
import {
  addLineAction,
  lineTaxAction,
  addShopAction,
  lineActiveAction,
  moveLineAction,
  renameLineAction,
  retireShopAction,
  updateShopAction,
  type ShopFormState,
} from './actions';
import { LINE_NAME_MAX, SHOP_NAME_MAX } from '@/lib/shops/limits';
import { SHOP_TONE_NAMES } from '@/lib/shops/tone';
import { ConfirmAction } from '@/components/confirm-action';

const EMPTY: ShopFormState = {};

function Feedback({ state }: { state: ShopFormState }) {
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

/** A new shop: a name, and it trades from now on in the next free colour. */
export function AddShopForm() {
  const { state, pending, form } = useKeptForm(addShopAction, EMPTY);
  return (
    <form {...form} aria-busy={pending} className="shop-add-form" aria-label="Add a shop">
      <div className="field">
        <label htmlFor="add-shop-name">Shop name</label>
        <input
          id="add-shop-name"
          name="name"
          maxLength={SHOP_NAME_MAX}
          required
          disabled={pending}
          autoComplete="off"
        />
      </div>
      <button type="submit" disabled={pending}>
        {pending ? 'Adding…' : 'Add shop'}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export interface ShopRow {
  readonly id: number;
  readonly name: string;
  readonly tone: number;
  readonly retired: boolean;
  readonly version: number;
}

/** A shop's name and colour, in one form. */
export function ShopDetailsForm({ shop }: { shop: ShopRow }) {
  const { state, pending, form } = useKeptForm(updateShopAction, EMPTY);
  return (
    <form
      key={shop.version}
      {...form}
      aria-busy={pending}
      className="entry-form shop-details-form"
      aria-label={`Name and colour of ${shop.name}`}
    >
      <input type="hidden" name="id" value={shop.id} />
      <input type="hidden" name="version" value={shop.version} />
      <div className="field">
        <label htmlFor={`shop-name-${shop.id}`}>Name</label>
        <input
          id={`shop-name-${shop.id}`}
          name="name"
          defaultValue={shop.name}
          maxLength={SHOP_NAME_MAX}
          required
          disabled={pending}
          autoComplete="off"
        />
      </div>
      <fieldset className="shop-tones">
        <legend>Colour</legend>
        <div className="shop-tone-choices">
          {SHOP_TONE_NAMES.map((name, index) => (
            <label key={name} className="shop-tone-choice" data-tone={index + 1} title={name}>
              <input
                type="radio"
                name="tone"
                value={index + 1}
                defaultChecked={shop.tone === index + 1}
                disabled={pending}
              />
              <span className="shop-tone-swatch" aria-hidden="true" />
              <span className="visually-hidden">{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Saving…' : 'Save name and colour'}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/** Retiring a shop, or letting a retired one trade again. */
export function RetireShopForm({ shop }: { shop: ShopRow }) {
  const [state, action, pending] = useActionState(retireShopAction, EMPTY);
  const fields = (
    <>
      <input type="hidden" name="id" value={shop.id} />
      <input type="hidden" name="version" value={shop.version} />
      <input type="hidden" name="retire" value={shop.retired ? 'false' : 'true'} />
    </>
  );
  return (
    <div className="shop-retire-form">
      <p className="muted small">
        {shop.retired
          ? 'Nothing new can be recorded here. Reactivating lets everyone sign in to it and record again.'
          : 'Retiring keeps every entry and report, lets administrators still correct them, and stops anything new being recorded. Anyone working here is asked to choose another shop.'}
      </p>
      {shop.retired ? (
        <form action={action} aria-busy={pending} aria-label={`Reactivate ${shop.name}`}>
          {fields}
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Reactivating…' : `Reactivate ${shop.name}`}
          </button>
        </form>
      ) : (
        <ConfirmAction
          trigger={`Retire ${shop.name}`}
          title={`Retire ${shop.name}?`}
          confirm={`Retire ${shop.name}`}
          cancel="Keep it trading"
          action={action}
          pending={pending}
          fields={fields}
          formLabel={`Retire ${shop.name}`}
        >
          <p>
            Nothing new can be recorded in {shop.name}, and anyone working there is asked to choose
            another shop.
          </p>
          <p className="muted small">
            Every entry and report is kept, and you can reactivate the shop later.
          </p>
        </ConfirmAction>
      )}
      <Feedback state={state} />
    </div>
  );
}

export interface LineRow {
  readonly id: number;
  readonly name: string;
  readonly active: boolean;
  readonly version: number;
  readonly daysUsed: number;
  readonly taxRateId: number | null;
  /** Takings held for others, such as tips (migration 0053). */
  readonly heldForOthers: boolean;
}

/** A sales tax rate a counter line's takings can include. */
export interface LineTaxRate {
  readonly id: number;
  readonly name: string;
  readonly percent: number;
  readonly isActive: boolean;
}

/** One counter line: its name, its place in the order, and whether it is counted. */
export function LineItem({
  line,
  atStart,
  atEnd,
  shopRetired,
  taxRates,
}: {
  line: LineRow;
  atStart: boolean;
  atEnd: boolean;
  shopRetired: boolean;
  taxRates: readonly LineTaxRate[];
}) {
  const {
    state: renamed,
    pending: renaming,
    form: renameForm,
  } = useKeptForm(renameLineAction, EMPTY);
  const [moved, move, moving] = useActionState(moveLineAction, EMPTY);
  const [toggled, toggle, toggling] = useActionState(lineActiveAction, EMPTY);
  const { state: taxed, pending: taxing, form: taxForm } = useKeptForm(lineTaxAction, EMPTY);
  const pending = renaming || moving || toggling || taxing;
  // The rates charged now, and the line's own even if it no longer is, so
  // saving unchanged changes nothing.
  const offered = taxRates.filter((rate) => rate.isActive || rate.id === line.taxRateId);
  const toggleFields = (
    <>
      <input type="hidden" name="id" value={line.id} />
      <input type="hidden" name="version" value={line.version} />
      <input type="hidden" name="active" value={line.active ? 'false' : 'true'} />
    </>
  );

  return (
    <li className="shop-line" data-active={line.active ? 'true' : 'false'}>
      <form
        key={line.version}
        {...renameForm}
        className="inline-form shop-line-name"
        aria-label={`Rename the line ${line.name}`}
      >
        <input type="hidden" name="id" value={line.id} />
        <input type="hidden" name="version" value={line.version} />
        <label htmlFor={`line-name-${line.id}`} className="visually-hidden">
          Name of the line {line.name}
        </label>
        <input
          id={`line-name-${line.id}`}
          name="name"
          defaultValue={line.name}
          maxLength={LINE_NAME_MAX}
          required
          disabled={pending}
          autoComplete="off"
        />
        <button type="submit" className="secondary" disabled={pending}>
          {renaming ? 'Renaming…' : 'Rename'}
        </button>
      </form>
      {line.active ? (
        <form
          key={`tax-${line.version}`}
          {...taxForm}
          className="inline-form shop-line-tax"
          aria-label={`What the takings of ${line.name} are`}
        >
          <input type="hidden" name="id" value={line.id} />
          <input type="hidden" name="version" value={line.version} />
          <label htmlFor={`line-tax-${line.id}`} className="muted small">
            Takings<span className="visually-hidden"> of {line.name}</span>
          </label>
          <select
            id={`line-tax-${line.id}`}
            name="taxRateId"
            defaultValue={line.heldForOthers ? 'held' : (line.taxRateId ?? '')}
            disabled={pending}
          >
            <option value="">{offered.length > 0 ? 'Sales, no tax' : 'Sales'}</option>
            {offered.map((rate) => (
              <option key={rate.id} value={rate.id}>
                {`Sales with ${rate.name} (${rate.percent}%)${rate.isActive ? '' : ' · no longer charged'}`}
              </option>
            ))}
            <option value="held">Held for others, such as tips</option>
          </select>
          <button type="submit" className="secondary" disabled={pending}>
            {taxing ? 'Saving…' : 'Save'}
          </button>
        </form>
      ) : null}
      <span className="shop-line-use muted small">
        {line.active ? null : <span className="badge">Retired</span>}{' '}
        {line.daysUsed === 1 ? 'on 1 day' : `on ${line.daysUsed} days`}
      </span>
      <div className="shop-line-actions">
        {line.active ? (
          <form action={move} className="inline-form" aria-label={`Move ${line.name}`}>
            <input type="hidden" name="id" value={line.id} />
            <button
              type="submit"
              name="direction"
              value="up"
              className="ghost"
              disabled={pending || atStart}
              aria-label={`Move ${line.name} earlier`}
            >
              ↑
            </button>
            <button
              type="submit"
              name="direction"
              value="down"
              className="ghost"
              disabled={pending || atEnd}
              aria-label={`Move ${line.name} later`}
            >
              ↓
            </button>
          </form>
        ) : null}
        {line.active ? (
          <div className="inline-form">
            <ConfirmAction
              trigger="Retire"
              triggerClassName="ghost"
              title={`Retire the line ${line.name}?`}
              confirm={`Retire ${line.name}`}
              cancel="Keep the line"
              action={toggle}
              pending={toggling}
              disabled={pending}
              formLabel={`Retire the line ${line.name}`}
              fields={toggleFields}
            >
              <p>{line.name} stops being counted on new days.</p>
              <p className="muted small">
                The days that used it keep their figures, and you can reactivate it.
              </p>
            </ConfirmAction>
          </div>
        ) : (
          <form action={toggle} className="inline-form" aria-label={`Reactivate ${line.name}`}>
            {toggleFields}
            <button type="submit" className="ghost" disabled={pending || shopRetired}>
              {toggling ? 'Reactivating…' : 'Reactivate'}
            </button>
          </form>
        )}
      </div>
      <div className="shop-line-feedback">
        <Feedback state={taxed} />
        <Feedback state={renamed} />
        <Feedback state={moved} />
        <Feedback state={toggled} />
      </div>
    </li>
  );
}

/** A new counter line, counted after the shop's others. */
export function AddLineForm({ shopId, shopName }: { shopId: number; shopName: string }) {
  const { state, pending, form } = useKeptForm(addLineAction, EMPTY);
  return (
    <form
      {...form}
      aria-busy={pending}
      className="inline-form shop-line-add"
      aria-label={`Add a line to ${shopName}`}
    >
      <input type="hidden" name="shopId" value={shopId} />
      <label htmlFor={`add-line-${shopId}`}>New line</label>
      <input
        id={`add-line-${shopId}`}
        name="name"
        maxLength={LINE_NAME_MAX}
        required
        disabled={pending}
        autoComplete="off"
      />
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Adding…' : 'Add line'}
      </button>
      <Feedback state={state} />
    </form>
  );
}
