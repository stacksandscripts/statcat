'use client';

import { useBusinessFormat } from '@/components/business-format';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { formatCents, parseMoneyToCents } from '@/lib/money';
import { formatDay } from '@/lib/reporting/days';
import { useShopLabel } from '@/components/shop-field';
import { useBusinessName } from '@/components/business-format';

/**
 * Gives focus back to `target` when a dialog closes, unless the person has
 * already moved it somewhere else. A dialog's close event arrives a task after
 * close(), so a shortcut followed straight after closing (its heading focused)
 * used to have focus snatched back to the dialog's trigger.
 */
function returnFocus(dialog: HTMLDialogElement | null, target: HTMLElement | null): void {
  const active = document.activeElement;
  if (!active || active === document.body || active === target || dialog?.contains(active)) {
    target?.focus();
  }
}

/**
 * A button that starts something new wears a plus before its label. The others
 * (Manage, Adjust, Void…) are plain words. They all used to end in an outward arrow, which
 * reads as a link that leaves the app.
 */
export const CREATES = /^(Record|New|Add|Receive|Check)\b/;

/** The box that opens a folded row (RowFold in components/data-table.tsx). */
const FOLD = '.row-fold input';

/** Keep editing separate from the ledger; closing preserves the draft. */
export function FinancialAction({
  trigger,
  title,
  description,
  children,
  anchor,
  eyebrow,
  main = CREATES.test(trigger),
}: {
  trigger: string;
  title: string;
  description: string;
  children: ReactNode;
  anchor?: string;
  eyebrow?: string | false;
  /**
   * What its section or page is there for: on a phone it is the solid button,
   * and the others are soft. What starts something new is, unless told.
   */
  main?: boolean;
}) {
  const businessName = useBusinessName();
  const shownEyebrow = eyebrow === undefined ? `${businessName} · Ledger entry` : eyebrow;
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  function open() {
    // Reached by a link while its row is folded on a phone, the dialog would
    // be modal and out of sight, so its row is opened first.
    const fold = triggerRef.current?.closest('tr')?.querySelector<HTMLInputElement>(FOLD);
    if (fold) fold.checked = true;
    dialog.current?.showModal();
    heading.current?.focus();
  }
  function close() {
    if (dialog.current?.querySelector('[aria-busy="true"]')) return;
    dialog.current?.close();
  }
  useEffect(() => {
    if (!anchor) return;
    const reveal = () => {
      if (location.hash === `#${anchor}` && !dialog.current?.open) open();
    };
    window.addEventListener('hashchange', reveal);
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a');
      if (link?.getAttribute('href') === `#${anchor}`) {
        event.preventDefault();
        open();
      }
    };
    document.addEventListener('click', onClick);
    reveal();
    return () => {
      window.removeEventListener('hashchange', reveal);
      document.removeEventListener('click', onClick);
    };
  }, [anchor]);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={main ? 'secondary financial-trigger is-main' : 'secondary financial-trigger'}
        aria-haspopup="dialog"
        onClick={open}
      >
        {CREATES.test(trigger) ? (
          <svg className="financial-trigger-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        ) : null}
        {trigger}
      </button>
      <dialog
        ref={dialog}
        className="financial-dialog"
        aria-labelledby={id}
        onCancel={(event) => {
          if (dialog.current?.querySelector('[aria-busy="true"]')) event.preventDefault();
        }}
        onClose={() => returnFocus(dialog.current, triggerRef.current)}
      >
        <div className="financial-dialog-head">
          <div>
            {shownEyebrow ? <p className="eyebrow">{shownEyebrow}</p> : null}
            <h2 ref={heading} tabIndex={-1} id={id}>
              {title}
            </h2>
            <p className="muted small">{description}</p>
          </div>
          <button type="button" className="secondary" onClick={close}>
            Close
          </button>
        </div>
        <div className="financial-dialog-body">{children}</div>
      </dialog>
    </>
  );
}

/** A date as a form sends it. */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A form's date as the review reads it out: "Mon 14 Dec 2026", or "Today" with none. */
function dayText(value: FormDataEntryValue | null): string {
  if (typeof value !== 'string' || value === '') return 'Today';
  return ISO_DAY.test(value) ? formatDay(value) : value;
}

/** A first submit only prepares a review; only explicit confirmation dispatches. */
export function ReviewedForm({
  reviewTitle,
  reviewDescription,
  children,
}: {
  children: ReactNode;
  reviewTitle: string;
  reviewDescription: string;
}) {
  const money = useBusinessFormat();
  const review = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLFormElement>(null);
  const submitter = useRef<HTMLElement | null>(null);
  const approved = useRef(false);
  const [rows, setRows] = useState<{ label: string; value: string }[]>([]);
  const id = useId();
  const shopLabel = useShopLabel();
  return (
    <>
      <div
        className="financial-review-gate"
        onSubmitCapture={(event) => {
          // A dialog's own form, moved out of this one on the page but still
          // inside it in React's tree (the add-product dialog in a sale), is
          // not the entry being reviewed: its submit goes straight through.
          if (!event.currentTarget.contains(event.target as Node)) return;
          if (approved.current) {
            approved.current = false;
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const form = event.target as HTMLFormElement;
          source.current = form;
          submitter.current = (event.nativeEvent as SubmitEvent).submitter;
          const data = new FormData(form);
          const fields = Array.from(form.elements).filter(
            (el): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
              (el instanceof HTMLInputElement ||
                el instanceof HTMLSelectElement ||
                el instanceof HTMLTextAreaElement) &&
              el.type !== 'hidden' &&
              // A field that is shown but sent under another's name (an
              // invoice's payment terms) is marked to be read out too.
              (Boolean(el.name) || el.dataset.review !== undefined),
          );
          setRows(
            fields
              .map((field) => {
                let value =
                  field instanceof HTMLSelectElement
                    ? (field.selectedOptions[0]?.textContent ?? '')
                    : field.value;
                // A date is read out as the pages show one, not as it is sent.
                if (field.type === 'date' && ISO_DAY.test(value)) value = formatDay(value);
                // An invoice's line fields are named lines.0.unitPrice and so on.
                const name = field.name.split('.').pop() ?? field.name;
                if (
                  ['amount', 'principal', 'interest', 'unitPrice', 'pricePerUnit'].includes(name) &&
                  value
                ) {
                  const cents = parseMoneyToCents(value);
                  if (cents.ok) value = formatCents(cents.cents, money);
                }
                // A field in a marked group (an invoice's line) is named with it.
                const group = field
                  .closest('fieldset[data-review-group]')
                  ?.getAttribute('data-review-group');
                const label =
                  field.labels?.[0]?.textContent?.trim() ||
                  field.getAttribute('aria-label') ||
                  field.name;
                return {
                  label: group ? `${group} · ${label}` : label,
                  value: value || '—',
                };
              })
              .concat(
                fields.some((field) => field.name === 'businessDate')
                  ? []
                  : [{ label: 'Date', value: dayText(data.get('businessDate')) }],
              ),
          );
          review.current?.showModal();
        }}
      >
        {children}
      </div>
      <dialog
        ref={review}
        className="financial-dialog financial-review"
        aria-labelledby={id}
        onClose={() => returnFocus(review.current, submitter.current)}
      >
        <div className="financial-dialog-head">
          <div>
            <p className="eyebrow">Review before saving</p>
            <h2 id={id}>{reviewTitle}</h2>
            <p className="muted small">{reviewDescription} Nothing has been saved yet.</p>
          </div>
        </div>
        <div className="financial-dialog-body stack">
          <dl className="financial-review-list">
            {rows.map((row, index) => (
              <div key={index}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              autoFocus
              onClick={() => review.current?.close()}
            >
              Go back and edit
            </button>
            <button
              type="button"
              onClick={() => {
                approved.current = true;
                review.current?.close();
                source.current?.requestSubmit(submitter.current as HTMLButtonElement | null);
              }}
            >
              {shopLabel('Confirm and save')}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
