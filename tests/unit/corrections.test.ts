import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeChanges, sumMoney, type FieldSpec } from '@/lib/corrections/fields';
import { correctionPath, entryHome, isEntryKind } from '@/lib/corrections/kinds';
import { auditChanges, wasVoided, type Names } from '@/lib/corrections/log-format';

/**
 * The review a correction shows before it is saved, the log it leaves, and
 * the rule that corrections happen only on an entry's own page.
 */

const FIELDS: FieldSpec[] = [
  { name: 'amount', label: 'Amount', type: 'money', value: '12.00' },
  {
    name: 'categoryId',
    label: 'Category',
    type: 'select',
    value: '1',
    options: [
      { value: '1', label: 'Supplies' },
      { value: '2', label: 'Premises' },
    ],
  },
  { name: 'quantity', label: 'Quantity', type: 'integer', value: '3' },
  { name: 'notes', label: 'Notes', type: 'text', value: '' },
];

const USD = { currency: 'USD', locale: 'en-US' };

const reading =
  (values: Record<string, string>) =>
  (name: string): string =>
    values[name] ?? FIELDS.find((field) => field.name === name)!.value;

describe('describeChanges', () => {
  it('lists each changed field, before and after, as a person reads them', () => {
    expect(
      describeChanges(FIELDS, reading({ amount: '21', categoryId: '2', notes: 'Recount' }), USD),
    ).toEqual([
      { label: 'Amount', before: '$12.00', after: '$21.00' },
      { label: 'Category', before: 'Supplies', after: 'Premises' },
      { label: 'Notes', before: '—', after: 'Recount' },
    ]);
  });

  it('finds nothing changed when a figure is only written differently', () => {
    expect(
      describeChanges(FIELDS, reading({ amount: '$12', quantity: '03', notes: '  ' }), USD),
    ).toEqual([]);
  });

  it('shows unreadable money as typed rather than guessing', () => {
    expect(describeChanges(FIELDS, reading({ amount: '12.345' }), USD)).toEqual([
      { label: 'Amount', before: '$12.00', after: '12.345' },
    ]);
  });
});

describe('sumMoney', () => {
  const lines: FieldSpec[] = [
    { name: 'line-1', label: 'Window', type: 'money', value: '' },
    { name: 'line-2', label: 'Floor', type: 'money', value: '' },
  ];

  it('adds the lines, as the day is their sum', () => {
    expect(
      sumMoney(lines, (name) => ({ 'line-1': '1,200.50', 'line-2': '99.50' })[name] ?? ''),
    ).toBe(130_000);
  });

  it('gives no total when a line cannot be read', () => {
    expect(sumMoney(lines, (name) => (name === 'line-1' ? 'abc' : '1'))).toBeNull();
  });
});

describe('entry kinds', () => {
  it('know their page and where to go back to', () => {
    expect(correctionPath('expense', 7)).toBe('/corrections/expense/7');
    expect(entryHome('expense', '2026-11-03')).toBe('/days/2026-11-03');
    expect(entryHome('credit-sale', '2026-11-03')).toBe('/deferred');
    expect(entryHome('pack', '2026-11-03')).toBe('/deliveries');
    expect(entryHome('cash-loan', '2026-11-03')).toBe('/loans');
    expect(entryHome('loan-repayment', '2026-11-03')).toBe('/loans');
    expect(isEntryKind('cash-loan')).toBe(true);
    expect(isEntryKind('loan-repayment')).toBe(true);
  });

  it('go back to the entry’s day when its own page is switched off', () => {
    const off = { packs: false, stock: false, credit: false, loans: false };
    expect(entryHome('credit-sale', '2026-11-03', off)).toBe('/days/2026-11-03');
    expect(entryHome('pack', '2026-11-03', off)).toBe('/days/2026-11-03');
    expect(entryHome('stock', '2026-11-03', off)).toBe('/days/2026-11-03');
    expect(entryHome('cash-loan', '2026-11-03', off)).toBe('/days/2026-11-03');
    expect(entryHome('loan-repayment', '2026-11-03', off)).toBe('/days/2026-11-03');
  });

  it('refuse anything else', () => {
    expect(isEntryKind('counter')).toBe(true);
    for (const value of ['daily_revenue', '', null, 'Counter']) {
      expect(isEntryKind(value)).toBe(false);
    }
  });
});

const NAMES: Names = {
  money: USD,
  categories: new Map([
    [1, 'Supplies'],
    [2, 'Premises'],
  ]),
  brands: new Map(),
  varieties: new Map(),
  buyers: new Map(),
  lines: new Map([[5, 'Window']]),
};

describe('the corrections log', () => {
  it('names what an audit row changed', () => {
    expect(
      auditChanges(
        'expenses',
        { amount_cents: 4200, category_id: 1, notes: null, version: 1, updated_at: 'a' },
        { amount_cents: 2400, category_id: 2, notes: null, version: 2, updated_at: 'b' },
        NAMES,
      ),
    ).toEqual([
      { label: 'Category', before: 'Supplies', after: 'Premises' },
      { label: 'Amount', before: '$42.00', after: '$24.00' },
    ]);
  });

  it("names a counter line's change for its line, and the day's for the counter", () => {
    expect(
      auditChanges(
        'counter_revenue_lines',
        { amount_cents: 100, line_id: 5 },
        { amount_cents: 150, line_id: 5 },
        NAMES,
      ),
    ).toEqual([{ label: 'Window', before: '$1.00', after: '$1.50' }]);
    expect(
      auditChanges('daily_revenue', { amount_cents: 100 }, { amount_cents: 150 }, NAMES),
    ).toEqual([{ label: 'Counter revenue', before: '$1.00', after: '$1.50' }]);
  });

  it('says who a salary paid to the owner, and nothing of it to anyone else', () => {
    // Migration 0032. The owner's log is given staff names; nobody else's is.
    const before = { amount_cents: 4200, category_id: 2, staff_id: null };
    const after = { amount_cents: 4200, category_id: 2, staff_id: 9 };
    expect(
      auditChanges('expenses', before, after, { ...NAMES, staff: new Map([[9, 'Sam']]) }),
    ).toEqual([{ label: 'Paid to', before: '—', after: 'Sam' }]);
    expect(auditChanges('expenses', before, after, NAMES)).toEqual([]);
  });

  it('says who any other expense paid, to anyone', () => {
    // Migration 0033. A payee is not private, so every log is given them.
    const before = { amount_cents: 4200, category_id: 3, payee_id: null };
    const after = { amount_cents: 4200, category_id: 3, payee_id: 5 };
    expect(
      auditChanges('expenses', before, after, { ...NAMES, payees: new Map([[5, 'Landlord']]) }),
    ).toEqual([{ label: 'Paid to', before: '—', after: 'Landlord' }]);
  });

  it('recognises a void by the entry becoming voided', () => {
    expect(wasVoided({ voided_at: null }, { voided_at: '2026-11-04T00:00:00Z' })).toBe(true);
    expect(wasVoided({ voided_at: null }, { voided_at: null })).toBe(false);
  });
});

/**
 * Corrections happen only on an entry's own page. The pages where entries are
 * recorded may link there, but carry no correction or void form of their own.
 */
describe('the pages where entries are recorded', () => {
  const PAGES = [
    'app/days/[date]/page.tsx',
    'app/days/[date]/day-forms.tsx',
    'app/deferred/page.tsx',
    'app/deferred/deferred-forms.tsx',
    'app/deliveries/page.tsx',
    'app/deliveries/delivery-forms.tsx',
  ];

  it.each(PAGES)('%s has no way to correct or void in place', (file) => {
    const source = readFileSync(file, 'utf8');
    expect(source).not.toMatch(/\bVoid(Deferred|Pack)?Form\b|\bCorrect[A-Za-z]*Form\b/);
    expect(source).not.toMatch(
      /Save correction|voidRow|correct(CounterRevenue|Expense|BulkSale|DeferredSale|DeferredPayment|PackReceipt)\(/,
    );
  });

  it('links a recorded entry to its correction page, for those allowed', () => {
    const day = readFileSync('app/days/[date]/page.tsx', 'utf8');
    expect(day).toMatch(/can\(user, 'revenue:correct'\)/);
    expect(day).toMatch(/correctionPath\(/);
  });
});

describe('the correction actions', () => {
  const source = readFileSync('app/corrections/actions.ts', 'utf8');

  it('ask for their capability, and redirect only after saving', () => {
    expect(source).toMatch(/authorize\('revenue:correct'\)/);
    expect(source).toMatch(/authorize\('revenue:void'\)/);
  });

  it('are the only actions that correct or void', () => {
    for (const file of [
      'app/days/actions.ts',
      'app/deferred/actions.ts',
      'app/deliveries/actions.ts',
    ]) {
      const actions = readFileSync(file, 'utf8');
      expect(actions, file).not.toMatch(
        /voidRow|correct(CounterRevenue|Expense|BulkSale|DeferredSale|DeferredPayment|PackReceipt)\(/,
      );
    }
  });
});

describe('the review step', () => {
  it('hides the edit step, whatever display its class sets', () => {
    // The edit step is a .stack, which sets display: grid; without this rule
    // it stayed on screen beside the review.
    const css = readFileSync('app/globals.css', 'utf8');
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none !important;\s*\}/);
  });
});
