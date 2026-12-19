'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useKeptForm } from '@/components/use-kept-form';
import { useBusinessFormat } from '@/components/business-format';
import { FormMessage } from '@/components/form-message';
import { FieldError } from '@/components/field-error';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { formatCents, parseMoneyToCents } from '@/lib/money';
import {
  amountText,
  priceUnitOf,
  toBaseAmount,
  unitSymbol,
  weighedPrice,
  type Measure,
} from '@/lib/products';
import { readCountSalesDraft, type CountSalesTyped } from '@/lib/count-sales-draft';
import { NOTES_MAX } from '@/lib/text-limits';
import type { FormState } from '@/app/days/actions';
import { saveSalesFromCount } from '../../actions';

const EMPTY: FormState = {};

/** One thing on the shelf: a product, or one variant of it. */
export interface CountSalesRow {
  /** "12" or "12:3" for a variant. */
  key: string;
  productId: number;
  variantId: number | null;
  label: string;
  variantLabel: string | null;
  measure: Measure;
  /** On hand by the books at the end of the day, in the base unit. */
  onHand: number;
  /** The saved selling price of one ("Each"), or per unit of weight; null if none. */
  savedPriceCents: number | null;
  /** False for a counted product whose type has no "Each" size to sell by. */
  sellable: boolean;
}

/** Cents as a price field shows them: 40000 is "400.00". Whole-number arithmetic. */
function priceText(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Thousandths of a unit, so amounts add up exactly. */
function milli(base: string | null): number | null {
  if (base === null || base.trim() === '') return null;
  if (!/^\d+(\.\d+)?$/.test(base.trim())) return null;
  return Math.round(Number(base) * 1000);
}

interface Worked {
  /** Thousandths sold, or null while the row is not counted. */
  sold: number | null;
  /** What the sale comes to, in cents, once it has a price. */
  takings: number | null;
  problem: string | null;
}

/**
 * Sales from a count (migration 0049): what is left of each product at the
 * end of the day, typed beside what the books say. What is gone, less what
 * was given away or damaged, was sold, at the saved price unless another is
 * typed. A product left blank is not counted. What is typed is kept in this
 * browser until it is saved, so a closing count survives a closed tab.
 */
export function CountSalesForm({
  rows,
  countedOn,
  shopId,
  submissionKey,
}: {
  rows: CountSalesRow[];
  countedOn: string;
  shopId: number;
  submissionKey: string;
}) {
  const format = useBusinessFormat();
  const router = useRouter();
  const pathname = usePathname();
  const shopLabel = useShopLabel();
  const draftKey = `statcat:count-sales:${shopId}`;
  const [typed, setTyped] = useState<Record<string, CountSalesTyped>>({});
  const [filter, setFilter] = useState('');
  const [inStockOnly, setInStockOnly] = useState(true);
  const { state, pending, form } = useKeptForm(saveSalesFromCount, EMPTY);
  const restored = useRef(false);

  // The draft follows what is typed; storage that refuses a write is let pass.
  useEffect(() => {
    if (!restored.current) return;
    try {
      if (Object.keys(typed).length === 0) window.localStorage.removeItem(draftKey);
      else window.localStorage.setItem(draftKey, JSON.stringify(typed));
    } catch {
      // Not kept; the form still holds it.
    }
  }, [typed, draftKey]);

  useEffect(() => {
    restored.current = true;
    try {
      const draft = readCountSalesDraft(window.localStorage.getItem(draftKey));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a draft kept outside React
      if (draft) setTyped(draft);
    } catch {
      // No storage to read from: the count starts empty.
    }
  }, [draftKey]);

  const valueOf = (row: CountSalesRow, field: keyof CountSalesTyped): string => {
    const own = typed[row.key]?.[field];
    if (own !== undefined) return own;
    // The price starts at the saved one.
    return field === 'price' && row.savedPriceCents !== null ? priceText(row.savedPriceCents) : '';
  };

  function set(row: CountSalesRow, field: keyof CountSalesTyped, value: string) {
    setTyped((all) => {
      const next = { ...all, [row.key]: { ...all[row.key], [field]: value } };
      const entry = next[row.key]!;
      if (!entry.left?.trim() && !entry.given?.trim() && !entry.damaged?.trim()) {
        delete next[row.key];
      }
      return next;
    });
  }

  const counted = (row: CountSalesRow) => Boolean(typed[row.key]?.left?.trim());

  const work = (row: CountSalesRow): Worked => {
    if (!counted(row)) return { sold: null, takings: null, problem: null };
    const amount = (field: 'left' | 'given' | 'damaged') => {
      const text = valueOf(row, field).trim();
      if (text === '') return 0;
      const value = milli(toBaseAmount(text, row.measure, format.gramsPerOunce));
      return value;
    };
    const left = amount('left');
    const given = amount('given');
    const damaged = amount('damaged');
    if (left === null || given === null || damaged === null) {
      return { sold: null, takings: null, problem: 'Not a count' };
    }
    if (row.measure.unitKind === 'count' && [left, given, damaged].some((n) => n % 1000 !== 0)) {
      return { sold: null, takings: null, problem: 'Whole units only' };
    }
    const sold = Math.round(row.onHand * 1000) - left - given - damaged;
    if (sold < 0) return { sold: null, takings: null, problem: 'More than the books hold' };
    if (sold > 0 && !row.sellable) {
      return { sold, takings: null, problem: 'No “Each” size to sell by' };
    }
    const price = parseMoneyToCents(valueOf(row, 'price'));
    if (sold === 0) return { sold, takings: 0, problem: null };
    if (!price.ok || price.cents < 0) return { sold, takings: null, problem: 'Enter the price' };
    const takings =
      row.measure.unitKind === 'count'
        ? (sold / 1000) * price.cents
        : weighedPrice(sold / 1000, price.cents, priceUnitOf(row.measure), format.gramsPerOunce)
            .cents;
    return { sold, takings, problem: null };
  };

  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter((row) => {
    const text = `${row.label} ${row.variantLabel ?? ''}`.toLowerCase();
    if (!terms.every((term) => text.includes(term))) return false;
    return !inStockOnly || row.onHand > 0 || counted(row);
  });
  const countedRows = rows.filter(counted);
  const worked = new Map(countedRows.map((row) => [row.key, work(row)]));
  const problems = countedRows.filter((row) => worked.get(row.key)!.problem !== null);
  const selling = countedRows.filter((row) => (worked.get(row.key)!.sold ?? 0) > 0);
  const takings = countedRows.reduce((sum, row) => sum + (worked.get(row.key)!.takings ?? 0), 0);

  const lines = useMemo(
    () =>
      JSON.stringify(
        rows
          .filter((row) => typed[row.key]?.left?.trim())
          .map((row) => {
            const entry = typed[row.key]!;
            const price =
              entry.price ?? (row.savedPriceCents !== null ? priceText(row.savedPriceCents) : '');
            return {
              productId: row.productId,
              variantId: row.variantId,
              left: entry.left!.trim(),
              given: entry.given?.trim() ?? '',
              damaged: entry.damaged?.trim() ?? '',
              priceCents: price.trim(),
            };
          }),
      ),
    [rows, typed],
  );

  return (
    <form
      {...form}
      aria-busy={pending}
      className="stack stocktake count-sales"
      aria-label="Sales from a count"
    >
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <input type="hidden" name="lines" value={lines} />
      <div className="fields">
        <div className="field">
          <label htmlFor="count-sales-date">Sales on</label>
          <input
            id="count-sales-date"
            name="businessDate"
            type="date"
            defaultValue={countedOn}
            required
            disabled={pending}
            aria-describedby="count-sales-date-hint"
            onChange={(event) => {
              const day = event.target.value;
              if (!/^(2\d{3})-\d{2}-\d{2}$/.test(day) || day === countedOn) return;
              // The books are read again for that day; what was typed stays.
              router.replace(`${pathname}?on=${day}`, { scroll: false });
            }}
          />
          <p className="muted small" id="count-sales-date-hint">
            The day the sales go on. The books are shown as they stood at its end.
          </p>
        </div>
        <div className="field">
          <label htmlFor="count-sales-notes">Notes</label>
          <input
            id="count-sales-notes"
            name="notes"
            maxLength={NOTES_MAX}
            placeholder="Who counted, anything unusual"
            disabled={pending}
          />
        </div>
      </div>

      <div className="toolbar stocktake-toolbar">
        <div className="field">
          <label htmlFor="count-sales-filter">Find a product</label>
          <input
            id="count-sales-filter"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Brand, name, type or variant"
          />
        </div>
        <label className="small" htmlFor="count-sales-in-stock">
          <input
            id="count-sales-in-stock"
            type="checkbox"
            checked={inStockOnly}
            onChange={(event) => setInStockOnly(event.target.checked)}
          />{' '}
          Only what is in stock
        </label>
      </div>

      <div className="table-wrap">
        <table className="data-table count-sales-table" aria-label="Products to count">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="numeric">
                By the books
              </th>
              <th scope="col" className="numeric">
                Left
              </th>
              <th scope="col" className="numeric">
                Given away
              </th>
              <th scope="col" className="numeric">
                Damaged
              </th>
              <th scope="col" className="numeric">
                Price
              </th>
              <th scope="col" className="numeric">
                Sold
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const id = `count-sales-${row.key.replace(':', '-')}`;
              const name = row.variantLabel ? `${row.label} · ${row.variantLabel}` : row.label;
              const per =
                row.measure.unitKind === 'count'
                  ? 'each'
                  : `per ${unitSymbol(priceUnitOf(row.measure))}`;
              const result = worked.get(row.key);
              // The books beside it say the unit, so the fields keep to the figure.
              const field = (key: 'left' | 'given' | 'damaged', label: string) => (
                <td className="numeric count-sales-field" data-label={label}>
                  <span className="stocktake-input">
                    <input
                      id={key === 'left' ? id : `${id}-${key}`}
                      inputMode="decimal"
                      aria-label={`${label} of ${name}`}
                      value={valueOf(row, key)}
                      onChange={(event) => set(row, key, event.target.value)}
                      disabled={pending}
                    />
                  </span>
                </td>
              );
              return (
                <tr key={row.key} data-counted={result ? 'true' : undefined}>
                  <th scope="row">
                    <label htmlFor={id}>
                      {row.label}
                      {row.variantLabel ? (
                        <span className="muted"> · {row.variantLabel}</span>
                      ) : null}
                    </label>
                  </th>
                  <td className="numeric stocktake-books" data-label="By the books">
                    {amountText(row.onHand, row.measure, format)}
                  </td>
                  {field('left', 'Left')}
                  {field('given', 'Given away')}
                  {field('damaged', 'Damaged')}
                  <td className="numeric count-sales-field" data-label="Price">
                    <span className="stocktake-input">
                      <input
                        id={`${id}-price`}
                        inputMode="decimal"
                        aria-label={`Price of ${name}, ${per}`}
                        value={valueOf(row, 'price')}
                        onChange={(event) => set(row, 'price', event.target.value)}
                        disabled={pending}
                      />
                      <span className="muted small">{per}</span>
                    </span>
                  </td>
                  <td className="numeric count-sales-result" data-label="Sold">
                    {!result ? (
                      <span className="muted">—</span>
                    ) : result.problem ? (
                      <span className="error small">{result.problem}</span>
                    ) : result.sold === 0 ? (
                      <span className="muted">None sold</span>
                    ) : (
                      <>
                        <strong>{amountText(result.sold! / 1000, row.measure, format)}</strong>
                        {result.takings !== null ? (
                          <span className="muted small">
                            {' '}
                            · {formatCents(result.takings, format)}
                          </span>
                        ) : null}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 ? <p className="empty">Nothing matches.</p> : null}
      </div>

      <p className="muted small" aria-live="polite">
        {countedRows.length === 0
          ? 'Type what is left beside each product you count. What is gone, less what was given away or damaged, is recorded as sold. Products left blank are not changed.'
          : `${countedRows.length} counted, ${selling.length} sold, ${formatCents(takings, format)} in sales.`}
      </p>
      <FieldError message={state.fieldErrors?.lines} />
      <FormMessage error={state.error} fieldErrors={state.fieldErrors} />
      <div className="form-actions">
        {countedRows.length > 0 ? (
          <button
            type="button"
            className="secondary"
            onClick={() => setTyped({})}
            disabled={pending}
          >
            Clear the count
          </button>
        ) : null}
        <button type="submit" disabled={pending || countedRows.length === 0 || problems.length > 0}>
          {pending ? 'Saving…' : shopLabel('Record sales')}
        </button>
      </div>
    </form>
  );
}

/** Forgets the draft once its count is saved, from the page the save leads to. */
export function ForgetCountSalesDraft({ shopId }: { shopId: number }) {
  useEffect(() => {
    window.localStorage.removeItem(`statcat:count-sales:${shopId}`);
  }, [shopId]);
  return null;
}
