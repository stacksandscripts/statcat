/**
 * Starter sets of expense categories, offered at /welcome.
 *
 * Generic on purpose: no trade's or customer's own list. Picking one only
 * fills the page's categories box, which the owner edits before saving;
 * nothing here is ever written to the database by itself, and a fresh
 * migrate still has no categories but the system "Bad debt" one.
 *
 * Free of server code, so the page's client component can use it.
 * tests/unit/category-sets.test.ts holds every set to the page's own rules.
 */
export interface CategorySet {
  readonly key: string;
  readonly label: string;
  readonly categories: readonly string[];
  /** The one of `categories` that staff pay is filed under. */
  readonly payCategory: string;
  /** Those of `categories` that stock bought is filed under: none for a set with no stock. */
  readonly stockCategories: readonly string[];
}

export const CATEGORY_SETS: readonly CategorySet[] = [
  {
    key: 'retail',
    label: 'General retail',
    categories: [
      'Rent',
      'Utilities',
      'Wages',
      'Stock purchases',
      'Supplies',
      'Repairs and maintenance',
      'Insurance',
      'Card and bank fees',
      'Marketing',
      'Transport',
    ],
    payCategory: 'Wages',
    stockCategories: ['Stock purchases'],
  },
  {
    key: 'food',
    label: 'Food & drink',
    categories: [
      'Rent',
      'Utilities',
      'Wages',
      'Ingredients',
      'Drinks',
      'Packaging',
      'Cleaning',
      'Equipment repairs',
      'Licences and permits',
      'Card and bank fees',
    ],
    payCategory: 'Wages',
    stockCategories: ['Ingredients', 'Drinks'],
  },
  {
    key: 'services',
    label: 'Services',
    categories: [
      'Rent',
      'Utilities',
      'Wages',
      'Tools and equipment',
      'Software and subscriptions',
      'Travel',
      'Insurance',
      'Training',
      'Marketing',
      'Card and bank fees',
    ],
    payCategory: 'Wages',
    stockCategories: [],
  },
];
