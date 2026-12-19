/**
 * What the /welcome page sends, read and checked.
 *
 * Pure, so every rule is tested without a database or a browser. The
 * database checks the same things again where it can (names, currency,
 * timezone, the owner-only rules); this is where each refusal gets a sentence
 * and the step of the page it belongs to.
 *
 * Nothing is guessed. A line typed twice, a shop named like another, or a
 * category that already exists is refused with a reason, never quietly
 * merged.
 */
import { z } from 'zod';
import { validatePasswordStrength } from '@/lib/auth/password';
import { normalizeKey } from '@/lib/normalize';
import {
  FEATURES,
  featuresProblem,
  isCurrency,
  NAME_MAX,
  type CurrencyCode,
  type Features,
} from '@/lib/settings/options';
import { LINE_NAME_MAX, SHOP_NAME_MAX } from '@/lib/shops/limits';
import { normalizeSetupCode } from './setup-code';
import {
  CATEGORY_NAME_MAX,
  OWNER_NAME_MAX,
  WELCOME_MAX_CATEGORIES,
  WELCOME_MAX_LINES,
  WELCOME_MAX_SHOPS,
  WELCOME_STEPS,
  type WelcomeStep,
} from './welcome-limits';

export interface WelcomeShop {
  readonly name: string;
  readonly lines: readonly string[];
}

export interface WelcomeInput {
  readonly code: string;
  readonly business: {
    readonly name: string;
    readonly currency: CurrencyCode;
    readonly timezone: string;
  };
  readonly owner: { readonly name: string; readonly email: string; readonly password: string };
  readonly shops: readonly WelcomeShop[];
  /** The parts of the app the business uses. */
  readonly features: Features;
  readonly categories: readonly string[];
  /**
   * The category staff pay is filed under, one of `categories`, or null when
   * the business pays nobody. An expense in it names the person paid.
   */
  readonly payCategory: string | null;
  /**
   * The categories stock bought is filed under, each one of `categories` and
   * none the pay category: profit and loss counts their expenses in the cost
   * of goods sold (migration 0031) rather than as running costs.
   */
  readonly stockCategories: readonly string[];
}

export type WelcomeParse =
  | { readonly ok: true; readonly input: WelcomeInput }
  | {
      readonly ok: false;
      readonly step: WelcomeStep;
      readonly fieldErrors: Record<string, string>;
    };

/** The step a field is on, by its name. */
export function stepOfField(field: string): WelcomeStep {
  if (field === 'code') return 'code';
  if (field.startsWith('business')) return 'business';
  if (field.startsWith('owner')) return 'owner';
  if (field.startsWith('shop')) return 'shops';
  if (field.startsWith('feature')) return 'features';
  return 'categories';
}

/** Spaces tidied the way every name in the app is. */
function tidy(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** One entry per row of a text box, blank rows skipped. */
export function rowsOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(tidy)
    .filter((row) => row !== '');
}

/** The first name in the list that another one repeats, ignoring case. */
function firstRepeat(names: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const key = normalizeKey(name);
    if (seen.has(key)) return name;
    seen.add(key);
  }
  return null;
}

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const email = z
  .string({ error: 'Enter an email address.' })
  .trim()
  .min(3, 'Enter a valid email address.')
  .max(320, 'Email addresses must be 320 characters or fewer.')
  .email('Enter a valid email address.');

/**
 * Reads the form. Shops arrive as `shop-<n>-name` and `shop-<n>-lines`, for n
 * from 0, so the page can add and remove them; categories as one text box,
 * one per row. `reserved` are category names the install already has (the
 * system "Bad debt" one), which a new category may not take.
 */
export function parseWelcome(form: FormData, reserved: readonly string[] = []): WelcomeParse {
  const errors: Record<string, string> = {};
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };

  const code = normalizeSetupCode(text('code'));
  if (!code) errors.code = 'Type the 12-character code shown when the install finished.';

  const businessName = tidy(text('businessName'));
  if (businessName === '') errors.businessName = 'Enter the business’s name.';
  else if (businessName.length > NAME_MAX) {
    errors.businessName = `Keep the name to ${NAME_MAX} characters.`;
  }
  const currency = text('businessCurrency');
  if (!isCurrency(currency)) errors.businessCurrency = 'Choose a currency from the list.';
  const timezone = text('businessTimezone').trim();
  if (timezone === '' || !isTimezone(timezone)) {
    errors.businessTimezone = 'Choose a timezone from the list.';
  }

  const ownerName = tidy(text('ownerName'));
  if (ownerName === '') errors.ownerName = 'Enter your name, as the others will see it.';
  else if (ownerName.length > OWNER_NAME_MAX) {
    errors.ownerName = `Keep your name to ${OWNER_NAME_MAX} characters.`;
  }
  const ownerEmail = email.safeParse(text('ownerEmail'));
  if (!ownerEmail.success) errors.ownerEmail = 'Enter a valid email address.';

  // Shops, in the order the page numbered them, stopping at the first gap.
  const shops: WelcomeShop[] = [];
  for (let n = 0; form.has(`shop-${n}-name`); n += 1) {
    const name = tidy(text(`shop-${n}-name`));
    const lines = rowsOf(text(`shop-${n}-lines`));
    if (name === '' && lines.length === 0) continue;
    const field = `shop-${n}-name`;
    if (name === '') errors[field] = 'Give this shop a name, or remove it.';
    else if (name.length > SHOP_NAME_MAX) {
      errors[field] = `A shop’s name can be at most ${SHOP_NAME_MAX} characters.`;
    }
    const linesField = `shop-${n}-lines`;
    const longLine = lines.find((line) => line.length > LINE_NAME_MAX);
    const repeatLine = firstRepeat(lines);
    if (lines.length > WELCOME_MAX_LINES) {
      errors[linesField] = `At most ${WELCOME_MAX_LINES} lines here; add more on the Shops page.`;
    } else if (longLine) {
      errors[linesField] = `“${longLine}” is longer than ${LINE_NAME_MAX} characters.`;
    } else if (repeatLine) {
      errors[linesField] = `“${repeatLine}” is listed twice.`;
    }
    shops.push({ name, lines });
  }
  if (shops.length === 0) errors['shop-0-name'] = 'Add the shop the business trades from.';
  else if (shops.length > WELCOME_MAX_SHOPS) {
    errors['shop-0-name'] =
      `Add at most ${WELCOME_MAX_SHOPS} here; more can follow on the Shops page.`;
  } else {
    // The later of the two shops that share a name is the one flagged.
    const keys = shops.map((shop) => normalizeKey(shop.name));
    const index = keys.findIndex((key, at) => key !== '' && keys.indexOf(key) !== at);
    if (index >= 0) {
      errors[`shop-${index}-name`] =
        `There is already a shop called ${shops[keys.indexOf(keys[index]!)]!.name}.`;
    }
  }

  // A ticked box sends "on"; an unticked one sends nothing.
  const features = Object.fromEntries(
    FEATURES.map(({ key }) => [key, text(`feature-${key}`) === 'on']),
  ) as Record<keyof Features, boolean>;
  const featureProblem = featuresProblem(features);
  if (featureProblem) errors[`feature-${featureProblem.key}`] = featureProblem.message;

  const categories = rowsOf(text('categories'));
  // Staff pay is filed under a category of its own. Naming one that is not in
  // the box above adds it, so the two fields cannot disagree.
  const payCategory = tidy(text('payCategory')) || null;
  if (
    payCategory !== null &&
    !categories.some((name) => normalizeKey(name) === normalizeKey(payCategory))
  ) {
    categories.push(payCategory);
  }
  const payTaken =
    payCategory !== null &&
    reserved.some((other) => normalizeKey(other) === normalizeKey(payCategory));
  if (payCategory !== null && payCategory.length > CATEGORY_NAME_MAX) {
    errors.payCategory = `Keep the name to ${CATEGORY_NAME_MAX} characters.`;
  } else if (payTaken) {
    errors.payCategory = `“${payCategory}” is a category the install already keeps for itself. Choose another name.`;
  }
  // Stock bought is filed under categories of its own, one per row. Naming one
  // not in the box above adds it, as the pay category does.
  const stockCategories = rowsOf(text('stockCategories'));
  for (const name of stockCategories) {
    if (!categories.some((each) => normalizeKey(each) === normalizeKey(name))) {
      categories.push(name);
    }
  }
  const stockIsPay =
    payCategory !== null &&
    stockCategories.find((name) => normalizeKey(name) === normalizeKey(payCategory));
  const stockTaken = stockCategories.find((name) =>
    reserved.some((other) => normalizeKey(other) === normalizeKey(name)),
  );
  const stockRepeat = firstRepeat(stockCategories);
  if (stockIsPay) {
    errors.stockCategories = `“${stockIsPay}” is where staff pay goes, so it cannot also be stock bought.`;
  } else if (stockTaken) {
    errors.stockCategories = `“${stockTaken}” is a category the install already keeps for itself. Choose another name.`;
  } else if (stockRepeat) {
    errors.stockCategories = `“${stockRepeat}” is listed twice.`;
  }
  const longCategory = categories.find((name) => name.length > CATEGORY_NAME_MAX);
  const repeatCategory = firstRepeat(categories);
  const taken = categories.find((name) =>
    reserved.some((other) => normalizeKey(other) === normalizeKey(name)),
  );
  if (categories.length > WELCOME_MAX_CATEGORIES) {
    errors.categories = `At most ${WELCOME_MAX_CATEGORIES} here; add more later on the Lists page.`;
  } else if (longCategory) {
    errors.categories = `“${longCategory}” is longer than ${CATEGORY_NAME_MAX} characters.`;
  } else if (repeatCategory) {
    errors.categories = `“${repeatCategory}” is listed twice.`;
  } else if (taken) {
    errors.categories = `“${taken}” is a category the install already keeps for itself. Choose another name.`;
  }

  // Last, once the names it must not be are known.
  const password = text('ownerPassword');
  if (password === '') errors.ownerPassword = 'Choose a password.';
  else if (password !== text('ownerPasswordConfirm')) {
    errors.ownerPasswordConfirm = 'The passwords do not match.';
  } else {
    const problem = validatePasswordStrength(password, [
      businessName,
      ...shops.map((shop) => shop.name),
    ]);
    if (problem) errors.ownerPassword = problem;
  }

  const fields = Object.keys(errors);
  if (fields.length > 0) {
    const steps = fields.map(stepOfField);
    const step = WELCOME_STEPS.find((candidate) => steps.includes(candidate))!;
    return { ok: false, step, fieldErrors: errors };
  }

  return {
    ok: true,
    input: {
      code: code!,
      business: { name: businessName, currency: currency as CurrencyCode, timezone },
      owner: { name: ownerName, email: ownerEmail.data!, password },
      shops,
      features,
      categories,
      payCategory,
      stockCategories,
    },
  };
}
