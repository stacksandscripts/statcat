import { describe, expect, it } from 'vitest';
import { CATEGORY_SETS } from '@/lib/setup/category-sets';
import { parseWelcome } from '@/lib/setup/welcome-input';
import { CATEGORY_NAME_MAX, WELCOME_MAX_CATEGORIES } from '@/lib/setup/welcome-limits';
import { normalizeKey } from '@/lib/normalize';

/**
 * The starter category sets offered at /welcome. Each must pass the page's
 * own rules untouched, so picking one and saving never earns a refusal.
 */

/** Invented values only. */
const PASSWORD = 'invented-correct-horse-42';

function welcomeWith(categories: readonly string[]): FormData {
  const data = new FormData();
  const values: Record<string, string> = {
    code: 'ABCD-EFGH-JK23',
    businessName: 'Hollow Pine Provisions',
    businessCurrency: 'CAD',
    businessTimezone: 'America/Toronto',
    ownerName: 'Ari Example',
    ownerEmail: 'ari@example.test',
    ownerPassword: PASSWORD,
    ownerPasswordConfirm: PASSWORD,
    'shop-0-name': 'Harbour Street',
    'feature-stock': 'on',
    categories: categories.join('\n'),
  };
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe('starter category sets', () => {
  it('offers three named sets, each with its own key', () => {
    expect(CATEGORY_SETS.map((set) => set.label)).toEqual([
      'General retail',
      'Food & drink',
      'Services',
    ]);
    expect(new Set(CATEGORY_SETS.map((set) => set.key)).size).toBe(CATEGORY_SETS.length);
  });

  it.each(CATEGORY_SETS.map((set) => [set.label, set] as const))(
    '%s passes the page’s rules as it stands',
    (_label, set) => {
      expect(set.categories.length).toBeGreaterThan(0);
      expect(set.categories.length).toBeLessThanOrEqual(WELCOME_MAX_CATEGORIES);
      for (const name of set.categories) {
        expect(name.length).toBeLessThanOrEqual(CATEGORY_NAME_MAX);
        expect(name).toBe(name.trim());
      }
      const keys = set.categories.map(normalizeKey);
      expect(new Set(keys).size).toBe(keys.length);
      // The install keeps "Bad debt" for loan write-offs.
      const result = parseWelcome(welcomeWith(set.categories), ['Bad debt']);
      expect(result.ok && result.input.categories).toEqual(set.categories);
      // Staff pay goes under one of the set's own categories.
      expect(set.categories).toContain(set.payCategory);
      // Stock bought goes under the set's own categories, never the pay one.
      for (const name of set.stockCategories) expect(set.categories).toContain(name);
      expect(set.stockCategories).not.toContain(set.payCategory);
    },
  );
});
