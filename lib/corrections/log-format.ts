import { formatCents, type MoneyFormat } from '@/lib/money';
import type { Change } from './fields';

/**
 * What a correction or void changed, read from an audit row's before and
 * after. Pure, so the wording is tested without a database.
 */

export type AuditRow = Readonly<Record<string, unknown>>;

/** Names for the ids an entry refers to, so the log shows "Supplies", not 4. */
export interface Names {
  readonly categories: ReadonlyMap<number, string>;
  readonly brands: ReadonlyMap<number, string>;
  readonly varieties: ReadonlyMap<number, string>;
  readonly buyers: ReadonlyMap<number, string>;
  readonly lines: ReadonlyMap<number, string>;
  /**
   * Who salary expenses paid, for the owner only (pay:read). Left out for
   * anyone else, and then a change of person is not shown at all.
   */
  readonly staff?: ReadonlyMap<number, string>;
  /** Who any other expense paid (migration 0033), for anyone. */
  readonly payees?: ReadonlyMap<number, string>;
  /** How the business writes money, for the amounts that changed. */
  readonly money: MoneyFormat;
}

type Show = (value: unknown, names: Names) => string;

const text: Show = (value) =>
  value === null || value === undefined || value === '' ? '—' : String(value);
const money: Show = (value, names) =>
  value === null || value === undefined ? '—' : formatCents(Number(value), names.money);
const named =
  (pick: (names: Names) => ReadonlyMap<number, string>): Show =>
  (value, names) =>
    value === null || value === undefined
      ? '—'
      : (pick(names).get(Number(value)) ?? `#${String(value)}`);

/** The columns worth showing, in the order a person reads an entry. */
const COLUMNS: readonly (readonly [string, string, Show])[] = [
  ['buyer_id', 'Buyer', named((n) => n.buyers)],
  ['category_id', 'Category', named((n) => n.categories)],
  ['staff_id', 'Paid to', named((n) => n.staff ?? new Map())],
  ['payee_id', 'Paid to', named((n) => n.payees ?? new Map())],
  ['brand_id', 'Brand', named((n) => n.brands)],
  ['variety_id', 'Name', named((n) => n.varieties)],
  ['variant_label', 'Variant', text],
  ['size_label', 'Size', text],
  ['weight_label', 'Weight', text],
  // A stock receipt or adjustment, in the product's unit.
  ['amount', 'Stock amount', text],
  ['quantity', 'Quantity', text],
  ['expected_quantity', 'Expected', text],
  ['actual_quantity', 'Received', text],
  ['unit_price_cents', 'Unit price', money],
  ['discount_cents', 'Discount', money],
  ['discount_percent', 'Discount %', text],
  ['amount_cents', 'Amount', money],
  ['principal_cents', 'Amount lent', money],
  ['interest_cents', 'Interest', money],
  ['due_date', 'Payment due', text],
  ['notes', 'Notes', text],
];

export const TABLE_LABEL: Record<string, string> = {
  daily_revenue: 'Counter revenue',
  counter_revenue_lines: 'Counter revenue',
  expenses: 'Expense',
  bulk_sales: 'Product sale',
  deferred_sales: 'Credit sale',
  deferred_payments: 'Credit payment',
  pack_receipts: 'Delivery check',
  cash_loans: 'Cash loan',
  loan_repayments: 'Loan repayment',
  stock_movements: 'Stock entry',
};

export function wasVoided(before: AuditRow | null, after: AuditRow | null): boolean {
  return !before?.voided_at && Boolean(after?.voided_at);
}

/** Each column that changed, before and after, as the log shows them. */
export function auditChanges(
  table: string,
  before: AuditRow | null,
  after: AuditRow | null,
  names: Names,
): Change[] {
  if (!before || !after) return [];
  const changes: Change[] = [];
  for (const [column, label, show] of COLUMNS) {
    if (!(column in after)) continue;
    if (column === 'staff_id' && !names.staff) continue;
    const was = before[column] ?? null;
    const now = after[column] ?? null;
    if (String(was) === String(now)) continue;
    changes.push({
      // A line of a counter day is named for its line: "Window".
      label:
        table === 'counter_revenue_lines' && column === 'amount_cents'
          ? (names.lines.get(Number(after.line_id)) ?? 'Line')
          : table === 'daily_revenue' && column === 'amount_cents'
            ? 'Counter revenue'
            : label,
      before: show(was, names),
      after: show(now, names),
    });
  }
  return changes;
}
