/**
 * The /welcome page's limits and steps. Free of server code, so the page's
 * client component can use them as well as the parser.
 */

/** At most this many shops at setup; more can be added on the Shops page. */
export const WELCOME_MAX_SHOPS = 8;
export const WELCOME_MAX_LINES = 12;
export const WELCOME_MAX_CATEGORIES = 40;
/** The Lists page's limit, so a category named at setup can be renamed there and back. */
export const CATEGORY_NAME_MAX = 200;
export const OWNER_NAME_MAX = 120;

/** The page's steps, in order. Every refusal names the step to go back to. */
export const WELCOME_STEPS = [
  'code',
  'business',
  'owner',
  'shops',
  'features',
  'categories',
] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];
