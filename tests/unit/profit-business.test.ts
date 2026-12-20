import { describe, expect, it } from 'vitest';
import type { ProfitAndLoss } from '@/lib/reporting/profit';
import { businessStatement, combineProfit } from '@/lib/reporting/profit-business';
import { buildBusinessProfitCsv, buildProfitCsv } from '@/lib/reporting/profit-csv';

/**
 * The whole business's profit and loss (lib/reporting/profit-business.ts):
 * shops' statements added line by line, and laid out a column per shop. All
 * figures are invented.
 */

function statement(over: Partial<ProfitAndLoss>): ProfitAndLoss {
  const base: ProfitAndLoss = {
    from: '2094-01-01',
    to: '2094-01-31',
    counterCents: 0,
    productSalesCents: 0,
    creditCents: 0,
    otherIncomeCents: 0,
    revenueCents: 0,
    openingStock: { cents: 0, uncosted: 0, belowZero: 0 },
    purchases: [],
    purchasesCents: 0,
    movedInCents: 0,
    movedOutCents: 0,
    closingStock: { cents: 0, uncosted: 0, belowZero: 0 },
    costOfGoodsCents: 0,
    grossProfitCents: 0,
    grossMargin: null,
    expenses: [],
    expensesCents: 0,
    netProfitCents: 0,
    notCosts: [],
    notCostsCents: 0,
    paidIn: [],
    paidInCents: 0,
    hasStockCategory: true,
  };
  return { ...base, ...over };
}

// North bought 1,000 of stock, sent 300 of it to South and sold the rest.
const north = statement({
  counterCents: 150000,
  revenueCents: 150000,
  purchases: [{ categoryName: 'Stock', amountCents: 100000, entries: 2 }],
  purchasesCents: 100000,
  movedOutCents: 30000,
  costOfGoodsCents: 70000,
  grossProfitCents: 80000,
  grossMargin: 80000 / 150000,
  expenses: [
    { categoryName: 'Rent', amountCents: 20000, entries: 1 },
    { categoryName: 'Power', amountCents: 5000, entries: 1 },
  ],
  expensesCents: 25000,
  netProfitCents: 55000,
});
// South received it, sold a third and still holds 200.
const south = statement({
  productSalesCents: 20000,
  revenueCents: 20000,
  movedInCents: 30000,
  closingStock: { cents: 20000, uncosted: 1, belowZero: 0 },
  costOfGoodsCents: 10000,
  grossProfitCents: 10000,
  grossMargin: 0.5,
  expenses: [{ categoryName: 'Rent', amountCents: 30000, entries: 1 }],
  expensesCents: 30000,
  netProfitCents: -20000,
});
const business = {
  shops: [
    { shopId: 1, shopName: 'North', pl: north },
    { shopId: 2, shopName: 'South', pl: south },
  ],
  total: combineProfit([north, south]),
};

describe('combineProfit', () => {
  it('adds the shops up line by line', () => {
    const { total } = business;
    expect(total.revenueCents).toBe(170000);
    expect(total.costOfGoodsCents).toBe(80000);
    expect(total.grossProfitCents).toBe(90000);
    expect(total.expensesCents).toBe(55000);
    expect(total.netProfitCents).toBe(35000);
    expect(total.grossMargin).toBeCloseTo(90000 / 170000);
    expect(total.closingStock).toEqual({ cents: 20000, uncosted: 1, belowZero: 0 });
  });

  it('merges the same category across shops, largest first', () => {
    expect(business.total.expenses).toEqual([
      { categoryName: 'Rent', amountCents: 50000, entries: 2 },
      { categoryName: 'Power', amountCents: 5000, entries: 1 },
    ]);
  });

  it('lets stock moved between shops cancel in the business’s cost of goods', () => {
    const { total } = business;
    expect(total.movedInCents - total.movedOutCents).toBe(0);
    // Bought 1,000, 200 left: 800 sold, whichever shop sold it.
    expect(total.costOfGoodsCents).toBe(
      total.openingStock.cents + total.purchasesCents - total.closingStock.cents,
    );
  });

  it('refuses an empty list rather than inventing a statement', () => {
    expect(() => combineProfit([])).toThrow();
  });
});

describe('businessStatement', () => {
  const rows = businessStatement(business);
  const find = (label: string) => rows.find((row) => row.label === label)!;

  it('gives every row a figure per shop that adds up to the business’s', () => {
    for (const row of rows) {
      expect(row.cells).toHaveLength(2);
      expect(
        row.cells.reduce((sum, cents) => sum + cents, 0),
        row.label,
      ).toBe(row.total);
    }
  });

  it('shows a line one shop lacks as zero there', () => {
    expect(find('Power').cells).toEqual([5000, 0]);
    expect(find('Stock').cells).toEqual([100000, 0]);
  });

  it('shows stock moved as out of one shop and into the other', () => {
    expect(find('Stock moved in from other shops, at cost').cells).toEqual([0, 30000]);
    expect(find('Less stock moved out to other shops, at cost').cells).toEqual([-30000, 0]);
  });

  it('adds each section’s lines up to its total in every column', () => {
    for (const [section, totalLabel] of [
      ['Revenue', 'Total revenue'],
      ['Cost of goods sold', 'Total cost of goods sold'],
      ['Running costs', 'Total running costs'],
    ] as const) {
      const lines = rows.filter((row) => row.section === section && row.kind === 'line');
      for (const column of [0, 1]) {
        expect(
          lines.reduce((sum, row) => sum + row.cells[column]!, 0),
          `${section} ${column}`,
        ).toBe(find(totalLabel).cells[column]);
      }
    }
  });
});

describe('profit and loss as CSV', () => {
  const context = {
    business: { name: 'Invented Traders', shortName: 'Invented', currency: 'USD' as const },
    generatedAt: new Date('2094-02-01T00:00:00Z'),
    generatedBy: 'Test owner',
  };

  it('writes a column per shop and one for all of them', () => {
    const csv = buildBusinessProfitCsv(business, context);
    expect(csv).toContain('# Shops,North; South');
    expect(csv).toContain('Section,Line,North,South,All shops');
    expect(csv).toContain('Running costs,Rent,200.00,300.00,500.00');
    expect(csv).toContain('Net profit,Net profit,550.00,-200.00,350.00');
  });

  it('writes one shop’s stock moved in and out, so its cost of goods adds up', () => {
    const csv = buildProfitCsv(north, { ...context, shopName: 'North' });
    expect(csv).toContain(
      'Cost of goods sold,"Less stock moved out to other shops, at cost",-300.00',
    );
    expect(buildProfitCsv(south, { ...context, shopName: 'South' })).toContain(
      'Cost of goods sold,"Stock moved in from other shops, at cost",300.00',
    );
  });
});

describe('money out that is not a business cost (migration 0042)', () => {
  const drew = statement({
    counterCents: 10000,
    revenueCents: 10000,
    grossProfitCents: 10000,
    grossMargin: 1,
    netProfitCents: 10000,
    notCosts: [{ categoryName: 'Owner drawings', amountCents: 4000, entries: 2 }],
    notCostsCents: 4000,
  });
  const paidTax = statement({
    notCosts: [
      { categoryName: 'Tax paid over', amountCents: 2500, entries: 1 },
      { categoryName: 'Owner drawings', amountCents: 1000, entries: 1 },
    ],
    notCostsCents: 3500,
  });

  it('adds up across shops without touching the result', () => {
    const total = combineProfit([drew, paidTax]);
    expect(total.netProfitCents).toBe(10000);
    expect(total.notCostsCents).toBe(7500);
    expect(total.notCosts).toEqual([
      { categoryName: 'Owner drawings', amountCents: 5000, entries: 3 },
      { categoryName: 'Tax paid over', amountCents: 2500, entries: 1 },
    ]);
  });

  it('is its own section after net profit, a column per shop', () => {
    const shops = [
      { shopId: 1, shopName: 'North', pl: drew },
      { shopId: 2, shopName: 'South', pl: paidTax },
    ];
    const rows = businessStatement({ shops, total: combineProfit([drew, paidTax]) });
    const net = rows.findIndex((row) => row.kind === 'net');
    expect(rows.slice(net + 1)).toEqual([
      {
        section: 'Paid out, not a business cost',
        label: 'Owner drawings',
        kind: 'line',
        cells: [4000, 1000],
        total: 5000,
      },
      {
        section: 'Paid out, not a business cost',
        label: 'Tax paid over',
        kind: 'line',
        cells: [0, 2500],
        total: 2500,
      },
      {
        section: 'Paid out, not a business cost',
        label: 'Total paid out, not a business cost',
        kind: 'total',
        cells: [4000, 3500],
        total: 7500,
      },
    ]);
  });

  it('is left off a statement with none, and follows net profit in the CSV', () => {
    const context = {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' as const },
      shopName: 'North',
      generatedAt: new Date('2094-02-01T00:00:00Z'),
      generatedBy: 'owner@example.test',
    };
    expect(buildProfitCsv(statement({}), context)).not.toContain('not a business cost');
    const csv = buildProfitCsv(drew, context).split('\r\n');
    const net = csv.indexOf('Net profit,Net profit,100.00');
    expect(net).toBeGreaterThan(0);
    expect(csv.slice(net + 1, net + 3)).toEqual([
      '"Paid out, not a business cost",Owner drawings,40.00',
      '"Paid out, not a business cost","Total paid out, not a business cost",40.00',
    ]);
  });
});

describe('money in that is not revenue, and supplier refunds (migration 0044)', () => {
  const north = statement({
    expenses: [{ categoryName: 'Rent', amountCents: 25500, entries: 1, refundCents: 4500 }],
    expensesCents: 25500,
    netProfitCents: -25500,
    paidIn: [
      { kind: 'capital', amountCents: 200000, entries: 1 },
      { kind: 'other', amountCents: 1250, entries: 1 },
    ],
    paidInCents: 201250,
  });
  const south = statement({
    expenses: [{ categoryName: 'Rent', amountCents: 10000, entries: 2 }],
    expensesCents: 10000,
    netProfitCents: -10000,
    paidIn: [
      { kind: 'borrowed', amountCents: 100000, entries: 1 },
      { kind: 'capital', amountCents: 50000, entries: 2 },
    ],
    paidInCents: 150000,
  });

  it('adds up by kind in the statement’s order, and carries a category’s refunds', () => {
    const total = combineProfit([north, south]);
    expect(total.paidIn).toEqual([
      { kind: 'capital', amountCents: 250000, entries: 3 },
      { kind: 'borrowed', amountCents: 100000, entries: 1 },
      { kind: 'other', amountCents: 1250, entries: 1 },
    ]);
    expect(total.paidInCents).toBe(351250);
    expect(total.netProfitCents).toBe(-35500);
    expect(total.expenses).toEqual([
      { categoryName: 'Rent', amountCents: 35500, entries: 3, refundCents: 4500 },
    ]);
  });

  it('is the last section, a column per shop, and in the CSV after net profit', () => {
    const shops = [
      { shopId: 1, shopName: 'North', pl: north },
      { shopId: 2, shopName: 'South', pl: south },
    ];
    const rows = businessStatement({ shops, total: combineProfit([north, south]) });
    expect(rows.slice(-4).map((row) => [row.section, row.label, row.cells, row.total])).toEqual([
      ['Paid in, not revenue', 'Put in by the owner', [200000, 50000], 250000],
      ['Paid in, not revenue', 'Borrowed', [0, 100000], 100000],
      ['Paid in, not revenue', 'Other money in', [1250, 0], 1250],
      ['Paid in, not revenue', 'Total paid in, not revenue', [201250, 150000], 351250],
    ]);

    const csv = buildProfitCsv(north, {
      business: { name: 'Statcat Test', shortName: 'Statcat', currency: 'USD' as const },
      shopName: 'North',
      generatedAt: new Date('2094-02-01T00:00:00Z'),
      generatedBy: 'owner@example.test',
    }).split('\r\n');
    expect(csv.slice(csv.indexOf('Net profit,Net profit,-255.00') + 1, -1)).toEqual([
      '"Paid in, not revenue",Put in by the owner,2000.00',
      '"Paid in, not revenue",Other money in,12.50',
      '"Paid in, not revenue","Total paid in, not revenue",2012.50',
    ]);
    expect(csv.join(' ')).toContain('refund is taken off the category');
  });
});
