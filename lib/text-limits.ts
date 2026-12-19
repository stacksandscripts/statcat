/**
 * How long typed text may be, one limit per kind of field, for the browser's
 * hints, the zod schemas and the database checks (migration 0039) alike. Free
 * of server code, so a form's client component can use them.
 */

/** Notes on any entry. */
export const NOTES_MAX = 2000;
/** A reason for a void, a write-off or a correction. */
export const REASON_MAX = 500;
/** The shortest reason that explains itself. */
export const REASON_MIN = 3;
/** A name on a list: a buyer, payee, staff member, brand, product, category or product type. */
export const LIST_NAME_MAX = 200;
/** A person's display name on their account. */
export const DISPLAY_NAME_MAX = 120;
/** An email address. */
export const EMAIL_MAX = 320;
