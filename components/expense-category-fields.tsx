'use client';

import { ControlledSelect } from '@/components/controlled';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export interface CategoryOption {
  readonly id: number;
  readonly name: string;
  /** An expense here is pay, and names the person paid. */
  readonly paysStaff: boolean;
}

/** Who an expense other than salary can be paid to, and under which categories. */
export interface PayeeOption {
  readonly id: number;
  readonly name: string;
  readonly categoryIds: readonly number[];
}

/**
 * An expense's category and who it paid.
 *
 * "Paid to" appears once a category is chosen, and is then required. For
 * salary it lists staff (migration 0032); for anything else, the payees tagged
 * with that category (migration 0033), so rent offers the landlord and not a
 * farm. Who was paid used to be typed into the notes, so the same name could
 * be three spellings and nothing could be added up. The database refuses a
 * new expense without one.
 *
 * Shared by the day page and the Expenses page, so the two cannot drift.
 */
export function ExpenseCategoryFields({
  idPrefix,
  categories,
  staff,
  payees,
  disabled,
  payeeLabel = 'Paid to',
  initialCategoryId,
  initialPayeeId,
}: {
  idPrefix: string;
  categories: readonly CategoryOption[];
  staff: readonly { id: number; name: string }[];
  payees: readonly PayeeOption[];
  disabled: boolean;
  /** What the payee is called here: a supplier bill says "Supplier". */
  payeeLabel?: string;
  /** For a form that changes something saved: its category and payee, chosen. */
  initialCategoryId?: number;
  initialPayeeId?: number;
}) {
  const initial = initialCategoryId === undefined ? '' : String(initialCategoryId);
  const [categoryId, setCategoryId] = useState(initial);
  const ref = useRef<HTMLSelectElement>(null);
  const chosen = categories.find((category) => String(category.id) === categoryId);
  const paysStaff = chosen?.paysStaff ?? false;
  const payeesHere = chosen ? payees.filter((payee) => payee.categoryIds.includes(chosen.id)) : [];

  // The form is cleared once an expense is saved, which puts the category
  // back to "Select category"; the person's field goes with it.
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const onReset = () => setCategoryId(initial);
    form.addEventListener('reset', onReset);
    return () => form.removeEventListener('reset', onReset);
  }, [initial]);

  return (
    <>
      <div className="field">
        <label htmlFor={`${idPrefix}-category`}>Category</label>
        <ControlledSelect
          ref={ref}
          id={`${idPrefix}-category`}
          name="categoryId"
          value={categoryId}
          required
          disabled={disabled}
          onChange={(event) => setCategoryId(event.target.value)}
        >
          {/* No category is chosen in advance: one picked by whoever is in a
              hurry files the expense under the wrong heading, and only an
              administrator can move it. */}
          <option value="" disabled>
            Select category
          </option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </ControlledSelect>
      </div>
      {paysStaff ? (
        <div className="field expense-payee">
          {staff.length > 0 ? (
            <label htmlFor={`${idPrefix}-staff`}>Paid to</label>
          ) : (
            <span className="label">Paid to</span>
          )}
          {staff.length > 0 ? (
            <select
              id={`${idPrefix}-staff`}
              name="staffId"
              defaultValue=""
              required
              disabled={disabled}
            >
              <option value="" disabled>
                Select person
              </option>
              {staff.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="expense-payee-empty">
              <p className="muted small">Nobody is on the staff list yet.</p>
              <Link className="button secondary" href="/reference?kind=staff">
                Add them under Lists
              </Link>
            </div>
          )}
        </div>
      ) : chosen ? (
        // Keyed by category, so switching category starts the choice again
        // rather than keeping a payee the new category does not offer.
        <div className="field expense-payee" key={chosen.id}>
          {payeesHere.length > 0 ? (
            <label htmlFor={`${idPrefix}-payee`}>{payeeLabel}</label>
          ) : (
            <span className="label">{payeeLabel}</span>
          )}
          {payeesHere.length > 0 ? (
            <select
              id={`${idPrefix}-payee`}
              name="payeeId"
              aria-describedby={`${idPrefix}-payee-help`}
              defaultValue={
                initialPayeeId !== undefined &&
                String(chosen.id) === initial &&
                payeesHere.some((payee) => payee.id === initialPayeeId)
                  ? String(initialPayeeId)
                  : ''
              }
              required
              disabled={disabled}
            >
              <option value="" disabled>
                Select payee
              </option>
              {payeesHere.map((payee) => (
                <option key={payee.id} value={payee.id}>
                  {payee.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="expense-payee-empty">
              <p className="muted small">Nobody is paid under {chosen.name} yet.</p>
              <Link className="button secondary" href="/reference?kind=payee">
                Add a payee under Lists
              </Link>
            </div>
          )}
          {payeesHere.length > 0 ? (
            <p id={`${idPrefix}-payee-help`} className="muted small expense-payee-help">
              Payees listed under {chosen.name}.
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
