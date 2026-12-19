/**
 * Refusals the administration screen has to explain.
 *
 * Deliberately separate from lib/revenue/errors.ts. That one translates in
 * terms of a business date — closed periods, duplicate days — and account
 * administration has no business date and none of those meanings. Threading a
 * made-up date through it to borrow the plumbing is how a refusal ends up
 * reporting an unrelated cause, which is exactly what happened when a
 * deferred-payment guard raised 23001 and the caller reported a closed
 * accounting period.
 *
 * Each code below is raised by something specific in migrations 0015 and 0016,
 * so these are expected outcomes of ordinary use rather than faults. Anything
 * unrecognised is rethrown untouched: a message invented for an error nobody
 * anticipated would be a guess presented as an explanation.
 */

export class NotPermittedError extends Error {
  constructor(
    message = 'Your role cannot do this, so nothing was saved. Ask an administrator or the owner.',
  ) {
    super(message);
    this.name = 'NotPermittedError';
  }
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('An account with that email address already exists.');
    this.name = 'DuplicateEmailError';
  }
}

export class LastOwnerError extends Error {
  constructor() {
    super('This is the only active owner. Promote another account before changing this one.');
    this.name = 'LastOwnerError';
  }
}

export class AccountNotFoundError extends Error {
  constructor() {
    super('That account no longer exists.');
    this.name = 'AccountNotFoundError';
  }
}

/**
 * A change to someone's shops that cannot be made (migration 0018): the owner
 * always works in every shop, and only shops that exist can be given.
 */
export class ShopAccessRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShopAccessRefusedError';
  }
}

/** Raised by the SECURITY DEFINER functions when the acting role is wrong. */
const INSUFFICIENT_PRIVILEGE = '42501';
const UNIQUE_VIOLATION = '23505';
/** enforce_last_owner. Not 23001, which the revenue translator already claims. */
const CHECK_VIOLATION = '23514';
const NO_DATA_FOUND = 'P0002';
const SHOP_ACCESS_REFUSED = 'SC052';

interface PgError {
  code?: string;
  message?: string;
}

export function translateAccountError(error: unknown): never {
  const pg = error as PgError;

  switch (pg?.code) {
    case INSUFFICIENT_PRIVILEGE:
      // The database refused, not the application. Carrying its message through
      // matters: "an administrator may not suspend an owner" and "only the
      // owner may create an account" are different refusals, and the person
      // reading them can act on the difference.
      throw new NotPermittedError(pg.message?.trim() || undefined);
    case UNIQUE_VIOLATION:
      throw new DuplicateEmailError();
    case CHECK_VIOLATION:
      throw new LastOwnerError();
    case NO_DATA_FOUND:
      throw new AccountNotFoundError();
    case SHOP_ACCESS_REFUSED:
      throw new ShopAccessRefusedError(pg.message?.trim() || 'Those shops cannot be given.');
    default:
      throw error;
  }
}
