import { getPool } from '@/lib/db/client';
import type { GramsPerOunce } from '@/lib/settings/options';
import { getFirstRecordedDate } from './queries';
import {
  getProfitAndLoss,
  MONEY_IN_LINE_LABELS,
  type ExpenseLine,
  type MoneyInLine,
  CREDIT_SALES_LABEL,
  type ProfitAndLoss,
  type StockValue,
} from './profit';

/**
 * Profit and loss for the whole business: every shop side by side, and their
 * total (the accounting review, 2026-12-18).
 *
 * A tax return and an owner's view are for the business, not for one shop.
 * Each shop's statement is the one its own page shows; the total is their
 * sum, line by line. Stock moved between shops is one shop's "moved out" and
 * another's "moved in" at the same cost, so in the total the two cancel and
 * a move is neither bought nor sold.
 *
 * The owner's (cost:read), who works in every shop.
 */
export interface ShopProfit {
  readonly shopId: number;
  readonly shopName: string;
  readonly pl: ProfitAndLoss;
}

export interface BusinessProfit {
  readonly shops: readonly ShopProfit[];
  readonly total: ProfitAndLoss;
}

function addStock(a: StockValue, b: StockValue): StockValue {
  return {
    cents: a.cents + b.cents,
    uncosted: a.uncosted + b.uncosted,
    belowZero: a.belowZero + b.belowZero,
  };
}

/** Lines of the same category added together, largest first. */
function mergeLines(all: readonly (readonly ExpenseLine[])[]): ExpenseLine[] {
  const byName = new Map<string, ExpenseLine>();
  for (const lines of all) {
    for (const line of lines) {
      const held = byName.get(line.categoryName);
      const refundCents = (held?.refundCents ?? 0) + (line.refundCents ?? 0);
      const bills = (held?.bills ?? 0) + (line.bills ?? 0);
      byName.set(line.categoryName, {
        categoryName: line.categoryName,
        amountCents: (held?.amountCents ?? 0) + line.amountCents,
        entries: (held?.entries ?? 0) + line.entries,
        ...(refundCents ? { refundCents } : {}),
        ...(bills ? { bills } : {}),
      });
    }
  }
  return [...byName.values()].sort(
    (a, b) => b.amountCents - a.amountCents || a.categoryName.localeCompare(b.categoryName),
  );
}

/** Money in of the same kind added together, in the statement's order. */
function mergePaidIn(all: readonly (readonly MoneyInLine[])[]): MoneyInLine[] {
  const kinds: MoneyInLine['kind'][] = ['capital', 'borrowed', 'other'];
  return kinds.flatMap((kind) => {
    const lines = all.flatMap((list) => list.filter((line) => line.kind === kind));
    return lines.length === 0
      ? []
      : [
          {
            kind,
            amountCents: lines.reduce((total, line) => total + line.amountCents, 0),
            entries: lines.reduce((total, line) => total + line.entries, 0),
          },
        ];
  });
}

/** Several shops' statements for the same range as one. */
export function combineProfit(statements: readonly ProfitAndLoss[]): ProfitAndLoss {
  const first = statements[0];
  if (!first) throw new Error('combineProfit needs at least one statement');
  const sum = (pick: (pl: ProfitAndLoss) => number) =>
    statements.reduce((total, pl) => total + pick(pl), 0);
  const revenueCents = sum((pl) => pl.revenueCents);
  const grossProfitCents = sum((pl) => pl.grossProfitCents);
  return {
    from: first.from,
    to: first.to,
    counterCents: sum((pl) => pl.counterCents),
    productSalesCents: sum((pl) => pl.productSalesCents),
    creditCents: sum((pl) => pl.creditCents),
    otherIncomeCents: sum((pl) => pl.otherIncomeCents),
    revenueCents,
    openingStock: statements.map((pl) => pl.openingStock).reduce(addStock),
    purchases: mergeLines(statements.map((pl) => pl.purchases)),
    purchasesCents: sum((pl) => pl.purchasesCents),
    movedInCents: sum((pl) => pl.movedInCents),
    movedOutCents: sum((pl) => pl.movedOutCents),
    closingStock: statements.map((pl) => pl.closingStock).reduce(addStock),
    costOfGoodsCents: sum((pl) => pl.costOfGoodsCents),
    grossProfitCents,
    grossMargin: revenueCents === 0 ? null : grossProfitCents / revenueCents,
    expenses: mergeLines(statements.map((pl) => pl.expenses)),
    expensesCents: sum((pl) => pl.expensesCents),
    netProfitCents: sum((pl) => pl.netProfitCents),
    notCosts: mergeLines(statements.map((pl) => pl.notCosts)),
    notCostsCents: sum((pl) => pl.notCostsCents),
    paidIn: mergePaidIn(statements.map((pl) => pl.paidIn)),
    paidInCents: sum((pl) => pl.paidInCents),
    hasStockCategory: first.hasStockCategory,
  };
}

/** The section under the result: money that went out but is not a cost. */
export const NOT_COSTS = 'Paid out, not a business cost';

/** The other section under the result: money that came in but is not a sale. */
export const PAID_IN = 'Paid in, not revenue';

export const PAID_IN_NOTE =
  'Paid in, not revenue: money the owner put in, money borrowed and other receipts that are not sales. It is in no figure above it.';

export const REFUND_NOTE =
  'A supplier’s refund is taken off the category it was first spent under.';

/** What that section is, said once under the statement. */
export const NOT_COSTS_NOTE =
  'Paid out, not a business cost: money that went out under a category marked as not a cost, such as what the owner drew or tax paid over. It is in no figure above it.';

/** A subtraction, never a negative zero, which would print as "-0.00". */
const less = (cents: number): number => (cents === 0 ? 0 : -cents);

export type StatementRowKind = 'line' | 'total' | 'result' | 'net';

/** One line of the statement across the shops, with the business's figure. */
export interface StatementRow {
  readonly section: string;
  readonly label: string;
  readonly kind: StatementRowKind;
  /** One figure per shop, in the shops' order. */
  readonly cells: readonly number[];
  readonly total: number;
}

/**
 * The statement as rows, each with a figure per shop and the total. Lines a
 * shop does not have are zero there, so every row has every column and each
 * section's rows add up to its total in every column. Subtractions are
 * negative.
 */
export function businessStatement(business: BusinessProfit): StatementRow[] {
  const { shops, total } = business;
  const row = (
    section: string,
    label: string,
    pick: (pl: ProfitAndLoss) => number,
    kind: StatementRowKind = 'line',
  ): StatementRow => ({
    section,
    label,
    kind,
    cells: shops.map((shop) => pick(shop.pl)),
    total: pick(total),
  });
  const amount = (lines: readonly ExpenseLine[], name: string) =>
    lines.find((line) => line.categoryName === name)?.amountCents ?? 0;
  const COGS = 'Cost of goods sold';
  const moved = total.movedInCents !== 0 || total.movedOutCents !== 0;

  return [
    row('Revenue', 'Counter sales', (pl) => pl.counterCents),
    row('Revenue', 'Product sales', (pl) => pl.productSalesCents),
    row('Revenue', CREDIT_SALES_LABEL, (pl) => pl.creditCents),
    ...(total.otherIncomeCents !== 0
      ? [row('Revenue', 'Other income', (pl) => pl.otherIncomeCents)]
      : []),
    row('Revenue', 'Total revenue', (pl) => pl.revenueCents, 'total'),
    row(COGS, 'Stock at cost at the start', (pl) => pl.openingStock.cents),
    ...total.purchases.map((line) =>
      row(COGS, line.categoryName, (pl) => amount(pl.purchases, line.categoryName)),
    ),
    ...(moved
      ? [
          row(COGS, 'Stock moved in from other shops, at cost', (pl) => pl.movedInCents),
          row(COGS, 'Less stock moved out to other shops, at cost', (pl) => less(pl.movedOutCents)),
        ]
      : []),
    row(COGS, 'Less stock at cost at the end', (pl) => less(pl.closingStock.cents)),
    row(COGS, 'Total cost of goods sold', (pl) => pl.costOfGoodsCents, 'total'),
    row('Gross profit', 'Gross profit', (pl) => pl.grossProfitCents, 'result'),
    ...total.expenses.map((line) =>
      row('Running costs', line.categoryName, (pl) => amount(pl.expenses, line.categoryName)),
    ),
    row('Running costs', 'Total running costs', (pl) => pl.expensesCents, 'total'),
    row('Net profit', 'Net profit', (pl) => pl.netProfitCents, 'net'),
    // Money out that is not a cost: after the result, and in none of it.
    ...(total.notCosts.length > 0
      ? [
          ...total.notCosts.map((line) =>
            row(NOT_COSTS, line.categoryName, (pl) => amount(pl.notCosts, line.categoryName)),
          ),
          row(NOT_COSTS, `Total ${NOT_COSTS.toLowerCase()}`, (pl) => pl.notCostsCents, 'total'),
        ]
      : []),
    // Money in that is not revenue: likewise in no figure above.
    ...(total.paidIn.length > 0
      ? [
          ...total.paidIn.map((line) =>
            row(
              PAID_IN,
              MONEY_IN_LINE_LABELS[line.kind],
              (pl) => pl.paidIn.find((own) => own.kind === line.kind)?.amountCents ?? 0,
            ),
          ),
          row(PAID_IN, `Total ${PAID_IN.toLowerCase()}`, (pl) => pl.paidInCents, 'total'),
        ]
      : []),
  ];
}

/** Whether a shop's statement has any figure in it at all. */
function isEmpty(pl: ProfitAndLoss): boolean {
  return (
    pl.revenueCents === 0 &&
    pl.purchasesCents === 0 &&
    pl.expensesCents === 0 &&
    pl.notCostsCents === 0 &&
    pl.paidInCents === 0 &&
    pl.openingStock.cents === 0 &&
    pl.closingStock.cents === 0 &&
    pl.movedInCents === 0 &&
    pl.movedOutCents === 0
  );
}

/**
 * Every shop's profit and loss over a range, and the business's. Trading
 * shops are always listed; a retired shop is listed while it still has a
 * figure in the range.
 */
export async function getBusinessProfit(
  from: string,
  to: string,
  options: { gramsPerOunce: GramsPerOunce },
): Promise<BusinessProfit> {
  const { rows } = await getPool().query<{ id: number; name: string; retired: boolean }>(
    `SELECT id::int, name, retired_at IS NOT NULL AS retired
       FROM shops ORDER BY retired_at IS NOT NULL, id`,
  );
  const all = await Promise.all(
    rows.map(async (shop) => ({
      shopId: shop.id,
      shopName: shop.name,
      retired: shop.retired,
      pl: await getProfitAndLoss(shop.id, from, to, options),
    })),
  );
  const shops = all
    .filter((shop) => !shop.retired || !isEmpty(shop.pl))
    .map(({ shopId, shopName, pl }) => ({ shopId, shopName, pl }));
  if (shops.length === 0) throw new Error('The business has no shops.');
  return { shops, total: combineProfit(shops.map((shop) => shop.pl)) };
}

/** The first day anything was recorded in any shop, or null with nothing yet. */
export async function getFirstRecordedDateAnyShop(): Promise<string | null> {
  const { rows } = await getPool().query<{ id: number }>('SELECT id::int FROM shops');
  const dates = await Promise.all(rows.map((shop) => getFirstRecordedDate(shop.id)));
  return dates.filter((date): date is string => date !== null).sort()[0] ?? null;
}

/** How many shops the business has, retired ones included. */
export async function countShops(): Promise<number> {
  const { rows } = await getPool().query<{ count: number }>(
    'SELECT count(*)::int AS count FROM shops',
  );
  return rows[0]!.count;
}
