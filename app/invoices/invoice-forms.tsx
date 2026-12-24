'use client';

import { ControlledCheckbox, ControlledSelect } from '@/components/controlled';
import { useKeptForm } from '@/components/use-kept-form';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useBusinessFormat } from '@/components/business-format';
import { ReviewedForm } from '@/components/financial-action';
import { FormMessage } from '@/components/form-message';
import { moneyOf, nameOf } from '@/components/entry-summary';
import type { Catalog } from '@/components/product-picker';
import { SaleGoodsFields, type SaleGoodsField } from '@/components/sale-goods';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { useEntryForm } from '@/components/use-entry-form';
import { formatCents } from '@/lib/money';
import { formatDay } from '@/lib/reporting/days';
import type { FormState } from '@/app/days/actions';
import type { InvoiceLineFields } from '@/lib/revenue/schemas';
import { MAX_CHARGE_LABEL } from '@/lib/revenue/invoice-text';
import {
  issueInvoiceAction,
  markInvoiceSentAction,
  saveDraftInvoice,
  saveInvoice,
  saveInvoicePayment,
  voidInvoiceAction,
  type InvoiceFormState,
} from './actions';
import { NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';
import { KeyField } from '@/components/key-field';

const EMPTY: InvoiceFormState = {};
// One object for every render: the form hooks tell a reply from the start by identity.
const PLAIN: FormState = {};

export interface BuyerChoice {
  id: number;
  name: string;
  /** The days this buyer is given to pay, which a credit invoice to them starts with. */
  paymentTermsDays?: number | null;
  /** Exempt from sales tax (migration 0016): an invoice to them charges none. */
  taxExempt?: boolean;
}

/** A sales tax an invoice can charge. */
export interface TaxChoice {
  id: number;
  name: string;
  percent: number;
}

/** The common terms, in days; anything else is typed. */
const TERMS = [0, 7, 14, 15, 30, 45, 60, 90] as const;

function termsLabel(days: number): string {
  return days === 0 ? 'Due on receipt' : `Net ${days} (${days} days)`;
}

/** The choice the terms list shows for a number of days. */
function termsChoiceOf(days: number | null | undefined): string {
  if (days === null || days === undefined) return '';
  return (TERMS as readonly number[]).includes(days) ? String(days) : 'custom';
}

/** A date plus some days, as YYYY-MM-DD; null if the date is not one. */
function plusDays(date: string, days: number): string | null {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** What a draft holds, apart from its version, to tell whether it changed. */
function draftValues(draft: DraftValues): string {
  const { version: _version, ...values } = draft;
  return JSON.stringify(values);
}

/** A line's own errors, from the form's `lines.1.weight` and the like. */
function lineErrors(
  errors: Record<string, string> | undefined,
  index: number,
): Record<string, string> | undefined {
  if (!errors) return undefined;
  const prefix = `lines.${index}.`;
  const own = Object.entries(errors).filter(([key]) => key.startsWith(prefix));
  return own.length > 0
    ? Object.fromEntries(own.map(([key, message]) => [key.slice(prefix.length), message]))
    : undefined;
}

/** What a draft holds, to fill the form with when it is edited. */
export interface DraftValues {
  readonly id: number;
  readonly version: number;
  readonly kind: 'cash' | 'credit';
  readonly businessDate: string;
  readonly buyerId: number | null;
  readonly dueDate: string | null;
  readonly paymentTermsDays: number | null;
  readonly customerReference: string | null;
  readonly notes: string | null;
  readonly taxRateId: number | null;
  readonly lines: readonly InvoiceLineFields[];
}

/**
 * A charge on the invoice (migration 0017): delivery, a service, a fee,
 * anything billed that is not stock. What it is, how many and the price
 * each; it takes no stock.
 */
function ChargeFields({
  idPrefix,
  namePrefix,
  disabled,
  fieldErrors,
  initial,
}: {
  idPrefix: string;
  namePrefix: string;
  disabled: boolean;
  fieldErrors: Record<string, string> | undefined;
  initial?: InvoiceLineFields | undefined;
}) {
  return (
    <>
      <div className="field wide">
        <label htmlFor={`${idPrefix}-charge`}>Charge</label>
        <input
          id={`${idPrefix}-charge`}
          name={`${namePrefix}charge`}
          defaultValue={initial?.charge ?? ''}
          placeholder="Delivery, a service or a fee"
          maxLength={MAX_CHARGE_LABEL}
          required
          disabled={disabled}
        />
        <FieldError message={fieldErrors?.charge} />
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-quantity`}>Quantity</label>
        <input
          id={`${idPrefix}-quantity`}
          name={`${namePrefix}quantity`}
          inputMode="numeric"
          defaultValue={initial?.quantity ?? '1'}
          required
          disabled={disabled}
        />
        <FieldError message={fieldErrors?.quantity} />
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-price`}>Unit price</label>
        <input
          id={`${idPrefix}-price`}
          name={`${namePrefix}unitPrice`}
          inputMode="decimal"
          placeholder="0.00"
          defaultValue={initial?.unitPriceCents ?? ''}
          required
          disabled={disabled}
        />
        <FieldError message={fieldErrors?.unitPriceCents} />
      </div>
    </>
  );
}

/** A draft's line as the sale fields name it. */
function lineInitial(line: InvoiceLineFields): Partial<Record<SaleGoodsField, string | null>> {
  return {
    productId: line.productId,
    variantId: line.variantId,
    sizeId: line.sizeId,
    quantity: line.quantity,
    unitPrice: line.unitPriceCents,
    weight: line.weight,
    pricePerUnit: line.pricePerUnitCents,
    discount: line.discount ?? null,
  };
}

/**
 * An invoice's form: its terms (cash, or credit to a named buyer with days to
 * pay), its date, the buyer's reference and its lines, each a product sold in
 * a size or by weight as on a single sale. Lines can be added and taken away
 * until it is saved. A new invoice is issued at once, taking the next number,
 * or saved as a draft to finish and issue later; a draft opened again is
 * changed and saved as a draft.
 */
export function InvoiceForm({
  submissionKey,
  today,
  buyers,
  catalog,
  credit,
  draft,
  taxRates = [],
  defaultTaxRateId = null,
}: {
  submissionKey: string;
  today: string;
  buyers: BuyerChoice[];
  catalog: Catalog;
  /** Whether the business sells on credit; if not, every invoice is cash. */
  credit: boolean;
  /** A draft being changed; a new invoice when left out. */
  draft?: DraftValues;
  /** The sales taxes charged now (migration 0016); none means the choice is not shown. */
  taxRates?: readonly TaxChoice[];
  /** The tax a new invoice starts with. */
  defaultTaxRateId?: number | null;
}) {
  const startTax = draft ? (draft.taxRateId ?? '') : (defaultTaxRateId ?? '');
  const [taxRateId, setTaxRateId] = useState(String(startTax));
  // Lines not taxed, by their key; every line is taxed unless unticked.
  const [untaxed, setUntaxed] = useState<ReadonlySet<number>>(
    () =>
      new Set(
        (draft?.lines ?? []).flatMap((line, index) => (line.taxable === 'false' ? [index] : [])),
      ),
  );
  const editing = draft !== undefined;
  const firstLines = draft && draft.lines.length > 0 ? draft.lines : [null];
  const [kind, setKind] = useState<'cash' | 'credit'>(draft?.kind ?? 'cash');
  const [lines, setLines] = useState<number[]>(firstLines.map((_, index) => index));
  // Lines that are charges (migration 0017), by their key: delivery, a service, a fee.
  const [charges, setCharges] = useState<ReadonlySet<number>>(
    () => new Set((draft?.lines ?? []).flatMap((line, index) => (line?.charge ? [index] : []))),
  );
  const nextLine = useRef(firstLines.length);
  const [buyerId, setBuyerId] = useState(draft?.buyerId ? String(draft.buyerId) : '');
  const [date, setDate] = useState(draft?.businessDate ?? today);
  // A new invoice's date starts as today and moves on with it when the page
  // is redrawn after midnight, unless a date was chosen.
  const [startedOn, setStartedOn] = useState(today);
  if (today !== startedOn) {
    setStartedOn(today);
    if (!editing && date === startedOn) setDate(today);
  }
  const [termsChoice, setTermsChoice] = useState(termsChoiceOf(draft?.paymentTermsDays));
  const [customDays, setCustomDays] = useState(
    termsChoiceOf(draft?.paymentTermsDays) === 'custom' ? String(draft?.paymentTermsDays) : '',
  );
  const anchor = useRef<HTMLSpanElement>(null);
  const { state, pending, form, message, version, markEdited } = useEntryForm(
    editing ? saveDraftInvoice : saveInvoice,
    EMPTY,
    (data) => {
      const buyer = nameOf(data, 'buyerId', buyers);
      const count = lines.length;
      const what = editing || data.get('intent') === 'draft' ? 'Draft invoice' : 'Invoice';
      return `${what} of ${count} ${count === 1 ? 'line' : 'lines'}${buyer ? ` to ${buyer}` : ''}`;
    },
    // A draft's form goes on showing the draft as saved, and is refused if
    // someone else changed the draft while it was being edited.
    {
      resetOnSave: !editing,
      ...(draft ? { version: draft.version, values: draftValues(draft) } : {}),
    },
  );
  const shopLabel = useShopLabel();
  // A refusal's line errors are for the lines as they stood when it was sent.
  // Once a line is removed the ones after it move up, and an error would show
  // on a line it was not about, so they are dropped until the next reply.
  const [movedSince, setMovedSince] = useState<InvoiceFormState | null>(null);
  const lineFieldErrors = movedSince === state ? undefined : state.fieldErrors;

  // A new invoice's form clears itself after a save; the lines start again
  // from one. A draft's is filled again from the draft as saved.
  useEffect(() => {
    const element = anchor.current?.closest('form');
    if (!element || editing) return;
    const reset = () => {
      setKind('cash');
      setBuyerId('');
      setDate(today);
      setTermsChoice('');
      setCustomDays('');
      setTaxRateId(String(defaultTaxRateId ?? ''));
      setUntaxed(new Set());
      setCharges(new Set());
      setLines([nextLine.current++]);
    };
    element.addEventListener('reset', reset);
    return () => element.removeEventListener('reset', reset);
  }, [editing, today, defaultTaxRateId]);

  const chosenBuyer = buyers.find((each) => String(each.id) === buyerId);
  const exempt = chosenBuyer?.taxExempt === true;
  // A draft's tax stays on offer even if it has since been switched off.
  const taxChoices =
    draft?.taxRateId && !taxRates.some((rate) => rate.id === draft.taxRateId)
      ? [
          ...taxRates,
          { id: draft.taxRateId, name: 'The tax this draft was saved with', percent: 0 },
        ]
      : taxRates;
  const taxed = taxRateId !== '';

  const onCredit = credit && kind === 'credit';
  const termsDays =
    termsChoice === 'custom' ? customDays.trim() : termsChoice === '' ? '' : termsChoice;
  const days = termsDays === '' ? null : Number(termsDays);
  const dueFromTerms =
    onCredit && days !== null && Number.isInteger(days) && days >= 0 ? plusDays(date, days) : null;

  return (
    <ReviewedForm
      reviewTitle={editing ? 'Save the draft invoice' : 'Record an invoice'}
      reviewDescription="Check the terms, date and every line before saving this invoice."
    >
      <form
        aria-busy={pending}
        {...form}
        className="stack"
        aria-label={editing ? 'Edit the draft invoice' : 'Record an invoice'}
      >
        <span hidden ref={anchor} />
        <ShopField />
        <KeyField value={submissionKey} />
        {draft ? (
          <>
            <input type="hidden" name="id" value={draft.id} />
            <input type="hidden" name="version" value={version} />
          </>
        ) : null}
        <div className="fields">
          {credit ? (
            <div className="field">
              <label htmlFor="inv-kind">Sale</label>
              <ControlledSelect
                id="inv-kind"
                name="kind"
                value={kind}
                onChange={(event) => setKind(event.target.value === 'credit' ? 'credit' : 'cash')}
                disabled={pending}
              >
                <option value="cash">Cash sale: paid now</option>
                <option value="credit">On credit: paid later</option>
              </ControlledSelect>
            </div>
          ) : (
            <input type="hidden" name="kind" value="cash" />
          )}
          <div className="field">
            <label htmlFor="inv-date">Date</label>
            <input
              id="inv-date"
              name="businessDate"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.businessDate} />
          </div>
          <div className="field">
            <label htmlFor="inv-buyer">{onCredit ? 'Buyer' : 'Buyer (optional)'}</label>
            <ControlledSelect
              id="inv-buyer"
              name="buyerId"
              value={buyerId}
              onChange={(event) => {
                setBuyerId(event.target.value);
                // A buyer's agreed days to pay fill the terms in.
                const chosen = buyers.find((each) => String(each.id) === event.target.value);
                // An exempt buyer is charged no sales tax.
                if (chosen?.taxExempt) setTaxRateId('');
                if (chosen && chosen.paymentTermsDays !== undefined) {
                  setTermsChoice(termsChoiceOf(chosen.paymentTermsDays));
                  setCustomDays(
                    termsChoiceOf(chosen.paymentTermsDays) === 'custom'
                      ? String(chosen.paymentTermsDays)
                      : '',
                  );
                }
              }}
              required={onCredit}
              disabled={pending}
              aria-describedby="inv-buyer-help"
            >
              <option value="">{onCredit ? 'Select buyer' : 'No buyer named'}</option>
              {buyers.map((buyer) => (
                <option key={buyer.id} value={buyer.id}>
                  {buyer.name}
                </option>
              ))}
            </ControlledSelect>
            <p id="inv-buyer-help" className="muted small">
              {onCredit
                ? 'Who will owe this invoice. Their billing details are under Lists → Buyers.'
                : 'Name a buyer to print them on the invoice, or leave it for a walk-in sale.'}
            </p>
            <FieldError message={state.fieldErrors?.buyerId} />
          </div>
          {onCredit ? (
            <div className="field">
              <label htmlFor="inv-terms">Payment terms</label>
              <ControlledSelect
                id="inv-terms"
                // Sent as the hidden field below; marked so the review reads it out.
                data-review=""
                value={termsChoice}
                onChange={(event) => setTermsChoice(event.target.value)}
                disabled={pending}
              >
                <option value="">None agreed: set a date or leave open</option>
                {TERMS.map((each) => (
                  <option key={each} value={each}>
                    {termsLabel(each)}
                  </option>
                ))}
                <option value="custom">Another number of days</option>
              </ControlledSelect>
              <input type="hidden" name="paymentTermsDays" value={termsDays} />
              <FieldError message={state.fieldErrors?.paymentTermsDays} />
            </div>
          ) : null}
          {onCredit && termsChoice === 'custom' ? (
            <div className="field">
              <label htmlFor="inv-days">Days to pay</label>
              <input
                id="inv-days"
                data-review=""
                inputMode="numeric"
                value={customDays}
                onChange={(event) => setCustomDays(event.target.value)}
                required
                disabled={pending}
              />
            </div>
          ) : null}
          {onCredit ? (
            termsChoice === '' ? (
              <div className="field">
                <label htmlFor="inv-due">Payment due</label>
                <input
                  id="inv-due"
                  name="dueDate"
                  type="date"
                  defaultValue={draft?.paymentTermsDays === null ? (draft.dueDate ?? '') : ''}
                  disabled={pending}
                />
                <FieldError message={state.fieldErrors?.dueDate} />
              </div>
            ) : (
              <div className="field">
                <span className="label">Payment due</span>
                <p className="muted small" aria-live="polite">
                  {dueFromTerms
                    ? `${formatDay(dueFromTerms)}, counted from the date it is issued`
                    : 'Counted from the date it is issued'}
                </p>
              </div>
            )
          ) : null}
          <div className="field">
            <label htmlFor="inv-reference">Buyer’s reference (optional)</label>
            <input
              id="inv-reference"
              name="customerReference"
              defaultValue={draft?.customerReference ?? ''}
              maxLength={60}
              disabled={pending}
              aria-describedby="inv-reference-help"
            />
            <p id="inv-reference-help" className="muted small">
              Their purchase order or job number, printed on the invoice.
            </p>
            <FieldError message={state.fieldErrors?.customerReference} />
          </div>
          {taxChoices.length > 0 ? (
            <div className="field">
              <label htmlFor="inv-tax">Sales tax</label>
              <ControlledSelect
                id="inv-tax"
                name="taxRateId"
                value={taxRateId}
                onChange={(event) => setTaxRateId(event.target.value)}
                disabled={pending || exempt}
                aria-describedby="inv-tax-help"
              >
                <option value="">No sales tax</option>
                {taxChoices.map((rate) => (
                  <option key={rate.id} value={rate.id}>
                    {rate.percent > 0 ? `${rate.name} (${rate.percent}%)` : rate.name}
                  </option>
                ))}
              </ControlledSelect>
              {exempt ? <input type="hidden" name="taxRateId" value="" /> : null}
              <p id="inv-tax-help" className="muted small">
                {exempt
                  ? 'This buyer is exempt from sales tax, so none is charged.'
                  : 'Charged on each line ticked as taxed. Settings → Sales tax holds the rates.'}
              </p>
              <FieldError message={state.fieldErrors?.taxRateId} />
            </div>
          ) : null}
        </div>

        <ol className="invoice-lines" aria-label="Invoice lines">
          {lines.map((key, index) => (
            <li key={key}>
              <fieldset className="invoice-line" data-review-group={`Line ${index + 1}`}>
                <legend>
                  <span>Line {index + 1}</span>
                  {lines.length > 1 ? (
                    <button
                      type="button"
                      className="secondary small-button"
                      onClick={() => {
                        markEdited();
                        // The refusal named its lines by their place, which
                        // this changes.
                        setMovedSince(state);
                        setLines((all) => all.filter((each) => each !== key));
                      }}
                      disabled={pending}
                      aria-label={`Remove line ${index + 1}`}
                    >
                      Remove
                    </button>
                  ) : null}
                </legend>
                <div className="fields">
                  {charges.has(key) ? (
                    <ChargeFields
                      idPrefix={`inv-${key}`}
                      namePrefix={`lines.${index}.`}
                      disabled={pending}
                      fieldErrors={lineErrors(lineFieldErrors, index)}
                      initial={draft && key < draft.lines.length ? draft.lines[key] : undefined}
                    />
                  ) : (
                    <SaleGoodsFields
                      idPrefix={`inv-${key}`}
                      namePrefix={`lines.${index}.`}
                      credit={onCredit}
                      catalog={catalog}
                      disabled={pending}
                      fieldErrors={lineErrors(lineFieldErrors, index)}
                      initial={
                        draft && key < draft.lines.length
                          ? lineInitial(draft.lines[key]!)
                          : undefined
                      }
                    />
                  )}
                </div>
                <input
                  type="hidden"
                  name={`lines.${index}.taxable`}
                  value={untaxed.has(key) ? 'false' : 'true'}
                />
                {taxed && !exempt ? (
                  <label className="small line-taxed" htmlFor={`inv-${key}-taxed`}>
                    <ControlledCheckbox
                      id={`inv-${key}-taxed`}
                      checked={!untaxed.has(key)}
                      onChange={(event) =>
                        setUntaxed((all) => {
                          const next = new Set(all);
                          if (event.target.checked) next.delete(key);
                          else next.add(key);
                          return next;
                        })
                      }
                      disabled={pending}
                    />{' '}
                    Taxed
                  </label>
                ) : null}
              </fieldset>
            </li>
          ))}
        </ol>
        <FieldError message={state.fieldErrors?.lines} />
        <div>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              markEdited();
              setLines((all) => [...all, nextLine.current++]);
            }}
            disabled={pending || lines.length >= 100}
          >
            Add a line
          </button>{' '}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const key = nextLine.current++;
              markEdited();
              setCharges((all) => new Set(all).add(key));
              setLines((all) => [...all, key]);
            }}
            disabled={pending || lines.length >= 100}
          >
            Add a charge
          </button>
        </div>

        <div className="field">
          <label htmlFor="inv-notes">Notes</label>
          <input
            id="inv-notes"
            name="notes"
            maxLength={NOTES_MAX}
            defaultValue={draft?.notes ?? ''}
            disabled={pending}
          />
        </div>

        <FormMessage {...message} />
        {message.ok && state.invoice && !editing ? (
          <p className="small">
            <Link href={`/invoices/${state.invoice.id}`}>
              Open {state.invoice.number ? `invoice ${state.invoice.number}` : 'the draft'}
            </Link>
          </p>
        ) : null}
        <div className="form-actions">
          {editing ? (
            <button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save draft'}
            </button>
          ) : (
            <>
              <button type="submit" name="intent" value="issue" disabled={pending}>
                {pending ? 'Saving…' : shopLabel('Issue invoice')}
              </button>
              <button
                type="submit"
                name="intent"
                value="draft"
                className="secondary"
                disabled={pending}
              >
                Save as draft
              </button>
            </>
          )}
          <span className="muted small">
            {editing
              ? 'A draft takes no number and no stock until it is issued.'
              : onCredit
                ? 'Issuing records what the buyer owes. Profit and loss counts it on the invoice’s date; takings count each payment as it arrives. A draft takes no number and no stock.'
                : 'Issuing records each line as a product sale, which leaves stock. A draft takes no number and no stock.'}
          </span>
        </div>
      </form>
    </ReviewedForm>
  );
}

/** Issues a draft: it takes the next number, and its lines leave stock. */
export function IssueInvoiceForm({
  id,
  version,
  today,
}: {
  id: number;
  version: number;
  today: string;
}) {
  const { state, pending, form } = useKeptForm(issueInvoiceAction, EMPTY);

  return (
    <form aria-busy={pending} {...form} className="stack" aria-label="Issue the invoice">
      <ShopField />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <div className="fields">
        <div className="field">
          <label htmlFor="issue-date">Invoice date</label>
          <input
            id="issue-date"
            name="businessDate"
            type="date"
            defaultValue={today}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.businessDate} />
        </div>
      </div>
      {state.fieldErrors && Object.keys(state.fieldErrors).some((key) => key !== 'businessDate') ? (
        <ul className="error small">
          {Object.entries(state.fieldErrors)
            .filter(([key]) => key !== 'businessDate')
            .map(([key, text]) => (
              <li key={key}>
                {key.startsWith('lines.') ? `Line ${Number(key.split('.')[1]) + 1}: ` : ''}
                {text}
              </li>
            ))}
        </ul>
      ) : null}
      <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Issuing…' : 'Issue invoice'}
        </button>
        <span className="muted small">
          It takes the next number, its lines leave stock, and it can no longer be edited.
        </span>
      </div>
    </form>
  );
}

/** Records the day an issued invoice went to its buyer. */
export function MarkSentForm({
  id,
  version,
  today,
  sentOn,
}: {
  id: number;
  version: number;
  today: string;
  sentOn: string | null;
}) {
  const { state, pending, form } = useKeptForm(markInvoiceSentAction, PLAIN);

  return (
    <form aria-busy={pending} {...form} className="stack" aria-label="Mark as sent">
      <ShopField />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <div className="fields">
        <div className="field">
          <label htmlFor="sent-on">Date sent</label>
          <input
            id="sent-on"
            name="sentOn"
            type="date"
            defaultValue={sentOn ?? today}
            required
            disabled={pending}
          />
          <FieldError message={state.fieldErrors?.sentOn} />
        </div>
      </div>
      <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      <div className="form-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Saving…' : sentOn ? 'Change date sent' : 'Mark as sent'}
        </button>
        <span className="muted small">
          Download the PDF and send it yourself; this records the day it went.
        </span>
      </div>
    </form>
  );
}

/** Money received against a credit invoice, paid over its lines oldest first. */
export function InvoicePaymentForm({
  invoiceId,
  submissionKey,
  today,
  outstandingCents,
}: {
  invoiceId: number;
  submissionKey: string;
  today: string;
  outstandingCents: number;
}) {
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveInvoicePayment, PLAIN, (data) => {
    const amount = moneyOf(data, 'amount', money);
    return `Payment${amount ? ` of ${amount}` : ''}`;
  });
  const shopLabel = useShopLabel();
  const description = `${formatCents(outstandingCents, money)} outstanding. Record only money actually received.`;

  return (
    <ReviewedForm reviewTitle="Record a payment" reviewDescription={description}>
      <form aria-busy={pending} {...form} className="stack" aria-label="Record a payment">
        <ShopField />
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <KeyField value={submissionKey} />
        <div className="fields">
          <div className="field">
            <label htmlFor="pay-date">Payment date</label>
            <input
              id="pay-date"
              name="businessDate"
              type="date"
              defaultValue={today}
              required
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="pay-amount">Payment amount</label>
            <input
              id="pay-amount"
              name="amount"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.amountCents} />
          </div>
          <div className="field wide">
            <label htmlFor="pay-notes">Notes</label>
            <input id="pay-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
          </div>
        </div>
        <FormMessage {...message} />
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Record payment')}
          </button>
          <span className="muted small">{description}</span>
        </div>
      </form>
    </ReviewedForm>
  );
}

/** Voiding an invoice: every line with it, for one reason. */
export function VoidInvoiceForm({
  id,
  version,
  businessDate,
  number,
}: {
  id: number;
  version: number;
  businessDate: string;
  number: string;
}) {
  const { state, pending, form } = useKeptForm(voidInvoiceAction, PLAIN);

  return (
    <ReviewedForm
      reviewTitle={`Void invoice ${number}`}
      reviewDescription={`Voids the invoice and every line on it, and puts their stock back. It stays listed, marked void, from ${formatDay(businessDate)}.`}
    >
      <form aria-busy={pending} {...form} className="void-form" aria-label={`Void ${number}`}>
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="businessDate" value={businessDate} />
        <label className="field">
          <span>Reason</span>
          <input
            name="reason"
            minLength={REASON_MIN}
            maxLength={REASON_MAX}
            aria-label={`Reason for voiding ${number}`}
            required
            disabled={pending}
          />
        </label>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Voiding…' : 'Void invoice'}
        </button>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </ReviewedForm>
  );
}
