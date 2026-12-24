'use client';

import { ControlledSelect } from '@/components/controlled';
import { useBusinessFormat } from '@/components/business-format';
import { useActionState, useEffect, useRef, useState } from 'react';
import { ShopField, useShopLabel } from '@/components/shop-field';
import type { CorrectableEntry } from '@/lib/corrections/entries';
import { describeChanges, sumMoney, type Change, type FieldSpec } from '@/lib/corrections/fields';
import { formatCents } from '@/lib/money';
import { correctEntryAction, voidEntryAction, type CorrectionState } from '../../actions';
import { REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: CorrectionState = {};

/** A draft an AI assistant proposed for this entry, to start the form from. */
export interface DraftStart {
  readonly id: number;
  readonly keyLabel: string;
  readonly reason: string;
  readonly values: Readonly<Record<string, string>>;
}

/**
 * Correcting an entry, in two steps: change the figures and say why, then
 * check the before and after and confirm. Nothing is sent until the second
 * step, and the review is computed by the same code the server checks with
 * (lib/corrections/fields.ts).
 *
 * The inputs are controlled so that going back to edit, or a refusal from the
 * server, keeps what was typed.
 */
export function CorrectForm({
  entry,
  salaryCategoryIds,
  draft = null,
}: {
  entry: CorrectableEntry;
  salaryCategoryIds: readonly string[];
  draft?: DraftStart | null;
}) {
  const money = useBusinessFormat();
  const [state, action, pending] = useActionState(correctEntryAction, EMPTY);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      entry.fields.map((field) => [field.name, draft?.values[field.name] ?? field.value]),
    ),
  );
  const [reason, setReason] = useState(draft?.reason ?? '');
  const [review, setReview] = useState<Change[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const hadReview = useRef(false);
  const shopLabel = useShopLabel();

  useEffect(() => {
    if (review) {
      reviewHeading.current?.focus();
      hadReview.current = true;
    } else if (hadReview.current) {
      reviewButton.current?.focus();
      hadReview.current = false;
    }
  }, [review]);

  const paysStaff = entry.kind === 'expense' && salaryCategoryIds.includes(values.categoryId ?? '');
  const inactiveRecipient = entry.kind === 'expense' ? (paysStaff ? 'payeeId' : 'staffId') : null;
  const read = (name: string) => (name === inactiveRecipient ? '' : (values[name] ?? ''));
  const totalFields = entry.fields.filter((field) => entry.totalOf?.includes(field.name));

  function startReview() {
    setProblem(null);
    if (!formRef.current?.reportValidity()) return;
    if (reason.trim().length < 3) {
      setProblem('Give a short reason so the history explains itself.');
      return;
    }
    const changes = describeChanges(entry.fields, read, money);
    if (changes.length === 0) {
      setProblem('Nothing has changed yet. Change a figure, or go back.');
      return;
    }
    if (totalFields.length > 0) {
      const before = sumMoney(totalFields, (name) =>
        String(entry.fields.find((field) => field.name === name)?.value ?? ''),
      );
      const after = sumMoney(totalFields, read);
      if (before !== null && after !== null && before !== after) {
        changes.push({
          label: 'Counted total',
          before: formatCents(before, money),
          after: formatCents(after, money),
        });
      }
    }
    setReview(changes);
  }

  return (
    <form ref={formRef} action={action} className="stack" aria-label="Correct this entry">
      <ShopField />
      <EntryKeys entry={entry} draft={draft} />

      <div className="stack" hidden={review !== null}>
        <div className="fields correction-fields">
          {entry.fields.map((field) =>
            field.name === inactiveRecipient ? (
              <input key={field.name} type="hidden" name={field.name} value="" />
            ) : (
              <Field
                key={field.name}
                field={field}
                value={read(field.name)}
                onChange={(value) => setValues((now) => ({ ...now, [field.name]: value }))}
                error={state.fieldErrors?.[fieldErrorKey(field.name)]}
              />
            ),
          )}
          <ReasonField
            id="correction-reason"
            label="Reason for the correction"
            value={reason}
            onChange={setReason}
            error={state.fieldErrors?.reason}
          />
        </div>
        {problem ? (
          <p className="error" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="form-actions">
          <button ref={reviewButton} type="button" onClick={startReview}>
            Review correction
          </button>
        </div>
      </div>

      {review ? (
        <div className="review" role="region" aria-label="Review the correction">
          <h3 ref={reviewHeading} tabIndex={-1}>
            Check this correction before saving it
          </h3>
          <p className="muted small">{entry.title}</p>
          <ChangeTable changes={review} />
          <p className="review-reason">
            <span className="muted small">Reason</span> {reason.trim()}
          </p>
          <Refusal state={state} />
          <div className="form-actions">
            <button type="submit" disabled={pending}>
              {pending ? 'Saving…' : shopLabel('Confirm correction')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setReview(null)}
            >
              Go back and edit
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

/**
 * Voiding an entry, in the same two steps: say why, then read what voiding
 * takes away and confirm.
 */
export function VoidForm({
  entry,
  draft = null,
}: {
  entry: CorrectableEntry;
  draft?: DraftStart | null;
}) {
  const [state, action, pending] = useActionState(voidEntryAction, EMPTY);
  const [reason, setReason] = useState(draft?.reason ?? '');
  const [reviewing, setReviewing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const hadReview = useRef(false);
  const shopLabel = useShopLabel();

  useEffect(() => {
    if (reviewing) {
      reviewHeading.current?.focus();
      hadReview.current = true;
    } else if (hadReview.current) {
      reviewButton.current?.focus();
      hadReview.current = false;
    }
  }, [reviewing]);

  function startReview() {
    if (reason.trim().length < 3) {
      setProblem('Give a short reason so the history explains itself.');
      return;
    }
    setProblem(null);
    setReviewing(true);
  }

  return (
    <form action={action} className="stack" aria-label="Void this entry">
      <ShopField />
      <EntryKeys entry={entry} draft={draft} />

      <div className="stack" hidden={reviewing}>
        <ReasonField
          id="void-reason"
          label="Reason for voiding"
          value={reason}
          onChange={setReason}
          error={state.fieldErrors?.reason}
        />
        {problem ? (
          <p className="error" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="form-actions">
          <button ref={reviewButton} type="button" className="danger" onClick={startReview}>
            Review void
          </button>
        </div>
      </div>

      {reviewing ? (
        <div className="review is-danger" role="region" aria-label="Review the void">
          <h3 ref={reviewHeading} tabIndex={-1}>
            Check before voiding
          </h3>
          <p>
            <strong>{entry.title}</strong>
          </p>
          <p>{entry.voidEffect}</p>
          <p className="review-reason">
            <span className="muted small">Reason</span> {reason.trim()}
          </p>
          <Refusal state={state} />
          <div className="form-actions">
            <button type="submit" className="danger" disabled={pending}>
              {pending ? 'Voiding…' : shopLabel('Confirm void')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setReviewing(false)}
            >
              Go back
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

/** What names the entry a correction or a void is for, and the draft it came from. */
function EntryKeys({
  entry,
  draft,
}: {
  entry: { readonly kind: string; readonly id: number; readonly version: number };
  draft: DraftStart | null | undefined;
}) {
  return (
    <>
      <input type="hidden" name="kind" value={entry.kind} />
      <input type="hidden" name="id" value={entry.id} />
      <input type="hidden" name="version" value={entry.version} />
      {draft ? <input type="hidden" name="draft" value={draft.id} /> : null}
    </>
  );
}

/** Why the entry is being corrected or voided, which the audit trail keeps. */
function ReasonField({
  id,
  label,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  return (
    <div className="field wide">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        name="reason"
        minLength={REASON_MIN}
        maxLength={REASON_MAX}
        rows={2}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldError message={error} />
    </div>
  );
}

/** The schemas name money fields by their cents, as amountCents. */
function fieldErrorKey(name: string): string {
  if (name === 'amount') return 'amountCents';
  if (name === 'unitPrice') return 'unitPriceCents';
  return name;
}

export function ChangeTable({ changes }: { changes: readonly Change[] }) {
  return (
    <table className="change-table">
      <thead>
        <tr>
          <th scope="col">What</th>
          <th scope="col">Now</th>
          <th scope="col">After</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.label}>
            <th scope="row">{change.label}</th>
            <td>
              <del>{change.before}</del>
            </td>
            <td>
              <ins>{change.after}</ins>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Field({
  field,
  value,
  onChange,
  error,
}: {
  field: FieldSpec;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const id = `correct-${field.name}`;
  const common = {
    id,
    name: field.name,
    required: field.required ?? false,
    value,
  };
  return (
    <div className={field.wide ? 'field wide' : 'field'}>
      <label htmlFor={id}>{field.label}</label>
      {field.type === 'select' ? (
        <ControlledSelect {...common} onChange={(event) => onChange(event.target.value)}>
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </ControlledSelect>
      ) : (
        <input
          {...common}
          type={field.type === 'date' ? 'date' : 'text'}
          inputMode={
            field.type === 'money' ? 'decimal' : field.type === 'integer' ? 'numeric' : undefined
          }
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <FieldError message={error} />
    </div>
  );
}

/**
 * Why the server refused, shown in the review step where the confirm button
 * was pressed. A refused field is also marked in the edit step, one "Go back"
 * away.
 */
function Refusal({ state }: { state: CorrectionState }) {
  const message =
    state.error ?? (state.fieldErrors ? Object.values(state.fieldErrors).join(' ') : null);
  return message ? (
    <p className="error" role="alert">
      {message} Nothing was saved.
    </p>
  ) : null;
}
