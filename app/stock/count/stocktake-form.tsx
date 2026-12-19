'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useKeptForm } from '@/components/use-kept-form';
import { readDraft } from '@/lib/stocktake-draft';
import { useBusinessFormat } from '@/components/business-format';
import { FormMessage } from '@/components/form-message';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { amountText, amountUnitSymbol, toBaseAmount, type Measure } from '@/lib/products';
import type { FormState } from '@/app/days/actions';
import { saveStocktake } from '../actions';
import { NOTES_MAX } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/** One thing on the shelf to count: a product, or one variant of it. */
export interface CountRow {
  /** "12" or "12:3" for a variant. */
  key: string;
  productId: number;
  variantId: number | null;
  label: string;
  variantLabel: string | null;
  measure: Measure;
  /** On hand by the books at the end of the day counted, in the base unit. */
  onHand: number;
}

/**
 * The count: every product (and variant) on one list, what the books say
 * beside each, the count typed in, and the difference as it is typed. A
 * product left blank is not counted. What is typed is kept in this browser
 * until it is saved, so a count that takes an afternoon survives a closed
 * tab. What the books say is the stock at the end of the day counted, and
 * changing that day reloads it; the database works out each difference
 * again as it saves, the same way.
 */
export function StocktakeForm({
  rows,
  countedOn,
  shopId,
  submissionKey,
}: {
  rows: CountRow[];
  /** The day the books are shown for, and the count's date. */
  countedOn: string;
  shopId: number;
  submissionKey: string;
}) {
  const format = useBusinessFormat();
  const router = useRouter();
  const pathname = usePathname();
  const shopLabel = useShopLabel();
  const draftKey = `statcat:stocktake:${shopId}`;
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const [onlyDifferent, setOnlyDifferent] = useState(false);
  const { state, pending, form } = useKeptForm(saveStocktake, EMPTY);
  // Whether the draft has been read yet: nothing is written back before it has.
  const restored = useRef(false);

  // The draft follows what is typed. Browser storage can refuse a write (it is
  // full, or switched off); the count on screen is unaffected, so that is let
  // pass rather than taking the page down mid-count.
  useEffect(() => {
    if (!restored.current) return;
    try {
      if (Object.keys(counts).length === 0) window.localStorage.removeItem(draftKey);
      else window.localStorage.setItem(draftKey, JSON.stringify(counts));
    } catch {
      // Not kept; the form still holds it.
    }
  }, [counts, draftKey]);

  // The draft is read once the page is in the browser, never on the server.
  useEffect(() => {
    restored.current = true;
    try {
      const draft = readDraft(window.localStorage.getItem(draftKey));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a draft kept outside React
      if (draft) setCounts(draft);
    } catch {
      // No storage to read from: the count starts empty.
    }
  }, [draftKey]);

  function setCount(key: string, value: string) {
    setCounts((all) => {
      const next = { ...all, [key]: value };
      if (!value.trim()) delete next[key];
      return next;
    });
  }

  const differenceOf = (row: CountRow): number | null => {
    const typed = counts[row.key];
    if (typed === undefined || !typed.trim()) return null;
    const base = toBaseAmount(typed, row.measure, format.gramsPerOunce);
    if (base === null || Number(base) < 0) return Number.NaN;
    return Math.round((Number(base) - row.onHand) * 1000) / 1000;
  };

  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter((row) => {
    const text = `${row.label} ${row.variantLabel ?? ''}`.toLowerCase();
    if (!terms.every((term) => text.includes(term))) return false;
    if (onlyDifferent) {
      const difference = differenceOf(row);
      return difference !== null && difference !== 0;
    }
    return true;
  });
  const counted = rows.filter((row) => counts[row.key]?.trim());
  const invalid = counted.filter((row) => Number.isNaN(differenceOf(row)));
  const different = counted.filter((row) => {
    const difference = differenceOf(row);
    return difference !== null && !Number.isNaN(difference) && difference !== 0;
  });
  const lines = useMemo(
    () =>
      JSON.stringify(
        rows
          .filter((row) => counts[row.key]?.trim())
          .map((row) => ({
            productId: row.productId,
            variantId: row.variantId,
            counted: counts[row.key]!.trim(),
          })),
      ),
    [rows, counts],
  );

  return (
    <form {...form} aria-busy={pending} className="stack stocktake" aria-label="Count stock">
      <ShopField />
      <input type="hidden" name="idempotencyKey" value={submissionKey} />
      <input type="hidden" name="lines" value={lines} />
      <div className="fields">
        <div className="field">
          <label htmlFor="count-date">Counted on</label>
          <input
            id="count-date"
            name="businessDate"
            type="date"
            defaultValue={countedOn}
            required
            disabled={pending}
            aria-describedby="count-date-hint"
            onChange={(event) => {
              const day = event.target.value;
              // A year still being typed (before 2000, which no entry can
              // be dated) is waited out rather than loaded.
              if (!/^(2\d{3})-\d{2}-\d{2}$/.test(day) || day === countedOn) return;
              // The books are read again for that day; what was typed stays.
              router.replace(`${pathname}?on=${day}`, { scroll: false });
            }}
          />
          <p className="muted small" id="count-date-hint">
            The books are shown as they stood at the end of this day.
          </p>
        </div>
        <div className="field">
          <label htmlFor="count-notes">Notes</label>
          <input
            id="count-notes"
            name="notes"
            maxLength={NOTES_MAX}
            placeholder="Who counted, anything unusual"
            disabled={pending}
          />
        </div>
      </div>

      <div className="toolbar stocktake-toolbar">
        <div className="field">
          <label htmlFor="count-filter">Find a product</label>
          <input
            id="count-filter"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Brand, name, type or variant"
          />
        </div>
        <label className="small" htmlFor="count-only-different">
          <input
            id="count-only-different"
            type="checkbox"
            checked={onlyDifferent}
            onChange={(event) => setOnlyDifferent(event.target.checked)}
          />{' '}
          Only what differs
        </label>
      </div>

      <div className="table-wrap">
        <table className="data-table stocktake-table" aria-label="Products to count">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="numeric">
                By the books
              </th>
              <th scope="col" className="numeric">
                Counted
              </th>
              <th scope="col" className="numeric">
                Difference
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const difference = differenceOf(row);
              const id = `count-${row.key.replace(':', '-')}`;
              const name = row.variantLabel ? `${row.label} · ${row.variantLabel}` : row.label;
              return (
                <tr key={row.key}>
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
                  <td className="numeric">
                    <span className="stocktake-input">
                      <input
                        id={id}
                        inputMode="decimal"
                        aria-label={`Counted of ${name}`}
                        value={counts[row.key] ?? ''}
                        onChange={(event) => setCount(row.key, event.target.value)}
                        disabled={pending}
                      />
                      <span className="muted small">{amountUnitSymbol(row.measure)}</span>
                    </span>
                  </td>
                  <td className="numeric">
                    {difference === null ? (
                      <span className="muted">—</span>
                    ) : Number.isNaN(difference) ? (
                      <span className="error small">Not a count</span>
                    ) : difference === 0 ? (
                      <span className="muted">Matches</span>
                    ) : (
                      <strong>
                        {difference > 0 ? '+' : ''}
                        {amountText(difference, row.measure, format)}
                      </strong>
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
        {counted.length === 0
          ? 'Type what is on the shelf beside each product you count. Products left blank are not changed.'
          : `${counted.length} counted, ${different.length} different from the books. Saving adjusts each difference, with the reason “Recounted”.`}
      </p>
      <FieldError message={state.fieldErrors?.lines} />
      <FormMessage error={state.error} fieldErrors={state.fieldErrors} />
      <div className="form-actions">
        {counted.length > 0 ? (
          <button
            type="button"
            className="secondary"
            onClick={() => setCounts({})}
            disabled={pending}
          >
            Clear the count
          </button>
        ) : null}
        <button type="submit" disabled={pending || counted.length === 0 || invalid.length > 0}>
          {pending ? 'Saving…' : shopLabel('Save count')}
        </button>
      </div>
    </form>
  );
}

/** Forgets the draft once its count is saved, from the page the save leads to. */
export function ForgetDraft({ shopId }: { shopId: number }) {
  useEffect(() => {
    window.localStorage.removeItem(`statcat:stocktake:${shopId}`);
  }, [shopId]);
  return null;
}
