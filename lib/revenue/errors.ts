/**
 * Failures the daily workflow needs to explain, rather than merely report.
 *
 * Each corresponds to something a person did that the system must refuse for a
 * reason they can act on: someone else edited the row first, the books are
 * closed, or the day already has a figure.
 */

import { formatDay } from '@/lib/reporting/days';

/**
 * What every edit conflict says, with only the thing named changing, so the
 * sentence is learned once: what happened, that nothing was saved, and what to
 * do about it.
 */
export function editConflict(what: string): string {
  return `Someone else changed this ${what} while you had it open, so nothing was saved. Reload the page to see their version, then make your change again.`;
}

export class ConcurrentEditError extends Error {
  constructor() {
    super(editConflict('entry'));
    this.name = 'ConcurrentEditError';
  }
}

/**
 * A business date as people read it, "Tue 1 Dec 2026", for a refusal. The ISO
 * form appears nowhere else a person looks, so a refusal should not be the
 * one place it does.
 */
function dayInWords(businessDate: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(businessDate) ? formatDay(businessDate) : 'That date';
}

export class ClosedPeriodError extends Error {
  readonly businessDate: string;

  constructor(businessDate: string) {
    super(`${dayInWords(businessDate)} is in a closed period, so nothing was saved.`);
    this.name = 'ClosedPeriodError';
    this.businessDate = businessDate;
  }
}

/**
 * Said after a closed-period refusal. A closed period holds for everyone,
 * administrators and the owner included (migration 0003), so the way forward
 * is always the same one.
 */
export const REOPEN_FIRST = 'An administrator or the owner can reopen it under Periods.';

/**
 * A retry found neither a new row nor the row it should have matched.
 *
 * Every entry carries an idempotency key, so a resubmitted form resolves to the
 * row the first attempt created rather than writing a second one. When the
 * insert is skipped the code re-selects by that key — and until now asserted a
 * row came back. The assertion held, because the key is unique and nothing in
 * this schema is hard-deleted, but it turned a surprise into a crash instead of
 * something a person could act on.
 *
 * If it is ever raised, the entry may or may not exist, and the honest thing to
 * say is that it must be checked rather than re-entered blindly.
 */
export class EntryNotFoundAfterRetryError extends Error {
  constructor(what: string) {
    super(
      `That ${what} was submitted twice, and the entry the first attempt created cannot be found. ` +
        'Reload the day and check what was recorded before entering it again.',
    );
    this.name = 'EntryNotFoundAfterRetryError';
  }
}

/**
 * The credit ledger refused a change, for a reason a person can act on.
 *
 * Each reason has its own SQLSTATE (migration 0023). They used to share
 * check_violation and be told apart by phrases in the message, so a reworded
 * trigger — or a refusal nobody had written a phrase for — reached the person
 * as an error page. Repricing a sale below what had been paid did exactly that.
 */
export type LedgerRefusal =
  | 'feature_off'
  | 'overpayment'
  | 'voided_sale'
  | 'sale_has_payments'
  | 'shop_mismatch'
  | 'below_paid'
  | 'buyer_not_in_shop'
  | 'lines_total'
  | 'loan_overpayment'
  | 'loan_closed'
  | 'loan_has_repayments'
  | 'loan_shop_mismatch'
  | 'loan_below_repaid'
  | 'bad_debt_fixed'
  | 'staff_required'
  | 'staff_not_pay'
  | 'staff_not_in_shop'
  | 'advance_overdrawn'
  | 'advance_owner_only'
  | 'advance_stays_pay'
  | 'invoice_last_line'
  | 'line_too_large'
  | 'price_rounds_to_zero'
  | 'payee_required'
  | 'payee_not_for_category'
  | 'payee_not_salary'
  | 'insufficient_stock'
  | 'product_retired'
  | 'product_unknown'
  | 'product_type_unknown'
  | 'product_type_retired'
  | 'tax_rate_unknown'
  | 'size_not_of_type'
  | 'size_retired'
  | 'unit_fixed'
  | 'whole_units'
  | 'unit_precision'
  | 'not_by_weight'
  | 'wrong_measure'
  | 'discount_too_large'
  | 'prices_admin'
  | 'return_too_many'
  | 'return_not_of_sale'
  | 'refund_too_large'
  | 'return_fixed'
  | 'return_line_fixed'
  | 'refund_needs_payment'
  | 'adjustment_reason'
  | 'stocktake_fixed'
  | 'category_stock'
  | 'category_outside_profit'
  | 'bill_has_payments'
  | 'bill_category'
  | 'bill_payee'
  | 'bill_voided'
  | 'bill_payment'
  | 'bill_payment_fixed'
  | 'skip_fixed'
  | 'money_in_rules'
  | 'till_check_rules'
  | 'count_sales_rules'
  | 'count_more_than_books'
  | 'count_needs_price'
  | 'count_no_each'
  | 'schedule_admin'
  | 'schedule_fixed'
  | 'schedule_period'
  | 'invoice_mismatch'
  | 'variant_choice'
  | 'variant_rules'
  | 'variant_not_of_product'
  | 'variant_taken'
  | 'transfer_same_shop'
  | 'shop_retired'
  | 'shop_not_yours'
  | 'entry_link_fixed'
  | 'written_off'
  | 'write_off_admin'
  | 'date_too_far'
  | 'date_too_early'
  | 'amount_too_large'
  | 'text_too_long'
  | 'invoice_details_fixed'
  | 'invoice_issued'
  | 'invoice_tax';

export const LEDGER_MESSAGES: Record<LedgerRefusal, string> = {
  overpayment:
    'That payment is more than is still owed on this sale. Check the outstanding figure and enter the remainder.',
  voided_sale: 'That sale has been voided, so no further payment can be recorded against it.',
  sale_has_payments:
    'This sale has payments against it, so voiding it would leave that money counted with nothing behind it. Void the payments first, or write the debt off instead.',
  shop_mismatch: 'That payment belongs to a different shop than the sale it settles.',
  below_paid:
    'That would price the sale below what has already been paid against it. Keep the total at least that high, or void a payment first.',
  lines_total:
    "The day's counter figure does not match its lines. Nothing was saved; reload the day and enter each line again.",
  loan_overpayment:
    'That repayment is more than is still owed on this loan. Check the outstanding figure and enter the remainder.',
  loan_closed:
    'That loan has been voided or written off, so its repayments can no longer be recorded or changed.',
  loan_has_repayments:
    'This loan has repayments against it, so it cannot be voided. Void the repayments first, or write the loan off instead.',
  loan_shop_mismatch: 'That repayment belongs to a different shop than the loan it pays back.',
  loan_below_repaid:
    'That would make the loan smaller than what has already been repaid against it. Keep the total at least that high, or void a repayment first.',
  bad_debt_fixed:
    'This expense is the bad debt of a written-off loan, so it changes only with the loan and cannot be corrected or voided on its own.',
  staff_required:
    'Choose who was paid. A salary expense names the person it paid, and once named keeps one.',
  staff_not_pay:
    'Only a salary expense names a person paid. Leave "Paid to" empty, or file it as salary.',
  staff_not_in_shop:
    'That person does not work at this shop. The owner sets where each person works, on the Pay page.',
  advance_overdrawn:
    'That would take more off pay than this person owes in advances. If an advance has already been taken off later pay, correct that pay first.',
  advance_owner_only: 'Only the owner records an advance or takes one off pay.',
  line_too_large: 'That weight at that price comes to more than can be recorded on one line.',
  price_rounds_to_zero:
    'That weight at that price comes to less than half a cent, so there is nothing to record. Check the weight and the price.',
  invoice_last_line:
    'This is the last line of its invoice, and an issued invoice cannot be left with nothing on it. Void the invoice instead.',
  advance_stays_pay:
    'This payment is an advance, or has an advance taken off it, so it stays filed under pay. Void it and record the expense again instead.',
  payee_required:
    'Choose who was paid. An expense names who it was paid to, and once named keeps one. If they are not in the list, add them under Lists → Payees.',
  payee_not_for_category:
    'That payee is not paid under this category. Choose one that is, or tag them with this category under Lists → Payees.',
  payee_not_salary:
    'Salary is paid to staff, not a payee. Clear the payee, or file it under another category.',
  insufficient_stock:
    'There is not enough of that product in stock at this shop. Check the size and quantity, or add stock under Stock: receive it, or move some here from another shop.',
  product_retired:
    'That product has been retired, so it cannot be sold. Choose another, or reactivate it under Stock.',
  product_unknown: 'That product is not in the catalog. Reload the page and choose it again.',
  product_type_unknown:
    'That product type is not in the catalog. Reload the page and choose it again.',
  product_type_retired:
    'That product type has been retired, so no new product can be added to it. Reactivate it under Stock → Product types first.',
  tax_rate_unknown:
    'That sales tax is not charged any more, or is not on the list. Reload the page and choose another.',
  size_not_of_type:
    "That size is not one of this product's type. Reload the page and choose the size again.",
  size_retired:
    'That size has been retired, so it cannot be sold. Choose another, or reactivate it under Stock → Product types.',
  unit_fixed:
    'How this is measured is fixed once it has products, stock or sales, so it cannot change. Add a new product type instead.',
  whole_units: 'This product is counted in whole units. Enter a whole number.',
  unit_precision:
    'Enter that with fewer decimals: at most three for grams, kilograms, millilitres or litres, two for pounds and one for ounces or fluid ounces.',
  not_by_weight:
    'That product is sold by count, so it cannot be sold by weight or volume. Choose one of its sizes instead.',
  wrong_measure:
    'That product is measured by weight or by volume, and the price is per a unit of the other. Price it per a unit of its own measure.',
  discount_too_large:
    'A discount cannot be more than the line comes to, and on a credit sale it must leave something owed. Lower the discount, or correct the quantity or price.',
  prices_admin: 'Only an administrator or the owner sets selling prices.',
  return_too_many:
    'That is more than is left to return from this sale, counting earlier returns. A sale with returns cannot be voided or made smaller than what came back; void the returns first.',
  return_not_of_sale:
    'That cannot be returned. A return must be of a sale that has not been voided, in the same shop, dated on or after the sale. A charge line, such as delivery, has no stock to return.',
  refund_too_large:
    'That refund is more than can be given back. A cash refund on a credit sale can be at most what the buyer has paid so far.',
  return_line_fixed:
    'Part of this sale has been returned, so its product and price are fixed (the refund was worked out from them). The quantity can still be corrected. To change the rest, void the returns, correct the sale, then record the returns again.',
  refund_needs_payment:
    'Some of what was paid on this sale has been given back in cash, so its payments cannot drop below that. Void the return first, then the payment.',
  adjustment_reason:
    'Say why the count changed: recounted, damaged, expired, stolen, used in the shop, found, entered wrongly or other.',
  stocktake_fixed:
    'A count is fixed once saved. Correct or void the adjustment it made, under Corrections, if a figure was wrong.',
  bill_has_payments:
    'That bill has payments, so it cannot be voided, moved to another shop, dated after them or lowered below what was paid. Void the payments first.',
  bill_category:
    'Bills cannot be filed under a category that pays staff or that the app fills in itself. Choose another category.',
  bill_payee:
    'That supplier is not paid under this category. Choose one who is, or tag them with this category under Lists → Payees.',
  bill_voided:
    'That bill has been voided, so it stays voided. Record it again if it is still owed.',
  bill_payment:
    'That payment does not fit the bill: it must be dated on or after the bill, in the same shop, and no more than is left to pay. A voided bill takes no payments.',
  bill_payment_fixed:
    "This expense pays a bill, so it stays under the bill's category and supplier. Its amount and notes can be corrected; if the bill itself was wrong, void the payment and the bill and enter them again.",
  skip_fixed:
    'A skipped period can only be undone, once, by an administrator or the owner, with a reason. Reload the page to see the repeating bill as it is.',
  schedule_admin: 'Only an administrator or the owner can set up or change a repeating bill.',
  schedule_fixed:
    'Once a bill has been added or a period skipped, a repeating bill keeps its shop, how often it comes and its first date. End it and set up a new one instead.',
  schedule_period:
    'That is not a period this repeating bill can take: it falls outside its dates, was skipped, already has a bill, or comes after the day the repeating bill was paused. Reload the page to see what is due.',
  category_stock:
    'Only the owner says which categories buy stock, and a category that pays staff, or that the app files into itself, cannot.',
  money_in_rules:
    'Money in is fixed once recorded: void it, once, with a reason, and record it again if it was wrong. A refund names a supplier who is paid under its category, and the category neither pays staff nor is one the app files into.',
  till_check_rules:
    'A day’s till is checked once, and a check is fixed once recorded. To change it, an administrator or the owner voids it with a reason, and the till is counted again.',
  count_sales_rules:
    'Those sales did not add up to the count, so nothing was saved. Reload the page and count again.',
  count_more_than_books:
    'More was counted, given away or damaged than the books hold for that day, so nothing was saved. Receive the stock that came in first, or check the count.',
  count_needs_price:
    'Enter the price for each product that sold, so nothing was saved. A saved selling price fills it in.',
  count_no_each:
    'That product has no “Each” size to sell it by, so nothing was saved. Bring the size back under Stock, or count it on Count stock instead.',
  category_outside_profit:
    'Only the owner says which categories are not a cost of the business, and a category that buys stock, pays staff, or that the app files into itself, cannot be one.',
  return_fixed:
    'A return, and the stock it put back, are fixed once recorded. Void the return and record it again if it was wrong.',
  invoice_mismatch:
    'Every line on an invoice must have the same shop and date, and on a credit invoice the same buyer. To move a line, void it and add it again on the right invoice.',
  variant_choice:
    'This product comes in variants, so choose which one, and it must not be retired. Reactivate a retired one under Stock → Manage product.',
  variant_rules:
    'This product has stock that is not counted by variant. Count it down to nothing under Stock first, add its variants, then receive the stock into each one.',
  transfer_same_shop: 'Stock is moved to another shop. Choose a shop other than this one.',
  variant_taken: 'This product already has a variant by that name. Choose another label.',
  variant_not_of_product:
    "That variant is not one of this product's. Reload the page and choose it again.",
  shop_retired:
    'This shop has been retired, so nothing new can be recorded in it. What it recorded can still be corrected. The owner can reactivate it under Shops.',
  feature_off:
    'That part of the app is switched off in Settings, so nothing new can be recorded in it. What it recorded can still be corrected.',
  entry_link_fixed:
    'An entry stays in its shop, and a payment or repayment stays with what it pays. Void it and record it again where it belongs.',
  written_off:
    'That sale or loan has been written off, so it is fixed: nothing more can be paid against it, and it and its payments can no longer be changed or voided.',
  write_off_admin: 'Only an administrator or the owner can write off a debt.',
  invoice_details_fixed:
    'An issued invoice keeps the details it was issued with, so a reprint matches what was sent. Void it and issue a new one if they were wrong.',
  invoice_issued:
    'That invoice has already been issued, so it can no longer be edited as a draft. Reload the page to see it.',
  invoice_tax:
    'That sales tax cannot be charged on this invoice: either the tax is switched off, or the buyer is exempt from sales tax. Choose another tax, or none.',
  shop_not_yours:
    'You do not work at this shop, so nothing was saved. If you should, ask the owner to add it to your account.',
  date_too_far:
    'That date is further ahead than entries can be dated. Check the year and the month, then enter it again.',
  date_too_early:
    'That date is earlier than entries can be dated. Check the year, then enter it again.',
  amount_too_large:
    'That amount is too large, so nothing was saved. One amount, or one line, can come to at most one billion.',
  text_too_long:
    'Some of that text is longer than can be saved. Shorten the notes, reason or name, then try again.',
  buyer_not_in_shop:
    "That buyer is not on this shop's list. Each shop keeps its own buyers; choose one from this shop's list, or add them to it.",
};

export class LedgerRefusalError extends Error {
  readonly reason: LedgerRefusal;

  constructor(reason: LedgerRefusal) {
    super(LEDGER_MESSAGES[reason]);
    this.name = 'LedgerRefusalError';
    this.reason = reason;
  }
}

/** Each ledger refusal's code, and nothing else raises these. */
const LEDGER_CODES: Record<string, LedgerRefusal> = {
  SC002: 'overpayment',
  SC003: 'voided_sale',
  SC004: 'sale_has_payments',
  SC005: 'shop_mismatch',
  SC006: 'below_paid',
  SC007: 'lines_total',
  SC008: 'loan_overpayment',
  SC009: 'loan_closed',
  SC010: 'loan_has_repayments',
  SC011: 'loan_shop_mismatch',
  SC012: 'loan_below_repaid',
  SC013: 'bad_debt_fixed',
  SC014: 'staff_required',
  SC015: 'staff_not_pay',
  SC016: 'payee_required',
  SC017: 'payee_not_for_category',
  SC018: 'payee_not_salary',
  SC019: 'insufficient_stock',
  SC020: 'size_not_of_type',
  SC021: 'unit_fixed',
  SC022: 'whole_units',
  SC027: 'shop_retired',
  SC033: 'feature_off',
  SC036: 'entry_link_fixed',
  SC037: 'written_off',
  SC039: 'write_off_admin',
  SC040: 'date_too_far',
  SC041: 'not_by_weight',
  SC042: 'invoice_mismatch',
  SC043: 'variant_choice',
  SC044: 'variant_rules',
  SC045: 'invoice_details_fixed',
  SC046: 'invoice_issued',
  SC047: 'invoice_tax',
  SC050: 'shop_not_yours',
  SC058: 'staff_not_in_shop',
  SC059: 'advance_overdrawn',
  SC060: 'advance_owner_only',
  SC061: 'prices_admin',
  SC062: 'invoice_last_line',
  SC063: 'return_too_many',
  SC064: 'return_not_of_sale',
  SC065: 'refund_too_large',
  SC066: 'return_fixed',
  SC067: 'adjustment_reason',
  SC068: 'stocktake_fixed',
  SC069: 'category_stock',
  SC070: 'bill_has_payments',
  SC071: 'bill_payment',
  SC072: 'schedule_admin',
  SC073: 'schedule_period',
  SC080: 'date_too_early',
  SC081: 'return_line_fixed',
  SC082: 'bill_payment_fixed',
  SC083: 'refund_needs_payment',
  SC084: 'skip_fixed',
  SC085: 'category_outside_profit',
  SC086: 'bill_category',
  SC087: 'bill_payee',
  SC088: 'bill_voided',
  SC089: 'schedule_fixed',
  SC090: 'money_in_rules',
  SC091: 'till_check_rules',
  SC092: 'count_sales_rules',
  SC093: 'tax_rate_unknown',
  SC094: 'wrong_measure',
};

/** The checks that keep a discount within its line (migration 0027). */
const DISCOUNT_CHECKS = new Set(['bulk_sales_discount', 'deferred_sales_discount']);
const CHECK_VIOLATION = '23514';

/** The foreign keys that tie a line's variant to its product (migration 0009). */
const VARIANT_FKS = new Set([
  'bulk_sales_variant_fk',
  'deferred_sales_variant_fk',
  'stock_movements_variant_fk',
]);
const FOREIGN_KEY_VIOLATION = '23503';

/**
 * A change aimed at a row of another shop.
 *
 * The forms only ever show the current shop's rows, and a stale tab is refused
 * before this is reached, so this is a request that named a row by hand. It is
 * refused all the same, with nothing changed, and said plainly rather than as
 * an edit conflict.
 */
export class EntryInAnotherShopError extends Error {
  constructor() {
    super(
      'That entry belongs to another shop, so nothing was changed. Switch to that shop to change it.',
    );
    this.name = 'EntryInAnotherShopError';
  }
}

export class DuplicateDateError extends Error {
  readonly businessDate: string;

  constructor(businessDate: string) {
    super(
      `${dayInWords(businessDate)} already has a revenue figure, so nothing was saved. Correct that one under Corrections instead.`,
    );
    this.name = 'DuplicateDateError';
    this.businessDate = businessDate;
  }
}

/** PostgreSQL error codes the workflow translates rather than surfaces raw. */
const UNIQUE_VIOLATION = '23505';

/**
 * Raised by `enforce_closed_period`, and by nothing else in this schema.
 *
 * This used to read `23001` — `restrict_violation` — which five different
 * guards raise: the closed-period guard, the hard-delete guard, and the three
 * append-only guards over `revenue_audit`, `activity_log` and `auth_events`.
 * Any of them reaching this function was reported to the person as "that date
 * is in a closed accounting period", which was usually false. A
 * deferred-payment refusal did exactly that once, and the cause took a
 * diagnostic query to find because `closed_periods` was empty.
 *
 * There was also a regex over the message text as a fallback, which was the
 * sharper half of the problem: it would match any future message containing
 * that phrase, whatever raised it.
 *
 * Migration 0020 gave the guard a code of its own, so this is now an exact
 * match on something with exactly one owner.
 */
const CLOSED_PERIOD = 'SC001';

interface PgError {
  code?: string;
  constraint?: string;
  message?: string;
}

/**
 * Turns a database refusal into the domain error it represents.
 *
 * The constraints and triggers are the real enforcement, so their failures are
 * expected outcomes of ordinary use, not bugs. Anything unrecognised is
 * rethrown untouched rather than flattened into a misleading message.
 */
export function translateDatabaseError(error: unknown, businessDate: string): never {
  const pg = error as PgError;

  if (pg?.code === UNIQUE_VIOLATION && pg.constraint === 'daily_revenue_shop_date_uq') {
    throw new DuplicateDateError(businessDate);
  }

  if (pg?.code === CLOSED_PERIOD) {
    throw new ClosedPeriodError(businessDate);
  }

  const ledger = pg?.code ? LEDGER_CODES[pg.code] : undefined;
  if (ledger) throw new LedgerRefusalError(ledger);

  // A percent discount is worked out by the database, so a correction that
  // lowers the quantity or price can leave an amount off bigger than the line.
  if (pg?.code === CHECK_VIOLATION && pg.constraint && DISCOUNT_CHECKS.has(pg.constraint)) {
    throw new LedgerRefusalError('discount_too_large');
  }

  // The ceilings and lengths every form already checks (migration 0039), so
  // reaching one means a path that skipped the form's check.
  if (pg?.code === CHECK_VIOLATION && pg.constraint?.endsWith('_money_max')) {
    throw new LedgerRefusalError('amount_too_large');
  }
  if (pg?.code === CHECK_VIOLATION && pg.constraint?.endsWith('_text_len')) {
    throw new LedgerRefusalError('text_too_long');
  }

  if (pg?.code === FOREIGN_KEY_VIOLATION && pg.constraint && VARIANT_FKS.has(pg.constraint)) {
    throw new LedgerRefusalError('variant_not_of_product');
  }

  // Everything else is rethrown untouched, including the other guards that
  // raise restrict_violation. A refusal explained by the wrong cause is worse
  // than one explained by none: the first sends someone looking in the wrong
  // place, and this function has done that before.
  throw error;
}

/**
 * A correction or void by someone not allowed to make one, or without a
 * reason.
 *
 * The actions ask first and refuse with their own wording, so this is the
 * second line: a caller that forgets to ask still cannot rewrite an entry.
 */
/** Said wherever someone other than the owner reaches a salary expense. */
export const PAY_IS_THE_OWNERS = 'Only the owner can correct or void a salary expense.';

export class CorrectionRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CorrectionRefusedError';
  }
}

/**
 * What a save says when the books refuse it, for every refusal a save of any
 * entry can meet; `what` names the thing in an edit conflict ("bill", "loan").
 * Null for anything else, which the caller handles or rethrows.
 *
 * Each actions file used to keep its own list of these, and the lists drifted:
 * a double submit whose first entry could not be found was explained on bills
 * and stock but reached an error page from a day's entries, credit, loans and
 * pay. A refusal added here is explained everywhere at once.
 */
export function refusalText(error: unknown, what: string): string | null {
  if (error instanceof ConcurrentEditError) return editConflict(what);
  if (error instanceof ClosedPeriodError) return `${error.message} ${REOPEN_FIRST}`;
  if (
    error instanceof EntryInAnotherShopError ||
    error instanceof LedgerRefusalError ||
    error instanceof CorrectionRefusedError ||
    error instanceof EntryNotFoundAfterRetryError ||
    error instanceof DuplicateDateError
  ) {
    return error.message;
  }
  return null;
}
