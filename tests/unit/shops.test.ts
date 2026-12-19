import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { shopMismatch } from '@/lib/shops/field';
import { savedTo, withShop } from '@/lib/shops/label';
import { choosableShops, pickShop, requestedShop, tradingShops } from '@/lib/shops/shops';
import { SHOP_TONE_NAMES, SHOP_TONES, isShopTone } from '@/lib/shops/tone';

/**
 * Which shop a session works in, and the check that keeps a save in the shop
 * its page was opened for.
 */

const FIRST = { id: 1, name: 'North', tone: 1, retired: false };
const SECOND = { id: 2, name: 'South', tone: 2, retired: false };
const SHOPS = [FIRST, SECOND];
/** A third shop that has stopped trading. */
const CLOSED = { id: 3, name: 'East', tone: 3, retired: true };

describe('pickShop', () => {
  it('uses the shop the session chose', () => {
    expect(pickShop(SHOPS, 2)).toBe(SECOND);
  });

  it('does not guess a shop for a session that has not chosen one', () => {
    // It used to fall back to the first shop, which is how a day at one shop
    // gets recorded at the other.
    expect(pickShop(SHOPS, null)).toBeNull();
  });

  it('does not guess when the chosen shop is gone', () => {
    expect(pickShop(SHOPS, 99)).toBeNull();
  });

  it('uses the only shop when there is one, as there is nothing to choose', () => {
    expect(pickShop([FIRST], null)).toBe(FIRST);
  });

  it('uses the only trading shop when the others are retired', () => {
    expect(pickShop([FIRST, CLOSED], null)).toBe(FIRST);
  });

  it('keeps a retired shop a session chose, to look back over its books', () => {
    expect(pickShop([FIRST, CLOSED], 3)).toBe(CLOSED);
  });

  it('does not guess between two trading shops because a third is retired', () => {
    expect(pickShop([...SHOPS, CLOSED], null)).toBeNull();
  });

  // Phase 3: an install whose accounts were made from the command line has no
  // shop yet. Throwing took every page down; null sends the owner to add one.
  it('answers no shop, rather than failing, when the business has none yet', () => {
    expect(pickShop([], null)).toBeNull();
    expect(pickShop([], 7)).toBeNull();
  });
});

describe('requestedShop', () => {
  it('is the shop a sign-in or change-shop form chose', () => {
    expect(requestedShop(SHOPS, '2')).toBe(SECOND);
  });

  it('is nothing when no shop was chosen, so the form asks again', () => {
    for (const submitted of [null, '', ' ', '0', '-1', '1.5', '2x', '99']) {
      expect(requestedShop(SHOPS, submitted), String(submitted)).toBeNull();
    }
  });

  it('is the only shop when there is one, whatever was sent', () => {
    expect(requestedShop([FIRST], null)).toBe(FIRST);
  });
});

describe('which shops can be chosen', () => {
  it('leaves retired shops out of what everyone is offered', () => {
    expect(tradingShops([...SHOPS, CLOSED])).toEqual(SHOPS);
    expect(choosableShops([...SHOPS, CLOSED], false)).toEqual(SHOPS);
  });

  it('offers retired shops to those who may correct their entries', () => {
    expect(choosableShops([...SHOPS, CLOSED], true)).toEqual([...SHOPS, CLOSED]);
  });
});

describe('labels that say where an entry goes', () => {
  it('name the shop on the button that saves', () => {
    expect(withShop('Record revenue', 'South')).toBe('Record revenue at South');
  });

  it('name the shop in the confirmation', () => {
    expect(savedTo('North')).toBe('Saved to North.');
  });

  it('name what was saved, when the form says', () => {
    expect(savedTo('North', 'Expense of $42.10 (Supplies)')).toBe(
      'Expense of $42.10 (Supplies) saved to North.',
    );
    expect(savedTo(null, 'Expense of $42.10 (Supplies)')).toBe(
      'Expense of $42.10 (Supplies) saved.',
    );
  });

  it('are left as they were with a single shop', () => {
    expect(withShop('Record revenue', null)).toBe('Record revenue');
    expect(savedTo(null)).toBe('Saved.');
  });

  it('offer eight shop colours, each named', () => {
    expect(SHOP_TONES).toBe(8);
    expect(SHOP_TONE_NAMES).toHaveLength(SHOP_TONES);
    expect([0, 1, 8, 9, 1.5, '2'].filter(isShopTone)).toEqual([1, 8]);
  });

  it('have a light and a dark value for every colour', () => {
    const css = readFileSync('app/globals.css', 'utf8');
    for (let tone = 1; tone <= SHOP_TONES; tone += 1) {
      // Defined in the light theme, the dark media query and the forced dark theme.
      expect(css.match(new RegExp(`--shop-${tone}:`, 'g'))?.length ?? 0, `--shop-${tone}`).toBe(3);
      expect(css, `tone ${tone}`).toContain(`[data-tone='${tone}']`);
    }
  });
});

describe('the shell', () => {
  const shell = readFileSync('components/app-shell.tsx', 'utf8');

  it('has no way to change shop in place, only a link to the change-shop page', () => {
    expect(shell).not.toMatch(/ShopSwitcher|switchShopAction|<button[^>]*name="shop"/);
    expect(shell).toMatch(/<Link href="\/shop"/);
  });
});

/**
 * The buttons that add an entry to a shop say which shop. Listed, so a new
 * one is a decision rather than an accident.
 */
const NAMED_BUTTONS: [string, string][] = [
  ['app/days/[date]/day-forms.tsx', "shopLabel('Record revenue')"],
  ['app/days/[date]/day-forms.tsx', "shopLabel('Record expense')"],
  ['app/days/[date]/day-forms.tsx', "shopLabel('Record sale')"],
  ['app/expenses/quick-expense.tsx', "shopLabel('Record expense')"],
  ['app/deferred/deferred-forms.tsx', "shopLabel('Add buyer')"],
  ['app/deferred/deferred-forms.tsx', "shopLabel('Record credit sale')"],
  ['app/deferred/deferred-forms.tsx', "shopLabel('Record payment')"],
  ['app/deliveries/delivery-forms.tsx', "shopLabel('Record delivery check')"],
  ['app/periods/period-forms.tsx', "shopLabel('Close period')"],
];

describe('the buttons that add to a shop', () => {
  it.each(NAMED_BUTTONS)('%s names the shop: %s', (file, label) => {
    expect(readFileSync(file, 'utf8')).toContain(label);
  });
});

describe('shopMismatch', () => {
  it('lets a form save into the shop it was opened for', () => {
    expect(shopMismatch('2', SECOND, SHOPS)).toBeNull();
  });

  it('refuses a form opened for another shop, and says which', () => {
    expect(shopMismatch('1', SECOND, SHOPS)).toBe(
      'This page was opened for North, but you have since changed to South. Nothing was saved. Reload the page to work in South.',
    );
  });

  it('refuses a form that does not say which shop it is for', () => {
    for (const submitted of [null, '']) {
      expect(shopMismatch(submitted, FIRST, SHOPS)).toMatch(/did not say which shop/);
    }
  });

  it('refuses a shop that does not exist', () => {
    expect(shopMismatch('99', FIRST, SHOPS)).toMatch(/no longer exists/);
  });

  // Not "you have since changed": they did not. The owner took the shop away
  // while the form was open, or the form was altered to name it.
  it('refuses a shop the account does not work at, and says so', () => {
    expect(shopMismatch('2', FIRST, SHOPS, [FIRST])).toBe(
      'You are not set up to work at South, so nothing was saved. Reload the page to work in North.',
    );
  });
});

/**
 * Every form that saves shop data says which shop it was opened for, and
 * every action that saves shop data checks it.
 *
 * At run time a form without the field is refused, so a form added later
 * without it would fail rather than write to the wrong shop. These make the
 * omission fail before it ships. A file with forms or actions that do not
 * touch shop data is listed here, so adding one is a decision.
 */
const tracked = (pattern: string) =>
  execFileSync('git', ['ls-files', pattern], { encoding: 'utf8' }).split('\n').filter(Boolean);

const NOT_SHOP_FORMS = [
  'app/account/password/password-form.tsx',
  'app/login/login-form.tsx',
  // Sign-in security belongs to the account, not to a shop.
  'app/account/security/page.tsx',
  'app/account/security/security-forms.tsx',
  'app/login/two-step/two-step-form.tsx',
  // Says which shop a new session is at: the choice itself, not an entry in one.
  'app/login/shop/shop-form.tsx',
  'app/login/forgot/forgot-form.tsx',
  'app/shop/change-shop-form.tsx',
  'app/setup/[token]/setup-form.tsx',
  // The business's settings belong to the whole install, not to a shop.
  'app/settings/settings-forms.tsx',
  // Bank balances are the business's (migration 0035), not one shop's.
  'app/bank/bank-forms.tsx',
  // Claude keys are the business's (migration 0036): a key names its own shops.
  'app/ai/ai-forms.tsx',
  // Managing the shops themselves, not recording into the current one.
  'app/shops/shop-forms.tsx',
  'app/users/user-forms.tsx',
  // First-run setup: no shop exists yet; it creates them.
  'app/welcome/welcome-form.tsx',
];
const NOT_SHOP_ACTIONS = [
  'app/account/password/actions.ts',
  'app/account/security/actions.ts',
  'app/login/actions.ts',
  'app/login/two-step/actions.ts',
  'app/login/shop/actions.ts',
  'app/login/forgot/actions.ts',
  'app/setup/[token]/actions.ts',
  'app/settings/actions.ts',
  'app/bank/actions.ts',
  'app/ai/actions.ts',
  'app/users/actions.ts',
  'app/shop/actions.ts',
  'app/shops/actions.ts',
  'app/welcome/actions.ts',
];

describe('every form that saves shop data', () => {
  const files = [...tracked('app/*.tsx'), ...tracked('components/*.tsx')].filter(
    (file) => !NOT_SHOP_FORMS.includes(file),
  );

  it.each(files)('%s says which shop it was opened for', (file) => {
    const source = readFileSync(file, 'utf8');
    const posting = [...source.matchAll(/<form\b[^>]*>/gs)].filter(
      ([tag]) => !/method="get"/.test(tag) && !/action=\{logoutAction\}/.test(tag),
    );
    expect(source.match(/<ShopField \/>/g)?.length ?? 0).toBe(posting.length);
  });
});

describe('every action that saves shop data', () => {
  const files = tracked('app/*actions.ts').filter((file) => !NOT_SHOP_ACTIONS.includes(file));

  it('includes the three shop action files', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'app/days/actions.ts',
        'app/deferred/actions.ts',
        'app/deliveries/actions.ts',
      ]),
    );
  });

  it.each(files)('%s checks the form against the current shop', (file) => {
    const source = readFileSync(file, 'utf8');
    const actions = source.split(/^export async function /m).slice(1);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      const name = action.slice(0, action.indexOf('('));
      expect(action, name).toMatch(/await shopForForm\(formData\)/);
    }
  });
});
