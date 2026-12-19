import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ACCENTS,
  CURRENCIES,
  DAY_END_HOURS,
  dayEndLabel,
  defaultSettings,
  GRAMS_PER_OUNCE_OPTIONS,
  LOCALES,
} from '@/lib/settings/options';
import { businessFileName, businessName, shortNameOf } from '@/lib/branding';

/**
 * What the business settings may hold. The lists the forms
 * offer and the database's checks must agree, or the owner is offered a
 * choice the database refuses, or the database holds one the code cannot
 * read.
 */

/** Every migration in order, so a later one that replaces a check wins. */
const migrations = readdirSync('drizzle')
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(`drizzle/${name}`, 'utf8'))
  .join('\n');

/** The line that holds a CHECK constraint, as the newest migration writes it. */
function constraintLine(constraint: string): string {
  const line = migrations
    .split('\n')
    .reverse()
    .find((each) => each.includes(`CONSTRAINT ${constraint} CHECK`));
  expect(line, constraint).toBeDefined();
  return line!;
}

/** The quoted values a CHECK constraint lists, e.g. ARRAY['USD'::text, 'CAD'::text]. */
function checked(constraint: string): string[] {
  return [...constraintLine(constraint).matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

describe('the settings lists and the database agree', () => {
  it('on currencies', () => {
    expect(checked('business_settings_currency')).toEqual(CURRENCIES.map((each) => each.code));
  });

  it('on accents', () => {
    expect(checked('business_settings_accent')).toEqual(ACCENTS.map((each) => each.value));
  });

  it('on grams per ounce', () => {
    expect(constraintLine('business_settings_grams_per_ounce')).toContain(
      'ARRAY[(28)::numeric, 28.35]',
    );
    expect(GRAMS_PER_OUNCE_OPTIONS.map((each) => each.value)).toEqual([28, 28.35]);
  });

  it('on the hours the day can end (migration 0048)', () => {
    const line = migrations
      .split('\n')
      .find((each) => each.includes('CONSTRAINT "business_settings_day_ends_hour" CHECK'));
    expect(line).toContain('between 0 and 11');
    expect(DAY_END_HOURS).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(dayEndLabel(0)).toBe('Midnight');
    expect(dayEndLabel(6)).toBe('6:00 am');
  });

  it('on what a locale looks like', () => {
    const pattern = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/;
    expect(constraintLine('business_settings_locale')).toContain(`'${pattern.source}'`);
    for (const { code } of LOCALES) expect(code).toMatch(pattern);
  });
});

describe('every currency offered', () => {
  // Amounts are stored as whole hundredths, so a currency with no minor unit
  // (yen) or three (dinar) would read every figure a hundred or ten times out.
  it.each(CURRENCIES.map((each) => each.code))('%s has two decimal places', (code) => {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    expect(format.resolvedOptions().maximumFractionDigits).toBe(2);
    expect(format.resolvedOptions().minimumFractionDigits).toBe(2);
  });
});

describe('every locale offered', () => {
  // Amounts are typed as "12.50" everywhere. A locale that writes "12,50"
  // would show amounts in a form nobody may type them in.
  it.each(LOCALES.map((each) => each.code))(
    '%s writes a decimal point and Latin digits',
    (code) => {
      const parts = new Intl.NumberFormat(code, { minimumFractionDigits: 2 }).formatToParts(1234.5);
      expect(parts.find((part) => part.type === 'decimal')?.value).toBe('.');
      const group = parts.find((part) => part.type === 'group')?.value;
      expect(group === undefined || group === ',').toBe(true);
      expect(
        parts
          .filter((part) => part.type === 'integer')
          .map((part) => part.value)
          .join(''),
      ).toMatch(/^[0-9]+$/);
    },
  );
});

describe('before the owner names the business', () => {
  const defaults = defaultSettings('America/New_York');

  it('is called by the product’s name, in dollars, at the trade’s ounce', () => {
    expect(defaults).toMatchObject({
      name: 'Statcat',
      shortName: null,
      currency: 'USD',
      locale: 'en-US',
      gramsPerOunce: 28,
      timezone: 'America/New_York',
      dayEndsHour: 0,
      version: 0,
    });
    expect(businessName(defaults)).toBe('Statcat');
    expect(businessFileName(defaults)).toBe('statcat');
  });
});

describe('the short name', () => {
  it('is used where there is room for little, and falls back to the full name', () => {
    expect(shortNameOf({ name: 'Invented Goods Company', shortName: 'Invented' })).toBe('Invented');
    expect(shortNameOf({ name: 'Invented Goods Company', shortName: null })).toBe(
      'Invented Goods Company',
    );
  });
});
