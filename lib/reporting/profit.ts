import { getPool } from '@/lib/db/client';
import { unitCostCents, type UnitKind, type MeasureUnit } from '@/lib/products';
import type { GramsPerOunce } from '@/lib/settings/options';
import { getRangeBreakdown } from './summary';

/**
 * Profit and loss for one shop over a range (migration 0031).
 *
 * Cost of goods sold is worked out from stock, the way a small shop's
 * accountant does it, because counter takings are one amount a day with no
 * items to cost:
 *
 *   stock at the start + stock bought - stock at the end
 *
 * Stock moved in from, or out to, another shop is neither bought nor sold,
 * so it is added or taken off beside what was bought. Stock bought is the expenses filed under a category that buys stock. Stock
 * is valued at each product's cost on the day (migration 0045), so a later
 * change of cost leaves earlier periods as they were; a product with no cost is left out
 * and counted, and stock below zero (sold before it was received) counts as
 * none. An expense under a category that is not a cost of the business
 * (what the owner drew, tax paid over, a loan repaid) is in none of it, and
 * is listed under the result. A supplier's refund (migration 0044) comes off
 * the category it was spent under; other money in that is not a sale (what
 * the owner put in, money borrowed) is in no figure and listed under the
 * result too.
 *
 * Because cost of goods follows stock, not cash, the statement counts what
 * was earned and owed rather than what was paid (the owner's choice,
 * 2026-12-18): a credit sale is revenue on the day it was sold, less what
 * came back, and a supplier's bill is a cost on the day it is dated, so
 * goods and their revenue, and stock and its bill, land in the same period.
 * A payment on a credit sale or a bill is then in no figure. What was still
 * owed on a credit sale when it was written off is a cost on that day.
 * Counter sales, product sales, interest and expenses that are not bill
 * payments count on their own day as before; sales tax is left out. The
 * Reports page is unchanged: money in on the day it came in.
 *
 * The owner's (cost:read), as every figure at cost is.
 */
export interface ExpenseLine {
  readonly categoryName: string;
  /** What was spent, less what suppliers refunded (migration 0044). */
  readonly amountCents: number;
  readonly entries: number;
  /** Supplier refunds already taken off `amountCents`; absent with none. */
  readonly refundCents?: number;
  /** How many of `entries` are bills, counted on their date; absent with none. */
  readonly bills?: number;
}

/** Revenue from credit sales, on the day sold. */
export const CREDIT_SALES_LABEL = 'Credit sales';
/** The cost line for what was still owed on credit sales written off. */
export const WRITTEN_OFF_LABEL = 'Credit sales written off';
/** Said under every copy of the statement. */
export const TIMING_NOTE =
  'A credit sale counts on the day it was sold and a supplier’s bill on the day it is dated, paid or not. Everything else counts on the day the money came in or went out. Sales tax is left out.';

/** "2 expenses", "1 bill", "3 expenses and 1 bill": what a cost line is made of. */
export function entriesLabel(line: ExpenseLine): string {
  const bills = line.bills ?? 0;
  const expenses = line.entries - bills;
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  if (line.categoryName === WRITTEN_OFF_LABEL) return count(line.entries, 'sale');
  if (bills === 0) return count(expenses, 'expense');
  if (expenses === 0) return count(bills, 'bill');
  return `${count(expenses, 'expense')} and ${count(bills, 'bill')}`;
}

/** Money in that is not revenue, by kind (migration 0044). */
export interface MoneyInLine {
  readonly kind: 'capital' | 'borrowed' | 'other';
  readonly amountCents: number;
  readonly entries: number;
}

export const MONEY_IN_LINE_LABELS: Record<MoneyInLine['kind'], string> = {
  capital: 'Put in by the owner',
  borrowed: 'Borrowed',
  other: 'Other money in',
};

export interface StockValue {
  readonly cents: number;
  /** Products and variants held with no cost, so not in the value. */
  readonly uncosted: number;
  /** Products and variants below zero, counted as none. */
  readonly belowZero: number;
}

export interface ProfitAndLoss {
  readonly from: string;
  readonly to: string;
  readonly counterCents: number;
  readonly productSalesCents: number;
  /** Credit sales made in the range before tax, less what was returned. */
  readonly creditCents: number;
  readonly otherIncomeCents: number;
  readonly revenueCents: number;
  /** Stock at cost at the end of the day before `from`. */
  readonly openingStock: StockValue;
  readonly purchases: readonly ExpenseLine[];
  readonly purchasesCents: number;
  /** Stock moved in from the shop's other shops in the range, at cost. */
  readonly movedInCents: number;
  /** Stock moved out to other shops in the range, at cost. */
  readonly movedOutCents: number;
  /** Stock at cost at the end of `to`. */
  readonly closingStock: StockValue;
  readonly costOfGoodsCents: number;
  readonly grossProfitCents: number;
  /** Gross profit as a share of revenue, 0 to 1; null with no revenue. */
  readonly grossMargin: number | null;
  readonly expenses: readonly ExpenseLine[];
  readonly expensesCents: number;
  readonly netProfitCents: number;
  /**
   * Money out that is not a cost of the business, such as what the owner
   * drew or tax paid over (migration 0042): in no figure above, and listed
   * under the result so the money that went out is still accounted for.
   */
  readonly notCosts: readonly ExpenseLine[];
  readonly notCostsCents: number;
  /**
   * Money in that is not revenue: what the owner put in, money borrowed and
   * other receipts (migration 0044). In no figure above, and listed under the
   * result. A supplier's refund is not here: it is taken off its category.
   */
  readonly paidIn: readonly MoneyInLine[];
  readonly paidInCents: number;
  /** Whether any category is marked as buying stock. */
  readonly hasStockCategory: boolean;
}

type SpentRow = ExpenseLine & { buysStock: boolean; outsideProfit: boolean };
/** A category's expenses: all of them, and those that are not bill payments. */
type PaidRow = SpentRow & { directCents: number; directEntries: number };

interface StockRow {
  opening: string;
  closing: string;
  /** The cost in force at the end of the day before the range (migration 0045). */
  openingCost: number | null;
  /** The cost in force at the end of the range. */
  closingCost: number | null;
  unitKind: UnitKind;
  measureUnit: MeasureUnit | null;
  costUnit: MeasureUnit | null;
}

/** Each product's and variant's stock in a shop before `from` and at the end of `to`. */
async function stockAt(
  shopId: number,
  from: string,
  to: string,
  gramsPerOunce: GramsPerOunce,
): Promise<{ opening: StockValue; closing: StockValue }> {
  const { rows } = await getPool().query<StockRow>(
    `SELECT coalesce(sum(s.amount) FILTER (WHERE s.business_date < $2), 0)::text AS opening,
            sum(s.amount)::text AS closing,
            product_cost_on(p.id, $2::date - 1)::float8 AS "openingCost",
            product_cost_on(p.id, $3::date)::float8 AS "closingCost", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit"
       FROM dated_stock_effects s
       JOIN products p ON p.id = s.product_id
       JOIN product_types t ON t.id = p.product_type_id
      WHERE s.shop_id = $1 AND s.business_date <= $3
      GROUP BY s.product_id, s.variant_id, p.id, t.id`,
    [shopId, from, to],
  );
  const value = (pick: 'opening' | 'closing'): StockValue => {
    let cents = 0;
    let uncosted = 0;
    let belowZero = 0;
    for (const row of rows) {
      const amount = Number(row[pick]);
      if (amount === 0) continue;
      if (amount < 0) {
        belowZero += 1;
        continue;
      }
      const cost = row[`${pick}Cost`];
      if (cost === null) {
        uncosted += 1;
        continue;
      }
      cents += unitCostCents(cost, row, row[pick], gramsPerOunce);
    }
    return { cents, uncosted, belowZero };
  };
  return { opening: value('opening'), closing: value('closing') };
}

/**
 * Stock moved between shops in the range, at cost (migration 0041 review). A
 * move is neither bought nor sold: without it the sending shop's stock falls
 * as if sold and the receiving shop's rises with nothing bought, so it is
 * counted beside purchases instead. A product with no cost moves nothing.
 */
async function movedAt(
  shopId: number,
  from: string,
  to: string,
  gramsPerOunce: GramsPerOunce,
): Promise<{ inCents: number; outCents: number }> {
  const { rows } = await getPool().query<
    Pick<StockRow, 'unitKind' | 'measureUnit' | 'costUnit'> & {
      direction: 'in' | 'out';
      amount: string;
      /** The cost in force on the day it moved. */
      costCents: number | null;
    }
  >(
    `SELECT CASE WHEN m.to_shop_id = $1 THEN 'in' ELSE 'out' END AS direction,
            sum(m.amount)::text AS amount,
            product_cost_on(p.id, m.business_date)::float8 AS "costCents", t.unit_kind AS "unitKind",
            t.measure_unit AS "measureUnit", t.cost_unit AS "costUnit"
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN product_types t ON t.id = p.product_type_id
      WHERE m.kind = 'transfer' AND m.voided_at IS NULL
        AND (m.shop_id = $1 OR m.to_shop_id = $1)
        AND m.business_date BETWEEN $2 AND $3
      GROUP BY 1, m.product_id, m.variant_id, m.business_date, p.id, t.id`,
    [shopId, from, to],
  );
  let inCents = 0;
  let outCents = 0;
  for (const row of rows) {
    if (row.costCents === null) continue;
    const cents = unitCostCents(row.costCents, row, row.amount, gramsPerOunce);
    if (row.direction === 'in') inCents += cents;
    else outCents += cents;
  }
  return { inCents, outCents };
}

export async function getProfitAndLoss(
  shopId: number,
  from: string,
  to: string,
  { gramsPerOunce }: { gramsPerOunce: GramsPerOunce },
): Promise<ProfitAndLoss> {
  const [breakdown, stock, moved, spent, flagged, refunded, received, billed, credit, writtenOff] =
    await Promise.all([
      getRangeBreakdown(shopId, from, to),
      stockAt(shopId, from, to, gramsPerOunce),
      movedAt(shopId, from, to, gramsPerOunce),
      getPool().query<PaidRow>(
        `SELECT c.name AS "categoryName", c.buys_stock AS "buysStock",
              c.outside_profit AS "outsideProfit",
              sum(e.amount_cents)::float8 AS "amountCents", count(*)::int AS entries,
              coalesce(sum(e.amount_cents) FILTER (WHERE e.bill_id IS NULL), 0)::float8
                AS "directCents",
              (count(*) FILTER (WHERE e.bill_id IS NULL))::int AS "directEntries"
         FROM expenses e
         JOIN expense_categories c ON c.id = e.category_id
        WHERE e.shop_id = $1 AND e.voided_at IS NULL AND e.business_date BETWEEN $2 AND $3
        GROUP BY c.id
        ORDER BY sum(e.amount_cents) DESC, c.name`,
        [shopId, from, to],
      ),
      getPool().query<{ any: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM expense_categories WHERE buys_stock) AS any',
      ),
      // What suppliers gave back, by the category it was first spent under.
      getPool().query<SpentRow>(
        `SELECT c.name AS "categoryName", c.buys_stock AS "buysStock",
              c.outside_profit AS "outsideProfit",
              sum(m.amount_cents)::float8 AS "amountCents", count(*)::int AS entries
         FROM money_in m
         JOIN expense_categories c ON c.id = m.category_id
        WHERE m.shop_id = $1 AND m.voided_at IS NULL AND m.kind = 'refund'
          AND m.business_date BETWEEN $2 AND $3
        GROUP BY c.id`,
        [shopId, from, to],
      ),
      getPool().query<MoneyInLine>(
        `SELECT kind, sum(amount_cents)::float8 AS "amountCents", count(*)::int AS entries
         FROM money_in
        WHERE shop_id = $1 AND voided_at IS NULL AND kind NOT IN ('refund', 'income')
          AND business_date BETWEEN $2 AND $3
        GROUP BY kind`,
        [shopId, from, to],
      ),
      // Bills on the day they are dated, paid or not.
      getPool().query<SpentRow>(
        `SELECT c.name AS "categoryName", c.buys_stock AS "buysStock",
              c.outside_profit AS "outsideProfit",
              sum(b.amount_cents)::float8 AS "amountCents", count(*)::int AS entries
         FROM supplier_bills b
         JOIN expense_categories c ON c.id = b.category_id
        WHERE b.shop_id = $1 AND b.voided_at IS NULL AND b.business_date BETWEEN $2 AND $3
        GROUP BY c.id`,
        [shopId, from, to],
      ),
      // Credit sales on the day sold, before tax, less what came back on the
      // day it came back, however it was refunded.
      getPool().query<{ cents: number }>(
        `SELECT coalesce(sum(cents), 0)::float8 AS cents
         FROM (SELECT s.total_cents AS cents
                 FROM deferred_sales s
                WHERE s.shop_id = $1 AND s.voided_at IS NULL
                  AND s.business_date BETWEEN $2 AND $3
               UNION ALL
               SELECT -r.refund_cents
                 FROM sale_returns r
                WHERE r.shop_id = $1 AND r.deferred_sale_id IS NOT NULL AND r.voided_at IS NULL
                  AND r.business_date BETWEEN $2 AND $3) x`,
        [shopId, from, to],
      ),
      // What was still owed before tax on each credit sale written off in the
      // range: the sale, less what returns took off the account, less what was
      // paid. Over the sale's life, revenue less this is the money received.
      getPool().query<{ cents: number; entries: number }>(
        `SELECT coalesce(sum(owed), 0)::float8 AS cents, count(*)::int AS entries
         FROM (SELECT s.total_cents
                      - coalesce((SELECT sum(r.refund_cents - r.cash_back_cents)
                                    FROM sale_returns r
                                   WHERE r.deferred_sale_id = s.id AND r.refund_method = 'account'
                                     AND r.voided_at IS NULL), 0)
                      - coalesce((SELECT sum(p.amount_cents)
                                    FROM deferred_payment_revenue p
                                   WHERE p.deferred_sale_id = s.id), 0) AS owed
                 FROM deferred_sales s
                WHERE s.shop_id = $1 AND s.voided_at IS NULL AND s.written_off_at IS NOT NULL
                  AND (s.written_off_at AT TIME ZONE
                         coalesce((SELECT timezone FROM business_settings WHERE id = 1), 'UTC'))::date
                      BETWEEN $2 AND $3) x
        WHERE owed > 0`,
        [shopId, from, to],
      ),
    ]);

  // Each category's spending less its refunds. A category refunded in the
  // range with nothing spent in it is a line below zero.
  // A category that is not a business cost lists what was paid out, bill
  // payments included; every other category counts its bills on their date
  // and leaves their payments out.
  const net = new Map<string, SpentRow & { refundCents: number; bills: number }>();
  for (const { directCents, directEntries, ...row } of spent.rows) {
    const paid = row.outsideProfit
      ? { amountCents: row.amountCents, entries: row.entries }
      : { amountCents: directCents, entries: directEntries };
    if (paid.entries > 0) net.set(row.categoryName, { ...row, ...paid, refundCents: 0, bills: 0 });
  }
  for (const row of billed.rows) {
    if (row.outsideProfit) continue;
    const held = net.get(row.categoryName) ?? {
      ...row,
      amountCents: 0,
      entries: 0,
      refundCents: 0,
      bills: 0,
    };
    net.set(row.categoryName, {
      ...held,
      amountCents: held.amountCents + row.amountCents,
      entries: held.entries + row.entries,
      bills: row.entries,
    });
  }
  for (const row of refunded.rows) {
    const held = net.get(row.categoryName) ?? {
      ...row,
      amountCents: 0,
      entries: 0,
      refundCents: 0,
      bills: 0,
    };
    net.set(row.categoryName, {
      ...held,
      amountCents: held.amountCents - row.amountCents,
      refundCents: held.refundCents + row.amountCents,
    });
  }
  const netted = [...net.values()].sort(
    (a, b) => b.amountCents - a.amountCents || a.categoryName.localeCompare(b.categoryName),
  );

  const line = ({
    categoryName,
    amountCents,
    entries,
    refundCents,
    bills,
  }: ExpenseLine): ExpenseLine => ({
    categoryName,
    amountCents,
    entries,
    ...(refundCents ? { refundCents } : {}),
    ...(bills ? { bills } : {}),
  });
  const purchases = netted.filter((row) => row.buysStock).map(line);
  const notCosts = netted.filter((row) => row.outsideProfit).map(line);
  const lost = writtenOff.rows[0]!;
  const expenses = [
    ...netted.filter((row) => !row.buysStock && !row.outsideProfit).map(line),
    ...(lost.cents > 0
      ? [{ categoryName: WRITTEN_OFF_LABEL, amountCents: lost.cents, entries: lost.entries }]
      : []),
  ].sort((a, b) => b.amountCents - a.amountCents || a.categoryName.localeCompare(b.categoryName));
  const ORDER: MoneyInLine['kind'][] = ['capital', 'borrowed', 'other'];
  const paidIn = ORDER.flatMap((kind) => received.rows.filter((row) => row.kind === kind));
  const sum = (lines: readonly ExpenseLine[]) =>
    lines.reduce((total, row) => total + row.amountCents, 0);
  const purchasesCents = sum(purchases);
  const expensesCents = sum(expenses);

  const creditCents = credit.rows[0]!.cents;
  const revenueCents =
    breakdown.counterRevenueCents +
    breakdown.bulkRevenueCents +
    creditCents +
    breakdown.otherIncomeCents;
  const costOfGoodsCents =
    stock.opening.cents + purchasesCents + moved.inCents - moved.outCents - stock.closing.cents;
  const grossProfitCents = revenueCents - costOfGoodsCents;

  return {
    from,
    to,
    counterCents: breakdown.counterRevenueCents,
    productSalesCents: breakdown.bulkRevenueCents,
    creditCents,
    otherIncomeCents: breakdown.otherIncomeCents,
    revenueCents,
    openingStock: stock.opening,
    purchases,
    purchasesCents,
    movedInCents: moved.inCents,
    movedOutCents: moved.outCents,
    closingStock: stock.closing,
    costOfGoodsCents,
    grossProfitCents,
    grossMargin: revenueCents === 0 ? null : grossProfitCents / revenueCents,
    expenses,
    expensesCents,
    netProfitCents: grossProfitCents - expensesCents,
    notCosts,
    notCostsCents: sum(notCosts),
    paidIn,
    paidInCents: paidIn.reduce((total, row) => total + row.amountCents, 0),
    hasStockCategory: flagged.rows[0]!.any,
  };
}

/** Products left out of a stock value, said once under the statement. */
export function stockNote(when: string, value: StockValue): string | null {
  const parts = [
    value.uncosted > 0
      ? `${value.uncosted} ${value.uncosted === 1 ? 'product has' : 'products have'} no cost, so ${value.uncosted === 1 ? 'is' : 'are'} not valued`
      : null,
    value.belowZero > 0
      ? `${value.belowZero} ${value.belowZero === 1 ? 'product was' : 'products were'} below zero and counted as none`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? `Stock at ${when}: ${parts.join('; ')}.` : null;
}
