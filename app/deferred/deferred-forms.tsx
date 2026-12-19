'use client';

import { useKeptForm } from '@/components/use-kept-form';
import { useBusinessFormat } from '@/components/business-format';
import { useEffect, useRef, useState } from 'react';
import { formatCents } from '@/lib/money';
import { FinancialAction, ReviewedForm } from '@/components/financial-action';
import { formatDay } from '@/lib/reporting/days';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import { moneyOf, nameOf, unitsOfProduct } from '@/components/entry-summary';
import { SaleGoodsFields } from '@/components/sale-goods';
import type { Catalog } from '@/components/product-picker';
import { saveBuyer, saveDeferredPayment, saveDeferredSale, writeOffSale } from './actions';
import type { FormState } from '@/app/days/actions';
import { ShopField, useShopLabel } from '@/components/shop-field';
import { LIST_NAME_MAX, NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/**
 * The submission key is generated once when the page renders and travels with
 * the form, so a double-click resolves to the row the first attempt created
 * rather than recording the debt twice.
 */
function KeyField({ value }: { value: string }) {
  return <input type="hidden" name="idempotencyKey" value={value} />;
}

export interface BuyerChoice {
  id: number;
  name: string;
}

function AddBuyerForm() {
  const { state, pending, form } = useEntryForm(saveBuyer, EMPTY);
  const shopLabel = useShopLabel();

  return (
    <form aria-busy={pending} {...form} className="stack" aria-label="Add a buyer">
      <ShopField />
      <div className="field">
        <label htmlFor="new-buyer">Name</label>
        <input id="new-buyer" name="name" maxLength={LIST_NAME_MAX} required disabled={pending} />
      </div>
      <button type="submit" disabled={pending}>
        {pending ? 'Adding…' : shopLabel('Add buyer')}
      </button>
      <FieldError message={state.fieldErrors?.name} />
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.ok ? (
        <p className="success" role="status">
          {shopLabel('Buyer added')}. Close this dialog and select their name in the Buyer list.
        </p>
      ) : null}
    </form>
  );
}

function AddBuyerDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="buyer-dialog"
      aria-labelledby="add-buyer-title"
      aria-describedby="add-buyer-description"
      onClose={onClose}
    >
      <div className="panel-head">
        <h2 id="add-buyer-title">Add a buyer</h2>
        <button type="button" className="secondary" onClick={() => dialogRef.current?.close()}>
          Close
        </button>
      </div>
      <div className="panel-body stack">
        <p id="add-buyer-description" className="muted small">
          Only add a buyer if they are not already in the list. Your sale details will stay in
          place.
        </p>
        <AddBuyerForm />
      </div>
    </dialog>
  );
}

export function DeferredSaleForm({
  submissionKey,
  today,
  buyers,
  catalog,
}: {
  submissionKey: string;
  today: string;
  buyers: BuyerChoice[];
  /** The catalog: the goods leave stock as they do on a product sale. */
  catalog: Catalog;
}) {
  const { state, pending, form, message } = useEntryForm(saveDeferredSale, EMPTY, (data) => {
    const buyer = nameOf(data, 'buyerId', buyers);
    const units = unitsOfProduct(data, catalog);
    return `Credit sale${buyer ? ` to ${buyer}` : ''}${units ? ` of ${units}` : ''}`;
  });
  const shopLabel = useShopLabel();
  const [addingBuyer, setAddingBuyer] = useState(false);

  return (
    <>
      <ReviewedForm
        reviewTitle="Record a credit sale"
        reviewDescription="Check the person, date and figures before recording this entry."
      >
        <form aria-busy={pending} {...form} className="stack" aria-label="Record a credit sale">
          <ShopField />
          <KeyField value={submissionKey} />
          <div className="field credit-buyer-field">
            <label htmlFor="cs-buyer">Buyer</label>
            <select
              id="cs-buyer"
              name="buyerId"
              defaultValue=""
              required
              disabled={pending}
              aria-describedby="cs-buyer-help"
            >
              <option value="" disabled>
                Select buyer
              </option>
              {buyers.map((buyer) => (
                <option key={buyer.id} value={buyer.id}>
                  {buyer.name}
                </option>
              ))}
            </select>
            <p id="cs-buyer-help" className="muted small">
              {buyers.length === 0
                ? 'No buyers are listed yet. Add a buyer, then select their name here.'
                : 'Choose the existing buyer who will owe this balance.'}
            </p>
            <FieldError message={state.fieldErrors?.buyerId} />
            <button
              type="button"
              className="buyer-add-trigger"
              aria-haspopup="dialog"
              disabled={pending}
              onClick={() => setAddingBuyer(true)}
            >
              Buyer not listed? Add a buyer
            </button>
          </div>
          <div className="fields">
            <div className="field wide">
              <label htmlFor="cs-date">Date out</label>
              <input
                id="cs-date"
                name="businessDate"
                type="date"
                defaultValue={today}
                required
                disabled={pending}
              />
            </div>
            <SaleGoodsFields
              idPrefix="cs"
              credit
              catalog={catalog}
              disabled={pending}
              fieldErrors={state.fieldErrors}
            />
            <div className="field">
              <label htmlFor="cs-due">Payment due</label>
              <input id="cs-due" name="dueDate" type="date" disabled={pending} />
              <FieldError message={state.fieldErrors?.dueDate} />
            </div>
            <div className="field wide">
              <label htmlFor="cs-notes">Notes</label>
              <input id="cs-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
            </div>
          </div>

          <FormMessage {...message} />
          <div className="form-actions">
            <button type="submit" disabled={pending}>
              {pending ? 'Saving…' : shopLabel('Record credit sale')}
            </button>
            <span className="muted small">
              This records a debt, not revenue. Revenue is counted when payment arrives.
            </span>
          </div>
        </form>
      </ReviewedForm>
      {addingBuyer ? <AddBuyerDialog onClose={() => setAddingBuyer(false)} /> : null}
    </>
  );
}

/** Compact enough to sit in a table row against the debt it settles. */
export function PaymentForm({
  saleId,
  submissionKey,
  today,
  buyerName,
  context,
}: {
  saleId: number;
  submissionKey: string;
  today: string;
  buyerName: string;
  context: string;
}) {
  const money = useBusinessFormat();
  const { pending, form, message } = useEntryForm(saveDeferredPayment, EMPTY, (data) => {
    const amount = moneyOf(data, 'amount', money);
    return `Payment${amount ? ` of ${amount}` : ''} from ${buyerName}`;
  });
  const shopLabel = useShopLabel();

  return (
    <FinancialAction
      trigger="Record payment"
      title={`Payment from ${buyerName}`}
      description={context}
    >
      <ReviewedForm reviewTitle={`Record a payment from ${buyerName}`} reviewDescription={context}>
        <form
          aria-busy={pending}
          {...form}
          className="inline-form payment-form"
          aria-label={`Record a payment from ${buyerName}`}
        >
          <ShopField />
          <input type="hidden" name="saleId" value={saleId} />
          <KeyField value={submissionKey} />
          <input type="hidden" name="businessDate" value={today} />
          <p className="financial-payment-date">
            <span className="muted small">Payment date</span>
            <time dateTime={today}>{formatDay(today)}</time>
          </p>
          <label className="field">
            <span>Payment amount</span>
            <input
              name="amount"
              inputMode="decimal"
              aria-label={`Payment amount from ${buyerName}`}
              required
              disabled={pending}
            />
          </label>
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Record payment')}
          </button>
          <FormMessage {...message} />
        </form>
      </ReviewedForm>
    </FinancialAction>
  );
}

/**
 * Gives up on a debt without pretending the sale never happened.
 *
 * Sits beside the void control rather than replacing it, because the two
 * answer different questions: void is "this was recorded in error", write off
 * is "this was real and we are not going to be paid".
 */
export function WriteOffForm({
  id,
  version,
  businessDate,
  buyerName,
  outstandingCents,
}: {
  id: number;
  version: number;
  businessDate: string;
  buyerName: string;
  outstandingCents: number;
}) {
  const money = useBusinessFormat();
  const { state, pending, form } = useKeptForm(writeOffSale, EMPTY);

  return (
    <ReviewedForm
      reviewTitle={`Write off debt from ${buyerName}`}
      reviewDescription={`This gives up ${formatCents(outstandingCents, money)} still owed. Payments already received stay recorded.`}
    >
      <form
        aria-busy={pending}
        {...form}
        className="void-form"
        aria-label={`Write off the ${buyerName} debt`}
      >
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
            aria-label={`Reason for writing off the ${buyerName} debt`}
            disabled={pending}
            required
          />
        </label>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? 'Writing off…' : 'Write off'}
        </button>
        <FormMessage error={state.error} fieldErrors={state.fieldErrors} ok={state.ok} />
      </form>
    </ReviewedForm>
  );
}
