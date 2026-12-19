import { ALL_FEATURES, type Features } from '@/lib/settings/options';
/**
 * The kinds of recorded entry an administrator may correct or void, each with
 * its own page at /corrections/<kind>/<id>.
 */
export const ENTRY_KINDS = [
  'counter',
  'expense',
  'bulk-sale',
  'credit-sale',
  'credit-payment',
  'pack',
  'cash-loan',
  'loan-repayment',
  'stock',
] as const;

export type EntryKind = (typeof ENTRY_KINDS)[number];

export type CorrectableTable =
  | 'daily_revenue'
  | 'expenses'
  | 'bulk_sales'
  | 'deferred_sales'
  | 'deferred_payments'
  | 'pack_receipts'
  | 'cash_loans'
  | 'loan_repayments'
  | 'stock_movements';

export const KIND_TABLE: Record<EntryKind, CorrectableTable> = {
  counter: 'daily_revenue',
  expense: 'expenses',
  'bulk-sale': 'bulk_sales',
  'credit-sale': 'deferred_sales',
  'credit-payment': 'deferred_payments',
  pack: 'pack_receipts',
  'cash-loan': 'cash_loans',
  'loan-repayment': 'loan_repayments',
  stock: 'stock_movements',
};

/** What each kind is called in a sentence: "Correct the counter revenue". */
export const KIND_NAME: Record<EntryKind, string> = {
  counter: 'counter revenue',
  expense: 'expense',
  'bulk-sale': 'product sale',
  'credit-sale': 'credit sale',
  'credit-payment': 'credit payment',
  pack: 'delivery check',
  'cash-loan': 'cash loan',
  'loan-repayment': 'loan repayment',
  stock: 'stock entry',
};

export function isEntryKind(value: unknown): value is EntryKind {
  return typeof value === 'string' && (ENTRY_KINDS as readonly string[]).includes(value);
}

/**
 * The page an entry is recorded on, to go back to. When that page's feature
 * is switched off (it would answer 404), the entry's day instead.
 */
export function entryHome(
  kind: EntryKind,
  businessDate: string,
  features: Features = ALL_FEATURES,
): string {
  if (kind === 'credit-sale' && features.credit) return '/deferred';
  if (kind === 'pack' && features.packs) return '/deliveries';
  if (kind === 'stock' && features.stock) return '/stock';
  if ((kind === 'cash-loan' || kind === 'loan-repayment') && features.loans) return '/loans';
  return `/days/${businessDate}`;
}

export function correctionPath(kind: EntryKind, id: number): string {
  return `/corrections/${kind}/${id}`;
}
