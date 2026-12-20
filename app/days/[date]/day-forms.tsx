'use client';

import { useBusinessFormat } from '@/components/business-format';
import { useState } from 'react';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import {
  ExpenseCategoryFields,
  type CategoryOption,
  type PayeeOption,
} from '@/components/expense-category-fields';
import { describeExpense, moneyOf, priceOfSale, unitsOfProduct } from '@/components/entry-summary';
import { SaleGoodsFields } from '@/components/sale-goods';
import type { Catalog } from '@/components/product-picker';
import Link from 'next/link';
import {
  saveChargeSale,
  saveCounterRevenue,
  saveExpense,
  saveBulkSale,
  type FormState,
} from '../actions';
import { MAX_CHARGE_LABEL } from '@/lib/revenue/invoice-text';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { lineField, type RevenueLine } from '@/lib/revenue/line-amounts';
import { formatCents, parseMoneyToCents } from '@/lib/money';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/**
 * The submission key is generated once when the page renders and travels with
 * the form. A double-click or a retried request carries the same key, so the
 * second attempt resolves to the row the first one created instead of adding a
 * duplicate.
 */
function KeyField({ value }: { value: string }) {
  return <input type="hidden" name="idempotencyKey" value={value} />;
}

/**
 * The day's counter figure, or, for a shop that counts in lines, one amount
 * per line with their total shown as they are typed. The total is shown, not
 * entered: the server adds the lines up itself, so there is no second figure
 * to disagree with them.
 *
 * Once the day is recorded it is shown, not offered for editing: typing over a
 * recorded figure was how a day got changed by mistake. Changing it is a
 * correction, made by an administrator or the owner from its own page
 * (correctHref, null for anyone else).
 */
export function CounterRevenueForm({
  businessDate,
  submissionKey,
  existing,
  lines,
  correctHref,
  disabled,
}: {
  businessDate: string;
  submissionKey: string;
  existing: {
    amountCents: number;
    notes: string | null;
    lines: { lineId: number; amountCents: number; taxCents: number; heldCents?: number }[];
  } | null;
  lines: readonly RevenueLine[];
  correctHref: string | null;
  disabled: boolean;
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveCounterRevenue, EMPTY, (data) => {
    // A shop that counts in lines saves their sum.
    const cents =
      lines.length > 0
        ? lines.reduce((sum, line) => {
            const parsed = parseMoneyToCents(String(data.get(lineField(line.id)) ?? ''));
            return parsed.ok ? sum + parsed.cents : sum;
          }, 0)
        : null;
    const amount = cents === null ? moneyOf(data, 'amount', money) : formatCents(cents, money);
    return amount ? `Counter revenue of ${amount}` : 'Counter revenue';
  });
  const shopLabel = useShopLabel();
  const [typed, setTyped] = useState<Record<number, string>>(() =>
    Object.fromEntries(lines.map((line) => [line.id, ''])),
  );
  const total = Object.values(typed).reduce((sum, value) => {
    const parsed = parseMoneyToCents(value);
    return parsed.ok ? sum + parsed.cents : sum;
  }, 0);

  if (existing) {
    // What of the takings is sales tax, at the rates the day was recorded under.
    const taxCents = existing.lines.reduce((sum, each) => sum + each.taxCents, 0);
    // And what is held for others, such as tips (migration 0053).
    const heldCents = existing.lines.reduce((sum, each) => sum + (each.heldCents ?? 0), 0);
    return (
      <div className="stack recorded-entry" aria-label="Recorded counter revenue">
        <dl className="recorded-figures">
          {lines.map((line) => (
            <div key={line.id}>
              <dt>{line.name}</dt>
              <dd>
                {formatCents(
                  existing.lines.find((each) => each.lineId === line.id)?.amountCents ?? 0,
                  money,
                )}
              </dd>
            </div>
          ))}
          <div>
            <dt>{lines.length > 0 ? 'Counted total' : 'Counted'}</dt>
            <dd>{formatCents(existing.amountCents, money)}</dd>
          </div>
          {taxCents > 0 ? (
            <div>
              <dt>Sales tax in the takings</dt>
              <dd>{formatCents(taxCents, money)}</dd>
            </div>
          ) : null}
          {heldCents > 0 ? (
            <div>
              <dt>Held for others</dt>
              <dd>{formatCents(heldCents, money)}</dd>
            </div>
          ) : null}
          {taxCents > 0 || heldCents > 0 ? (
            <div>
              <dt>{heldCents > 0 ? 'Revenue' : 'Revenue after tax'}</dt>
              <dd>{formatCents(existing.amountCents - taxCents - heldCents, money)}</dd>
            </div>
          ) : null}
          {existing.notes ? (
            <div className="wide">
              <dt>Notes</dt>
              <dd>{existing.notes}</dd>
            </div>
          ) : null}
        </dl>
        {/* Still mounted after saving, so the confirmation stays in view. */}
        <FormMessage ok={message.ok} saved={message.saved} />
        {correctHref ? (
          <p className="small">
            <Link href={correctHref}>Correct or void</Link>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      {...form}
      // The running total is this component's own; a reset clears it too.
      onReset={() => setTyped(Object.fromEntries(lines.map((line) => [line.id, ''])))}
      className={`stack entry-form entry-form-counter${lines.length > 0 ? ' has-lines' : ''}`}
      aria-label="Record counter revenue"
    >
      <ShopField />
      <input type="hidden" name="businessDate" value={businessDate} />
      <KeyField value={submissionKey} />

      <div className="fields">
        {lines.length > 0 ? (
          <>
            {lines.map((line) => (
              <div className="field" key={line.id}>
                <label htmlFor={`counter-${lineField(line.id)}`}>{line.name}</label>
                <input
                  id={`counter-${lineField(line.id)}`}
                  name={lineField(line.id)}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={typed[line.id] ?? ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setTyped((current) => ({ ...current, [line.id]: value }));
                  }}
                  required
                  disabled={disabled || pending}
                  aria-describedby={
                    line.tax || line.held ? `counter-${lineField(line.id)}-tax` : undefined
                  }
                />
                {line.held ? (
                  <p id={`counter-${lineField(line.id)}-tax`} className="muted small">
                    Held for others, such as tips: in the till, not revenue.
                  </p>
                ) : line.tax ? (
                  <p id={`counter-${lineField(line.id)}-tax`} className="muted small">
                    As taken, with {line.tax.name} at {line.tax.percent}% in it.
                  </p>
                ) : null}
                <FieldError message={state.fieldErrors?.[lineField(line.id)]} />
              </div>
            ))}
            <div className="field">
              <span className="label" id="counter-total-label">
                Counted total
              </span>
              <output aria-labelledby="counter-total-label" className="counter-total">
                {formatCents(total, money)}
              </output>
            </div>
          </>
        ) : (
          <div className="field">
            <label htmlFor="counter-amount">Counted total</label>
            <input
              id="counter-amount"
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={disabled || pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
        )}
        <div className="field wide">
          <label htmlFor="counter-notes">Notes</label>
          <input
            id="counter-notes"
            name="notes"
            maxLength={NOTES_MAX}
            disabled={disabled || pending}
          />
        </div>
      </div>

      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={disabled || pending}>
          {pending ? 'Saving…' : shopLabel('Record revenue')}
        </button>
      </div>
    </form>
  );
}

export function ExpenseForm({
  businessDate,
  submissionKey,
  categories,
  staff,
  payees,
  disabled,
}: {
  businessDate: string;
  submissionKey: string;
  categories: CategoryOption[];
  staff: { id: number; name: string }[];
  payees: readonly PayeeOption[];
  disabled: boolean;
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
      className="stack entry-form entry-form-expense"
      aria-label="Add an expense"
    >
      <ShopField />
      <input type="hidden" name="businessDate" value={businessDate} />
      <KeyField value={submissionKey} />
      <div className="fields">
        <div className="field">
          <label htmlFor="expense-amount">Amount</label>
          <input
            id="expense-amount"
            name="amount"
            inputMode="decimal"
            placeholder="0.00"
            required
            disabled={disabled || pending}
          />
          <FieldError message={state.fieldErrors?.amountCents} />
        </div>
        <ExpenseCategoryFields
          idPrefix="expense"
          categories={categories}
          staff={staff}
          payees={payees}
          disabled={disabled || pending}
        />
        <div className="field wide">
          <label htmlFor="expense-notes">Notes</label>
          <input
            id="expense-notes"
            name="notes"
            maxLength={NOTES_MAX}
            disabled={disabled || pending}
          />
        </div>
      </div>

      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={disabled || pending}>
          {pending ? 'Saving…' : shopLabel('Record expense')}
        </button>
      </div>
    </form>
  );
}

export function BulkSaleForm({
  businessDate,
  submissionKey,
  disabled,
  catalog,
}: {
  businessDate: string;
  submissionKey: string;
  disabled: boolean;
  /** The catalog; cost only on the owner's page. */
  catalog: Catalog;
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveBulkSale, EMPTY, (data) => {
    const units = unitsOfProduct(data, catalog);
    const price = priceOfSale(data, catalog, money);
    return `Sale${units ? ` of ${units}` : ''}${price ? ` ${price}` : ''}`;
  });
  const shopLabel = useShopLabel();

  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack entry-form entry-form-sale"
      aria-label="Add a product sale"
    >
      <ShopField />
      <input type="hidden" name="businessDate" value={businessDate} />
      <KeyField value={submissionKey} />
      <div className="fields">
        {/* The product says what was sold: its brand, name and type, the
            stock it comes out of, and what it cost. */}
        <SaleGoodsFields
          idPrefix="sale"
          catalog={catalog}
          disabled={disabled || pending}
          fieldErrors={state.fieldErrors}
        />
      </div>

      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={disabled || pending}>
          {pending ? 'Saving…' : shopLabel('Record sale')}
        </button>
      </div>
    </form>
  );
}

/** A sales tax rate a charge can be rung up with. */
export interface ChargeTaxRate {
  readonly id: number;
  readonly name: string;
  readonly percent: number;
}

/**
 * A sale without stock (migration 0051): a service, or an item the shop does
 * not keep in stock. What it was, how many, the price of one, a discount,
 * and the sales tax it is rung up with. Labels sold before are offered as
 * the label is typed, so the same service is named the same way.
 */
export function ChargeSaleForm({
  businessDate,
  submissionKey,
  disabled,
  taxRates,
  pricesIncludeTax,
  pastLabels,
}: {
  businessDate: string;
  submissionKey: string;
  disabled: boolean;
  taxRates: readonly ChargeTaxRate[];
  pricesIncludeTax: boolean;
  pastLabels: readonly string[];
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveChargeSale, EMPTY, (data) => {
    const label = String(data.get('charge') ?? '').trim();
    const quantity = String(data.get('quantity') ?? '').trim();
    const price = parseMoneyToCents(String(data.get('unitPrice') ?? ''));
    return `Sale of ${quantity} × ${label}${price.ok ? ` at ${formatCents(price.cents, money)} each` : ''}`;
  });
  const shopLabel = useShopLabel();
  const off = disabled || pending;

  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack entry-form entry-form-sale"
      aria-label="Add a sale without stock"
    >
      <ShopField />
      <input type="hidden" name="businessDate" value={businessDate} />
      <KeyField value={submissionKey} />
      <div className="fields">
        <div className="field wide">
          <label htmlFor="charge-label">What was sold</label>
          <input
            id="charge-label"
            name="charge"
            list="charge-label-past"
            maxLength={MAX_CHARGE_LABEL}
            placeholder="A service, or an item not kept in stock"
            autoComplete="off"
            required
            disabled={off}
          />
          <datalist id="charge-label-past">
            {pastLabels.map((label) => (
              <option key={label} value={label} />
            ))}
          </datalist>
          <FieldError message={state.fieldErrors?.charge} />
        </div>
        <div className="field">
          <label htmlFor="charge-quantity">Quantity</label>
          <input
            id="charge-quantity"
            name="quantity"
            inputMode="numeric"
            defaultValue="1"
            required
            disabled={off}
          />
          <FieldError message={state.fieldErrors?.quantity} />
        </div>
        <div className="field">
          <label htmlFor="charge-price">Unit price</label>
          <input
            id="charge-price"
            name="unitPrice"
            inputMode="decimal"
            placeholder="0.00"
            required
            disabled={off}
          />
          <FieldError message={state.fieldErrors?.unitPriceCents} />
        </div>
        <div className="field">
          <label htmlFor="charge-discount">Discount (amount or %)</label>
          <input id="charge-discount" name="discount" placeholder="None" disabled={off} />
          <FieldError message={state.fieldErrors?.discount} />
        </div>
        {taxRates.length > 0 ? (
          <div className="field">
            <label htmlFor="charge-tax">Sales tax</label>
            <select
              id="charge-tax"
              name="taxRateId"
              defaultValue=""
              disabled={off}
              aria-describedby="charge-tax-help"
            >
              <option value="">None</option>
              {taxRates.map((rate) => (
                <option key={rate.id} value={rate.id}>
                  {rate.name} ({rate.percent}%)
                </option>
              ))}
            </select>
            <p id="charge-tax-help" className="muted small">
              {pricesIncludeTax ? 'The price includes it.' : 'It is added on top of the price.'}
            </p>
            <FieldError message={state.fieldErrors?.taxRateId} />
          </div>
        ) : null}
      </div>

      <FormMessage {...message} />
      <div className="form-actions">
        <button type="submit" disabled={off}>
          {pending ? 'Saving…' : shopLabel('Record sale')}
        </button>
      </div>
    </form>
  );
}
