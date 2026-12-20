'use client';

import { useActionState, useState } from 'react';
import { useKeptForm } from '@/components/use-kept-form';
import { ShopField } from '@/components/shop-field';
import {
  amountUnitWord,
  isMeasured,
  UNIT_KINDS,
  unitsOf,
  type Measure,
  type UnitKind,
} from '@/lib/products';
import type { FormState } from '@/app/days/actions';
import {
  saveCatalogRowActive,
  saveProductSize,
  saveProductType,
  saveProductTypeTax,
} from './actions';
import { ConfirmAction } from '@/components/confirm-action';
import { LIST_NAME_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/** The units a new weight or volume type starts at: as the database fills them. */
const DEFAULT_UNITS = {
  weight: { measure: 'g', cost: 'lb' },
  volume: { measure: 'ml', cost: 'l' },
} as const satisfies Record<'weight' | 'volume', { measure: string; cost: string }>;
const EMPTY_NOTICE: FormState & { readonly notice?: string } = {};

/**
 * Adds a product type: its name, whether its products are sold by weight, by
 * volume or by count, and for weight or volume the unit amounts are shown in
 * and the one cost is per. How it is measured is fixed once a product uses it, so the choice is
 * said plainly here.
 */
export function AddProductTypeForm() {
  const { state, pending, form } = useKeptForm(saveProductType, EMPTY);
  // Controlled, so the unit fields follow it; a reset after a save keeps it.
  const [unitKind, setUnitKind] = useState<UnitKind>('weight');
  // Controlled too: switching between weight and volume starts the two at
  // that kind's usual units.
  const [units, setUnits] = useState<{ measure: string; cost: string }>(DEFAULT_UNITS.weight);
  return (
    <form {...form} className="stack" aria-busy={pending}>
      <ShopField />
      <div className="fields">
        <div className="field">
          <label htmlFor="type-name">Type name</label>
          <input
            id="type-name"
            name="name"
            placeholder="Coffee, Candle, Soap…"
            maxLength={LIST_NAME_MAX}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.name} />
        </div>
        <div className="field">
          <label htmlFor="type-unit">Sold</label>
          <select
            id="type-unit"
            name="unitKind"
            value={unitKind}
            onChange={(event) => {
              const kind = event.target.value as UnitKind;
              setUnitKind(kind);
              if (kind !== 'count') setUnits(DEFAULT_UNITS[kind]);
            }}
            disabled={pending}
            aria-describedby="type-unit-help"
          >
            {UNIT_KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </select>
          <p id="type-unit-help" className="muted small">
            Fixed once a product uses the type. A type sold by count is sold each, and in any packs
            of several you add to it, such as a case of 12.
          </p>
          <FieldError message={state.fieldErrors?.unitKind} />
        </div>
        {isMeasured(unitKind) ? (
          <>
            <div className="field">
              <label htmlFor="type-measure-unit">Amounts in</label>
              <select
                id="type-measure-unit"
                name="measureUnit"
                value={units.measure}
                onChange={(event) => setUnits({ ...units, measure: event.target.value })}
                disabled={pending}
                aria-describedby="type-measure-help"
              >
                {unitsOf(unitKind).map((unit) => (
                  <option key={unit.value} value={unit.value}>
                    {unit.plural} ({unit.symbol})
                  </option>
                ))}
              </select>
              <p id="type-measure-help" className="muted small">
                Stock, sizes and deliveries are shown and typed in this.
              </p>
            </div>
            <div className="field">
              <label htmlFor="type-cost-unit">Cost per</label>
              <select
                id="type-cost-unit"
                name="costUnit"
                value={units.cost}
                onChange={(event) => setUnits({ ...units, cost: event.target.value })}
                disabled={pending}
                aria-describedby="type-cost-help"
              >
                {unitsOf(unitKind).map((unit) => (
                  <option key={unit.value} value={unit.value}>
                    {unit.singular[0]!.toUpperCase() + unit.singular.slice(1)} ({unit.symbol})
                  </option>
                ))}
              </select>
              <p id="type-cost-help" className="muted small">
                What a product&apos;s cost is entered per, often how the supplier prices it. Both
                are fixed once a product uses the type.
              </p>
            </div>
          </>
        ) : null}
      </div>
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Adding…' : 'Add type'}
        </button>
      </div>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : state.ok ? (
        <p className="success" role="status">
          Type added.
        </p>
      ) : null}
    </form>
  );
}

/**
 * Adds a size a type is sold in: a label and how much is in one. In the
 * type's unit (grams, litres…) for a type sold by weight or volume; whole
 * units for one sold by count, such as a case of 12.
 */
export function AddProductSizeForm({
  typeId,
  typeName,
  measure,
}: {
  typeId: number;
  typeName: string;
  measure: Measure;
}) {
  const counted = measure.unitKind === 'count';
  const unit = amountUnitWord(measure);
  const { state, pending, form } = useKeptForm(saveProductSize, EMPTY);
  const prefix = `size-${typeId}`;
  return (
    <form
      {...form}
      className="inline-form size-add-form"
      aria-busy={pending}
      aria-label={`Add a size to ${typeName}`}
    >
      <ShopField />
      <input type="hidden" name="typeId" value={typeId} />
      <input
        id={`${prefix}-label`}
        name="label"
        placeholder={
          counted
            ? 'Size, e.g. Case of 12'
            : measure.unitKind === 'volume'
              ? 'Size, e.g. 750 ml bottle'
              : 'Size, e.g. 250 g bag'
        }
        aria-label={`New size of ${typeName}`}
        maxLength={50}
        required
        disabled={pending}
      />
      <input
        id={`${prefix}-amount`}
        name="amount"
        inputMode={counted ? 'numeric' : 'decimal'}
        placeholder={unit}
        aria-label={`${unit} in the new size of ${typeName}`}
        required
        disabled={pending}
      />
      <button type="submit" className="secondary small" disabled={pending}>
        {pending ? 'Adding…' : 'Add size'}
      </button>
      {state.error || state.fieldErrors ? (
        <p className="error" role="alert">
          {state.error ?? Object.values(state.fieldErrors ?? {})[0]}
        </p>
      ) : null}
    </form>
  );
}

/** A sales tax rate a product type can charge. */
export interface TypeTaxRate {
  readonly id: number;
  readonly name: string;
  readonly percent: number;
  readonly isActive: boolean;
}

/**
 * The sales tax a sale of a type charges off an invoice, or none (migration
 * 0050). Invoices keep their own tax. The rates charged now are offered, and
 * the type's own even if it no longer is, so saving unchanged changes nothing.
 */
export function ProductTypeTaxForm({
  typeId,
  typeName,
  version,
  taxRateId,
  rates,
  pricesIncludeTax,
}: {
  typeId: number;
  typeName: string;
  version: number;
  taxRateId: number | null;
  rates: readonly TypeTaxRate[];
  pricesIncludeTax: boolean;
}) {
  const { state, pending, form } = useKeptForm(saveProductTypeTax, EMPTY_NOTICE);
  const offered = rates.filter((rate) => rate.isActive || rate.id === taxRateId);
  const id = `type-tax-${typeId}`;
  return (
    <form
      key={version}
      {...form}
      className="stack"
      aria-busy={pending}
      aria-label={`Sales tax on ${typeName}`}
    >
      <ShopField />
      <input type="hidden" name="id" value={typeId} />
      <input type="hidden" name="version" value={version} />
      <div className="type-tax-row">
        <label htmlFor={id} className="muted small">
          Sales tax<span className="visually-hidden"> on {typeName}</span>
        </label>
        <select
          id={id}
          name="taxRateId"
          defaultValue={taxRateId ?? ''}
          disabled={pending}
          aria-describedby={`${id}-help`}
        >
          <option value="">None</option>
          {offered.map((rate) => (
            <option key={rate.id} value={rate.id}>
              {rate.name} ({rate.percent}%){rate.isActive ? '' : ' · no longer charged'}
            </option>
          ))}
        </select>
        <button type="submit" className="secondary small" disabled={pending}>
          {pending ? 'Saving…' : 'Save tax'}
        </button>
      </div>
      <p id={`${id}-help`} className="muted small">
        On sales off an invoice.{' '}
        {pricesIncludeTax
          ? 'Prices already include it, so it is taken out of each sale.'
          : 'It is added on top of each price.'}{' '}
        Change that under Settings → Sales tax.
      </p>
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : state.ok ? (
        <p className="success" role="status">
          {state.notice}
        </p>
      ) : null}
    </form>
  );
}

/** Retires a product type or a size from the forms, or brings it back. */
export function CatalogRowActiveForm({
  table,
  id,
  version,
  label,
  active,
  noun,
}: {
  table: 'product_types' | 'product_sizes';
  id: number;
  version: number;
  label: string;
  active: boolean;
  /** Said on the button, "Retire type", where a bare "Retire" would be unclear. */
  noun?: string;
}) {
  const [state, action, pending] = useActionState(saveCatalogRowActive, EMPTY);
  const fields = (
    <>
      <input type="hidden" name="table" value={table} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
    </>
  );
  const problem = state.error ? (
    <p className="error" role="alert">
      {state.error}
    </p>
  ) : null;
  const suffix = noun ? ` ${noun}` : '';
  if (active) {
    return (
      <div className="inline-form">
        <ConfirmAction
          trigger={`Retire${suffix}`}
          triggerClassName="ghost small"
          title={`Retire ${label}?`}
          confirm={`Retire ${label}`}
          cancel="Keep it in use"
          action={action}
          pending={pending}
          fields={fields}
          formLabel={`Retire ${label}`}
        >
          <p>{label} stops being offered when something new is added or recorded.</p>
          <p className="muted small">
            Nothing is deleted. What already uses it keeps it, and you can reactivate it.
          </p>
        </ConfirmAction>
        {problem}
      </div>
    );
  }
  return (
    <form
      action={action}
      className="inline-form"
      aria-busy={pending}
      aria-label={`Reactivate ${label}`}
    >
      <ShopField />
      {fields}
      <button type="submit" className="ghost small" disabled={pending}>
        {pending ? 'Reactivating…' : `Reactivate${suffix}`}
      </button>
      {problem}
    </form>
  );
}
