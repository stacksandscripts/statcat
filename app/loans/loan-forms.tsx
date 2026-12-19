'use client';

import { useKeptForm } from '@/components/use-kept-form';
import { useBusinessFormat } from '@/components/business-format';
import { FinancialAction, ReviewedForm } from '@/components/financial-action';
import { formatDay } from '@/lib/reporting/days';
import { useEntryForm } from '@/components/use-entry-form';
import { FormMessage } from '@/components/form-message';
import { moneyOf, nameOf } from '@/components/entry-summary';
import { formatCents } from '@/lib/money';
import { ShopField, useShopLabel } from '@/components/shop-field';
import type { FormState } from '@/app/days/actions';
import { saveCashLoan, saveLoanRepayment, writeOffLoan } from './actions';
import { NOTES_MAX, REASON_MAX, REASON_MIN } from '@/lib/text-limits';
import { FieldError } from '@/components/field-error';

const EMPTY: FormState = {};

/** Generated when the page renders, so a double tap resolves to one loan. */
function KeyField({ value }: { value: string }) {
  return <input type="hidden" name="idempotencyKey" value={value} />;
}

export interface BorrowerChoice {
  id: number;
  name: string;
}

export function LendForm({
  submissionKey,
  today,
  borrowers,
  buyersPage = 'credit',
}: {
  submissionKey: string;
  today: string;
  borrowers: BorrowerChoice[];
  /** Where new borrowers are added: Credit, or Lists while Credit is switched off. */
  buyersPage?: 'credit' | 'lists';
}) {
  const addOn =
    buyersPage === 'credit' ? (
      <a href="/deferred">Credit</a>
    ) : (
      <a href="/reference?kind=buyer">Lists</a>
    );
  const money = useBusinessFormat();
  const { state, pending, form, message } = useEntryForm(saveCashLoan, EMPTY, (data) => {
    const amount = moneyOf(data, 'principal', money);
    const borrower = nameOf(data, 'buyerId', borrowers);
    return `Loan${amount ? ` of ${amount}` : ''}${borrower ? ` to ${borrower}` : ''}`;
  });
  const shopLabel = useShopLabel();

  return (
    <ReviewedForm
      reviewTitle="Lend cash"
      reviewDescription="Check the person, date and figures before recording this entry."
    >
      <form aria-busy={pending} {...form} className="stack" aria-label="Lend cash">
        <ShopField />
        <KeyField value={submissionKey} />
        <div className="fields">
          <div className="field">
            <label htmlFor="loan-buyer">Borrower</label>
            <select
              id="loan-buyer"
              name="buyerId"
              defaultValue=""
              required
              disabled={pending}
              aria-describedby="loan-buyer-help"
            >
              <option value="" disabled>
                Select borrower
              </option>
              {borrowers.map((borrower) => (
                <option key={borrower.id} value={borrower.id}>
                  {borrower.name}
                </option>
              ))}
            </select>
            <p id="loan-buyer-help" className="muted small">
              {borrowers.length === 0 ? (
                <>Nobody is listed yet. Add them on {addOn} first.</>
              ) : (
                <>From the same list as credit buyers. Add someone new on {addOn}.</>
              )}
            </p>
            <FieldError message={state.fieldErrors?.buyerId} />
          </div>
          <div className="field">
            <label htmlFor="loan-date">Date lent</label>
            <input
              id="loan-date"
              name="businessDate"
              type="date"
              defaultValue={today}
              required
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="loan-principal">Amount lent</label>
            <input
              id="loan-principal"
              name="principal"
              inputMode="decimal"
              placeholder="0.00"
              required
              disabled={pending}
            />
            <FieldError message={state.fieldErrors?.principalCents} />
          </div>
          <div className="field">
            <label htmlFor="loan-interest">Interest</label>
            <input
              id="loan-interest"
              name="interest"
              inputMode="decimal"
              placeholder="None"
              disabled={pending}
              aria-describedby="loan-interest-help"
            />
            <p id="loan-interest-help" className="muted small">
              Agreed on top, if any. Leave blank for none.
            </p>
            <FieldError message={state.fieldErrors?.interestCents} />
          </div>
          <div className="field wide">
            <label htmlFor="loan-due">Repayment due</label>
            <input id="loan-due" name="dueDate" type="date" disabled={pending} />
            <FieldError message={state.fieldErrors?.dueDate} />
          </div>
          <div className="field wide">
            <label htmlFor="loan-notes">Notes</label>
            <input id="loan-notes" name="notes" maxLength={NOTES_MAX} disabled={pending} />
          </div>
        </div>

        <FormMessage {...message} />
        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Lend cash')}
          </button>
          <span className="muted small">
            Not an expense, and repayments are not revenue. Only interest received counts.
          </span>
        </div>
      </form>
    </ReviewedForm>
  );
}

/** Compact, to sit in the loan's row. */
export function RepaymentForm({
  loanId,
  submissionKey,
  today,
  borrower,
  context,
}: {
  loanId: number;
  submissionKey: string;
  today: string;
  borrower: string;
  context: string;
}) {
  const money = useBusinessFormat();
  const { pending, form, message } = useEntryForm(saveLoanRepayment, EMPTY, (data) => {
    const amount = moneyOf(data, 'amount', money);
    return `Repayment${amount ? ` of ${amount}` : ''} from ${borrower}`;
  });
  const shopLabel = useShopLabel();

  return (
    <FinancialAction
      trigger="Record repayment"
      title={`Repayment from ${borrower}`}
      description={context}
    >
      <ReviewedForm reviewTitle={`Record a repayment from ${borrower}`} reviewDescription={context}>
        <form
          aria-busy={pending}
          {...form}
          className="inline-form payment-form"
          aria-label={`Record a repayment from ${borrower}`}
        >
          <ShopField />
          <input type="hidden" name="loanId" value={loanId} />
          <KeyField value={submissionKey} />
          <input type="hidden" name="businessDate" value={today} />
          <p className="financial-payment-date">
            <span className="muted small">Payment date</span>
            <time dateTime={today}>{formatDay(today)}</time>
          </p>
          <label className="field">
            <span>Repayment amount</span>
            <input
              name="amount"
              inputMode="decimal"
              aria-label={`Repayment amount from ${borrower}`}
              required
              disabled={pending}
            />
          </label>
          <button type="submit" className="secondary" disabled={pending}>
            {pending ? 'Saving…' : shopLabel('Record repayment')}
          </button>
          <FormMessage {...message} />
        </form>
      </ReviewedForm>
    </FinancialAction>
  );
}

/**
 * Gives up on a loan that was real and will not be paid back. A loan recorded
 * in error is voided from Corrections instead.
 */
export function WriteOffLoanForm({
  id,
  version,
  borrower,
  lossCents,
}: {
  id: number;
  version: number;
  borrower: string;
  /** What would be booked as bad debt: the principal not yet repaid. */
  lossCents: number;
}) {
  const money = useBusinessFormat();
  const { state, pending, form } = useKeptForm(writeOffLoan, EMPTY);

  return (
    <ReviewedForm
      reviewTitle={`Write off loan to ${borrower}`}
      reviewDescription={`Writing off books ${formatCents(lossCents, money)} as a bad debt expense and drops unpaid interest. Payments already received stay recorded.`}
    >
      <form
        aria-busy={pending}
        {...form}
        className="void-form"
        aria-label={`Write off the loan to ${borrower}`}
      >
        <ShopField />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <p className="muted small">
          {lossCents === 0
            ? 'The amount lent has come back, so nothing is booked as a loss; unpaid interest is simply dropped.'
            : `${formatCents(lossCents, money)} of the amount lent has not come back. Writing off books it today as a Bad debt expense.`}
        </p>
        <label className="field">
          <span>Reason</span>
          <input
            name="reason"
            minLength={REASON_MIN}
            maxLength={REASON_MAX}
            aria-label={`Reason for writing off the loan to ${borrower}`}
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
