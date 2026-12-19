import { describe, expect, it } from 'vitest';
import {
  ClosedPeriodError,
  DuplicateDateError,
  EntryNotFoundAfterRetryError,
  LedgerRefusalError,
  translateDatabaseError,
} from '@/lib/revenue/errors';

/**
 * Turning a database refusal into the reason a person can act on.
 *
 * Finding 3. This function used to treat SQLSTATE 23001 — `restrict_violation`
 * — as meaning "closed accounting period", with a regex over the message text
 * as a fallback. Five separate guards raise 23001 in this schema, so a refusal
 * from any of them was reported as a closed period, which was usually false.
 * It happened for real once: a deferred-payment refusal sent someone looking
 * at `closed_periods`, which was empty.
 *
 * Migration 0020 gave the closed-period guard a code of its own, so the tests
 * that matter here are the negative ones — the refusals this must **not**
 * claim.
 */

/** A database refusal, shaped the way node-postgres delivers one. */
function pgError(
  code: string,
  message?: string,
  constraint?: string,
): Error & { code: string; constraint?: string | undefined } {
  return Object.assign(new Error(message ?? 'database said no'), { code, constraint });
}

const DATE = '2026-03-01';

describe('translateDatabaseError', () => {
  it('turns the closed-period guard into a ClosedPeriodError', () => {
    const error = pgError(
      'SC001',
      'Business date 2026-03-01 is in a closed accounting period (id 4). An administrator must reopen it first.',
    );
    expect(() => translateDatabaseError(error, DATE)).toThrow(ClosedPeriodError);
    // The date in words, as every page shows it, never the ISO form.
    expect(() => translateDatabaseError(error, DATE)).toThrow(
      /^Sun 1 Mar 2026 is in a closed period, so nothing was saved\.$/,
    );
  });

  it('turns a duplicate business day into a DuplicateDateError', () => {
    const error = pgError('23505', 'duplicate key', 'daily_revenue_shop_date_uq');
    expect(() => translateDatabaseError(error, DATE)).toThrow(DuplicateDateError);
  });

  it('does not claim every unique violation as a duplicate day', () => {
    // Matched on the constraint, not the code: other unique indexes exist and
    // mean other things.
    const error = pgError('23505', 'duplicate key', 'strains_normalized_key_uq');
    expect(() => translateDatabaseError(error, DATE)).toThrow(error);
  });

  it('does not report a blocked hard delete as a closed period', () => {
    // The defect this closes. block_hard_delete raises 23001, and so did the
    // closed-period guard, so this refusal was explained by the wrong cause.
    const error = pgError(
      '23001',
      'Business rows cannot be deleted. Void the row instead (table: expenses, id: 12).',
    );
    expect(() => translateDatabaseError(error, DATE)).toThrow(error);
    expect(() => translateDatabaseError(error, DATE)).not.toThrow(ClosedPeriodError);
  });

  it.each([
    'revenue_audit is append-only and cannot be modified.',
    'activity_log is append-only and cannot be modified.',
    'auth_events is append-only and cannot be modified.',
  ])('does not report an append-only refusal as a closed period: %s', (message) => {
    const error = pgError('23001', message);
    expect(() => translateDatabaseError(error, DATE)).toThrow(error);
  });

  it('no longer matches on the message text alone', () => {
    // The sharper half of the old bug: a regex over the message would match
    // any future message carrying that phrase, wherever it came from. The
    // phrase here is deliberate — under the old code this was translated.
    const error = pgError('40P01', 'deadlock detected while in a closed accounting period');
    expect(() => translateDatabaseError(error, DATE)).toThrow(error);
    expect(() => translateDatabaseError(error, DATE)).not.toThrow(ClosedPeriodError);
  });

  it('rethrows an unrecognised refusal as the same object, rather than guessing', () => {
    const error = pgError('40001', 'could not serialize access');
    try {
      translateDatabaseError(error, DATE);
      expect.unreachable('should have thrown');
    } catch (thrown) {
      // The same object, not a lookalike. A message invented for an error
      // nobody anticipated would be a guess presented as an explanation.
      expect(thrown).toBe(error);
    }
  });
});

/**
 * Finding 7.
 *
 * The four idempotency re-selects asserted `rows[0]!`. The assertion held —
 * the key is unique and nothing in this schema is hard-deleted — but it turned
 * a surprise into a crash instead of something a person could act on.
 *
 * The branch is unreachable by construction today: the insert is skipped only
 * when a row with that key exists, and if it exists the re-select finds it.
 * `revenue.test.ts` already covers the reachable half, proving a resubmitted
 * form resolves to the original entry rather than writing a second one. So
 * what is worth testing here is the thing that changed: that the failure has a
 * message someone can act on, rather than being an assertion.
 */
describe('EntryNotFoundAfterRetryError', () => {
  it('says what happened and what to do about it', () => {
    const error = new EntryNotFoundAfterRetryError('revenue figure');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('EntryNotFoundAfterRetryError');
    // Names the entry, so the message is about the thing in front of them.
    expect(error.message).toMatch(/revenue figure/);
    // Tells them to look before re-entering: the entry may exist, and a second
    // attempt is how a day ends up with two figures.
    expect(error.message).toMatch(/check what was recorded/i);
  });

  it('names each kind of entry it guards', () => {
    for (const what of ['revenue figure', 'expense', 'product sale', 'delivery check']) {
      expect(new EntryNotFoundAfterRetryError(what).message).toContain(what);
    }
  });
});

/**
 * Second review, M7. The credit ledger's refusals shared check_violation and
 * were told apart by phrases in the message; repricing below what had been paid
 * matched none and reached people as an error page. Migration 0023 gave each
 * refusal its own code, and these pin the translation.
 */
describe('the credit ledger refusals', () => {
  it.each([
    ['SC002', 'overpayment', /more than is still owed/],
    ['SC003', 'voided_sale', /has been voided/],
    ['SC004', 'sale_has_payments', /payments against it/],
    ['SC005', 'shop_mismatch', /different shop/],
    ['SC006', 'below_paid', /below what has already been paid/],
    // Cash loans (migration 0031).
    ['SC008', 'loan_overpayment', /more than is still owed on this loan/],
    ['SC009', 'loan_closed', /voided or written off/],
    ['SC010', 'loan_has_repayments', /repayments against it/],
    ['SC011', 'loan_shop_mismatch', /different shop/],
    ['SC012', 'loan_below_repaid', /smaller than what has already been repaid/],
    ['SC013', 'bad_debt_fixed', /bad debt of a written-off loan/],
    ['SC014', 'staff_required', /Choose who was paid/],
    ['SC015', 'staff_not_pay', /Only a salary expense names a person/],
    // Payees (migration 0033).
    ['SC016', 'payee_required', /Choose who was paid.*Lists → Payees/],
    ['SC017', 'payee_not_for_category', /not paid under this category/],
    ['SC018', 'payee_not_salary', /Salary is paid to staff, not a payee/],
    // What an entry belongs to, and write-offs (migration 0002).
    ['SC036', 'entry_link_fixed', /stays in its shop/],
    ['SC037', 'written_off', /has been written off/],
    ['SC039', 'write_off_admin', /Only an administrator or the owner/],
    ['SC040', 'date_too_far', /further ahead than entries can be dated/],
    // Sold by weight (migration 0006).
    ['SC041', 'not_by_weight', /sold by count, so it cannot be sold by weight/],
    // Invoices (migration 0008).
    ['SC042', 'invoice_mismatch', /Every line on an invoice must have the same shop and date/],
    // Variants (migration 0009).
    ['SC043', 'variant_choice', /comes in variants, so choose which one/],
    ['SC044', 'variant_rules', /stock that is not counted by variant/],
  ] as const)('translates %s into a refusal someone can act on', (code, reason, text) => {
    try {
      translateDatabaseError(pgError(code, 'any wording at all'), DATE);
      expect.unreachable('should have thrown');
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(LedgerRefusalError);
      expect((thrown as LedgerRefusalError).reason).toBe(reason);
      expect((thrown as Error).message).toMatch(text);
    }
  });

  it("says a variant of another product is not this product's, and leaves other keys alone", () => {
    for (const constraint of [
      'bulk_sales_variant_fk',
      'deferred_sales_variant_fk',
      'stock_movements_variant_fk',
    ]) {
      try {
        translateDatabaseError(pgError('23503', 'fk', constraint), DATE);
        expect.unreachable('should have thrown');
      } catch (thrown) {
        expect((thrown as LedgerRefusalError).reason).toBe('variant_not_of_product');
      }
    }
    const other = pgError('23503', 'fk', 'bulk_sales_product_id_products_id_fk');
    expect(() => translateDatabaseError(other, DATE)).toThrow(other);
  });

  it('no longer depends on the wording of the database message', () => {
    // The old phrase, under a code that is not a ledger refusal, is not one.
    const error = pgError('23514', 'Payment of 2 would exceed the 100 owed on sale 7.');
    expect(() => translateDatabaseError(error, DATE)).toThrow(error);
  });
});
