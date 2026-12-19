/**
 * Authorization policy.
 *
 * Roles are held locally in app_users, so a policy decision is a plain function
 * over a row this machine owns. Deactivating a user takes effect on their next
 * request rather than whenever a token would have expired.
 */

export type Role = 'member' | 'admin' | 'owner';
export type UserStatus = 'active' | 'inactive';

export interface Principal {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: Role;
  readonly status: UserStatus;
  readonly mustChangePassword: boolean;
  /**
   * The account's role must sign in with two steps and it has no authenticator
   * yet (lib/auth/two-step.ts). Like mustChangePassword, nothing else opens
   * until it is set up. Absent means false.
   */
  readonly mustSetUpTwoStep?: boolean;
}

export type Capability =
  | 'revenue:read'
  | 'revenue:write'
  | 'revenue:correct'
  | 'revenue:void'
  | 'credit:write_off'
  | 'loans:manage'
  | 'entries:import'
  | 'books:export'
  | 'pay:read'
  | 'pay:manage'
  | 'cost:read'
  | 'bank:read'
  | 'claude:manage'
  | 'period:close'
  | 'period:reopen'
  | 'reference:edit'
  | 'prices:edit'
  | 'bills:schedule'
  | 'money-in:write'
  | 'reference:merge'
  | 'users:read'
  | 'users:manage'
  | 'users:suspend'
  | 'audit:read'
  | 'backups:read'
  | 'settings:edit'
  | 'shops:manage';

const MEMBER_CAPABILITIES: ReadonlySet<Capability> = new Set([
  'revenue:read',
  'revenue:write',
  // Renaming or retiring a buyer changes the list new entries are chosen from.
  // It does not rewrite history: buyer_source_text and its siblings record what
  // each row was called when it was written.
  'reference:edit',
  'audit:read',
]);

const ADMIN_CAPABILITIES: ReadonlySet<Capability> = new Set([
  ...MEMBER_CAPABILITIES,
  // Changing or voiding something already recorded. Members used to hold
  // both, beside every entry, and an entry was too easily changed or voided by
  // mistake. Now an administrator or the owner does it, on a page of its own
  // with a review step and a required reason (app/corrections). Members
  // record; they do not rewrite.
  'revenue:correct',
  'revenue:void',
  // Writing off a credit sale gives up money the shop is owed. Members once
  // held it; the owner decided it is an administrator's, like writing off a
  // loan, and the database refuses anyone else (SC039).
  'credit:write_off',
  // Lending the shop's cash, taking it back and writing a loan off. The money
  // is not from the till and not from a sale: it is a decision about the
  // business's own funds, which the owner keeps to administrators.
  'loans:manage',
  // Importing a CSV file of daily revenue or expenses (Phase 5): many entries
  // at once, which members record one at a time. Each imported row can be
  // corrected or voided like any other, which is also an administrator's.
  'entries:import',
  // Downloading the books entry by entry, for the accountant (the accounting
  // review, 2026-12-18): every sale, payment, bill, loan and stock entry in
  // a range. A member exports the summaries the Reports page shows; a copy
  // of every entry, buyers' and borrowers' names included, is an
  // administrator's to take. Each download is recorded.
  'books:export',
  // Closing and reopening. Nobody edits a closed period, an administrator
  // and the owner included: it is reopened first, which leaves a record of
  // who did and when (migration 0003).
  'period:close',
  'period:reopen',
  // Merging repoints referencing rows, including ones inside closed periods,
  // which the closed-period guard lets through because no figure changes.
  'reference:merge',
  // Saving the selling prices a sale form starts with (migration 0027). A
  // member still types whatever a sale was for; the list itself is the
  // business's, and the database refuses a member (SC061).
  'prices:edit',
  // Setting up, changing and pausing repeating bills (migration 0033). Each
  // period comes due for anyone who records bills to add; what is owed by
  // default, to whom and how often is the business's, and the database
  // refuses a member (SC072).
  'bills:schedule',
  // Recording money in that is not revenue (migration 0044): what the owner
  // put in, money borrowed, a supplier's refund. It is bookkeeping about the
  // business rather than a day's trade, so it is not a member's.
  'money-in:write',
  // Seeing who has an account, and being able to cut someone off, are an
  // administrator's job. Granting access is not: creation is what hands out
  // everything else, including the ability to hand it out again.
  'users:read',
  'users:suspend',
  // Operational rather than financial: whether the backups are running is an
  // administrator's problem, and the page names the repositories and the
  // machine, which a member has no reason to see.
  'backups:read',
]);

/**
 * The owner is an administrator who may also administer accounts.
 *
 * Adding an account is the one action that grants access to everything else,
 * including the ability to grant it again, so it belongs to one person rather
 * than to a role several people hold. Administrators keep every operational
 * capability they had; only account management moved.
 *
 * This set is the policy, not the enforcement. The database withholds INSERT on
 * app_users and UPDATE on its role and status columns from the runtime role
 * entirely, so a *mistake* here cannot become a new account. It does not stop
 * a compromised runtime role — see lib/auth/administration.ts and
 * ops/SECURITY.md for why, and what that trust boundary actually is.
 */
const OWNER_CAPABILITIES: ReadonlySet<Capability> = new Set([
  ...ADMIN_CAPABILITIES,
  'users:manage',
  // Who was paid what. Anyone may record a salary and choose who it paid, but
  // after that the person on a salary expense, pay added up by person, and
  // correcting or voiding a salary expense are the owner's alone: an
  // administrator correcting one would see whose pay it was.
  'pay:read',
  // Setting what each person is usually paid, on the Pay page (migration
  // 0023). The database refuses anyone else (SC057).
  'pay:manage',
  // What the shop paid for its products, and the profit worked out from it.
  // Its own capability, apart from pay, so that seeing one never has to mean
  // seeing the other. The owner's alone, as it has always been.
  'cost:read',
  // What the business's bank accounts hold, read through SimpleFIN Bridge
  // (migration 0035), and connecting, checking or disconnecting it. The
  // owner's alone, and the database refuses anyone else (SC074).
  'bank:read',
  // Making and revoking the keys Claude reads the books with, over the
  // tailnet (migration 0036). A key reads as the owner who made it, so it is
  // the owner's alone, and the database refuses anyone else (SC076).
  'claude:manage',
  // The business's name, currency, timezone, units and logo. Changing the
  // currency or the ounce relabels the books, so it is the owner's, and the
  // database refuses anyone else (SC023).
  'settings:edit',
  // Adding, renaming, recolouring and retiring shops and their counter lines.
  // Retiring one stops everyone recording there, so it is the owner's, and the
  // database refuses anyone else (SC029).
  'shops:manage',
]);

export function capabilitiesFor(role: Role): ReadonlySet<Capability> {
  switch (role) {
    case 'owner':
      return OWNER_CAPABILITIES;
    case 'admin':
      return ADMIN_CAPABILITIES;
    default:
      return MEMBER_CAPABILITIES;
  }
}

/**
 * The single decision point for authorization.
 *
 * An inactive user is refused everything regardless of role, so deactivation is
 * a complete revocation rather than a demotion.
 */
export function can(principal: Principal | null, capability: Capability): boolean {
  if (!principal) return false;
  if (principal.status !== 'active') return false;
  return capabilitiesFor(principal.role).has(capability);
}

export class AuthorizationError extends Error {
  readonly capability: Capability;

  constructor(capability: Capability) {
    super(`Not authorized: ${capability}`);
    this.name = 'AuthorizationError';
    this.capability = capability;
  }
}

/** Throws unless the principal holds the capability. */
export function require_(principal: Principal | null, capability: Capability): Principal {
  if (!can(principal, capability)) {
    throw new AuthorizationError(capability);
  }
  return principal as Principal;
}
