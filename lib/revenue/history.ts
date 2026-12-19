/**
 * What a row of a day's history says happened, in the shop's words.
 *
 * Never the table's own name: "Recorded deferred_sales" means nothing at the
 * counter. A table not listed here reads as "an entry", which is true but
 * says little, so each table whose rows carry a business date belongs here.
 */
const TABLE_NAMES: Record<string, string> = {
  daily_revenue: 'counter revenue',
  counter_revenue_lines: 'a counter line',
  expenses: 'an expense',
  bulk_sales: 'a product sale',
  pack_receipts: 'a delivery check',
  deferred_sales: 'a credit sale',
  deferred_payments: 'a credit payment',
  cash_loans: 'a cash loan',
  loan_repayments: 'a loan repayment',
  invoices: 'an invoice',
  stock_movements: 'a stock change',
  sale_returns: 'a return',
};

export function describeChange(operation: string, table: string): string {
  const what = TABLE_NAMES[table] ?? 'an entry';
  if (operation === 'INSERT') return `Recorded ${what}`;
  if (operation === 'UPDATE') return `Changed ${what}`;
  return `Removed ${what}`;
}

/** The parts of a history row that say what money moved. */
export interface ChangedRow {
  tableName: string;
  rowBefore: Record<string, unknown> | null;
  rowAfter: Record<string, unknown> | null;
  invoiceTotalCents?: number | null;
}

/**
 * The figure a history row ends with: the money that changed, which is the
 * part anyone actually checks. An invoice holds no money of its own, so its
 * row shows what its lines come to. Empty when there is nothing to show.
 */
export function describeAmount(entry: ChangedRow, money: (cents: number) => string): string {
  const { rowBefore: before, rowAfter: after } = entry;
  const field = (row: Record<string, unknown> | null) =>
    row
      ? (row.amount_cents ?? row.line_total_cents ?? row.refund_cents ?? row.unit_price_cents)
      : undefined;

  const from = field(before);
  const to = field(after);

  if (before && after && from !== to && typeof from === 'number' && typeof to === 'number') {
    return `${money(from)} → ${money(to)}`;
  }
  if (!before && typeof to === 'number') return money(to);
  if (after?.voided_at && !before?.voided_at) return 'voided';
  if (entry.tableName === 'invoices' && !before && typeof entry.invoiceTotalCents === 'number') {
    return money(entry.invoiceTotalCents);
  }
  return '';
}
