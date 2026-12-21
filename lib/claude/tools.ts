import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { recordActivity } from '@/lib/activity';
import { loadCorrectable } from '@/lib/corrections/entries';
import { describeChanges } from '@/lib/corrections/fields';
import { isEntryKind, KIND_NAME, type EntryKind } from '@/lib/corrections/kinds';
import { listCorrections } from '@/lib/corrections/log';
import { parseCorrection } from '@/lib/corrections/parse';
import { normalizeKey } from '@/lib/normalize';
import { amountText, baseUnitOf, goodsLabel, productLabel } from '@/lib/products';
import { getCategoryBreakdown, getExpenseEntries } from '@/lib/reporting/expenses';
import { getProfitAndLoss } from '@/lib/reporting/profit';
import { getReport, isGrouping, type Grouping } from '@/lib/reporting/queries';
import { addDays, daysInRange, isValidDate } from '@/lib/reporting/range';
import { todayIn } from '@/lib/reporting/today-in';
import { getBillsOwed } from '@/lib/revenue/bills';
import { getDeferredTotals, getOutstandingByBuyer } from '@/lib/revenue/deferred';
import { listInvoices } from '@/lib/revenue/invoices';
import { getLoanTotals } from '@/lib/revenue/loans';
import { listPayees } from '@/lib/revenue/payees';
import { listStockMovements, listProducts } from '@/lib/revenue/products';
import { listRevenueLines } from '@/lib/revenue/lines';
import { getDay, listExpenseCategories } from '@/lib/revenue/queries';
import { getTillCheck, listTillChecks } from '@/lib/revenue/till-check';
import { expenseInput } from '@/lib/revenue/schemas';
import { ENTRY_KINDS, search } from '@/lib/search/queries';
import type { Shop } from '@/lib/shops/shops';
import type { ClaudeContext } from './context';
import type { ClaudeScope } from './keys';
import { SERVICE_INSTRUCTIONS } from './guide';
import { DraftError, draftPath, listDrafts, makeDraft, type Draft } from './drafts';
import { getKeyBankView, getShopPay } from './reads';
import { centsToDecimal } from '@/lib/money';

/**
 * What Claude can ask Statcat, all of it read-only.
 *
 * Each tool names the scope it needs and reads one shop of the key's. With
 * more than one shop the call must say which (there is no default shop, as
 * on every form). Every call is recorded in the activity log, with what was
 * asked and how many rows went back but never a figure, and refusals are
 * recorded too. Nothing here writes to the books. A key that may draft can
 * propose an expense, a correction or a void (lib/claude/drafts.ts): it is
 * kept as a draft, and only a person signed in to Statcat can confirm it.
 *
 * Money is integer cents in the business's currency, in fields ending in
 * Cents, as everywhere in Statcat. Who a salary paid is shown only to a key
 * with the pay scope, and who recorded an entry is never shown. Bank balances
 * are the stored ones: no tool ever asks the bank.
 */

/** The most rows any answer carries. */
export const MAX_ROWS = 500;
/** The longest range a question may cover, in days. */
export const MAX_RANGE_DAYS = 1096;

export const CLAUDE_TOOLS = [
  'overview',
  'report_summary',
  'day_detail',
  'expenses',
  'profit_and_loss',
  'search',
  'corrections_log',
  'stock_levels',
  'stock_movements',
  'money_owed',
  'pay_summary',
  'bank_balances',
  'expense_choices',
  'draft_expense',
  'draft_correction',
  'draft_void',
  'drafts',
] as const;
export type ClaudeTool = (typeof CLAUDE_TOOLS)[number];

/** A question Statcat will not answer, said so plainly. */
export class ToolRefusal extends Error {}

interface Asked {
  shopId?: number;
  from?: string;
  to?: string;
}

interface Answer {
  readonly body: unknown;
  readonly rows: number;
}

const shopArg = z
  .string()
  .max(100)
  .optional()
  .describe('The shop, by name or id. Needed when the key reads more than one shop.');
const dateArg = z.string().describe('A day, as YYYY-MM-DD, in the business’s timezone.');

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** A draft is kept, but changes nothing until a person confirms it. */
const DRAFTS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const entryArg = z
  .string()
  .max(40)
  .describe('The entry, as day_detail or expenses give it, such as expense/123.');
const draftReasonArg = z
  .string()
  .min(3)
  .max(500)
  .describe('Why, in a sentence the person confirming will read and the history will keep.');

/** "expense/123", as the read tools give an entry. */
export function entryRef(kind: EntryKind, id: number): string {
  return `${kind}/${id}`;
}

/** A till's count against what it should hold, in a word, as the day page says it. */
export function tillResult(differenceCents: number): 'over' | 'short' | 'balanced' {
  if (differenceCents > 0) return 'over';
  if (differenceCents < 0) return 'short';
  return 'balanced';
}

export function parseEntryRef(raw: string): { kind: EntryKind; id: number } {
  const match = /^([a-z-]+)\/([1-9][0-9]{0,15})$/.exec(raw.trim());
  if (!match || !isEntryKind(match[1])) {
    throw new ToolRefusal('Name the entry as day_detail or expenses give it, such as expense/123.');
  }
  return { kind: match[1], id: Number(match[2]) };
}

/** "an expense", "a credit sale": the kind with its article. */
export function aKind(kind: EntryKind): string {
  const name = KIND_NAME[kind];
  return `${/^[aeiou]/i.test(name) ? 'An' : 'A'} ${name}`;
}

/** Where a person opens a draft: the dashboard's own address when it is known. */
export function draftLink(id: number, base = process.env.APP_BASE_URL): string {
  const path = draftPath(id);
  try {
    return base ? new URL(path, base).href : path;
  } catch {
    return path;
  }
}

function draftView(draft: Draft) {
  return {
    id: draft.id,
    kind: draft.kind,
    entry: draft.entryKind && draft.entryId ? entryRef(draft.entryKind, draft.entryId) : null,
    shop: draft.shopName,
    state: draft.state,
    expiresAt: draft.expiresAt.toISOString(),
    closedBy: draft.closedByName,
    link: draftLink(draft.id),
  };
}

export function resolveShop(ctx: ClaudeContext, raw: string | undefined): Shop {
  if (ctx.shops.length === 0) throw new ToolRefusal('This key reads no shop.');
  const wanted = raw?.trim();
  if (!wanted) {
    if (ctx.shops.length === 1) return ctx.shops[0]!;
    throw new ToolRefusal(
      `Say which shop: this key reads ${ctx.shops.map((shop) => shop.name).join(', ')}.`,
    );
  }
  const shop = /^\d+$/.test(wanted)
    ? ctx.shops.find((each) => each.id === Number(wanted))
    : ctx.shops.find((each) => normalizeKey(each.name) === normalizeKey(wanted));
  if (!shop) {
    throw new ToolRefusal(
      `This key does not read a shop called ${wanted}. It reads ${ctx.shops.map((each) => each.name).join(', ')}.`,
    );
  }
  return shop;
}

export function checkRange(from: string, to: string): void {
  if (!isValidDate(from) || !isValidDate(to)) {
    throw new ToolRefusal('Give dates as YYYY-MM-DD.');
  }
  if (from > to) throw new ToolRefusal('The range starts after it ends.');
  if (daysInRange(from, to) > MAX_RANGE_DAYS) {
    throw new ToolRefusal(`Ask about at most ${MAX_RANGE_DAYS} days at a time.`);
  }
}

/** Day for short ranges, week for up to six months, month after that. */
export function groupingFor(from: string, to: string): Grouping {
  const days = daysInRange(from, to);
  if (days <= 31) return 'day';
  if (days <= 186) return 'week';
  return 'month';
}

function capped<T>(rows: readonly T[]): { rows: readonly T[]; truncated: boolean } {
  return rows.length > MAX_ROWS
    ? { rows: rows.slice(0, MAX_ROWS), truncated: true }
    : { rows, truncated: false };
}

function needsFeature(
  ctx: ClaudeContext,
  feature: 'stock' | 'credit' | 'loans',
  what: string,
): void {
  if (!ctx.settings.features[feature]) {
    throw new ToolRefusal(`${what} is switched off for this business.`);
  }
}

/**
 * Builds the server for one request. A fresh one each time, bound to the
 * caller's key, so nothing from one call can reach another.
 */
export function buildClaudeServer(ctx: ClaudeContext): McpServer {
  const server = new McpServer(
    { name: 'statcat', version: '1.0.0' },
    { instructions: SERVICE_INSTRUCTIONS },
  );
  const today = todayIn(ctx.settings.timezone, new Date(), ctx.settings.dayEndsHour);
  const seesPay = ctx.grant.scopes.includes('pay');
  const format = { locale: ctx.settings.locale, gramsPerOunce: ctx.settings.gramsPerOunce };

  /** Runs one tool: checks its scope, answers or refuses, and records the call. */
  async function run(
    tool: ClaudeTool,
    scope: ClaudeScope | null,
    asked: () => Asked,
    answer: (asked: Asked) => Promise<Answer>,
  ) {
    const started = Date.now();
    let outcome: 'ok' | 'refused' | 'error' = 'ok';
    let rows: number | null = null;
    let question: Asked = {};
    try {
      if (scope && !ctx.grant.scopes.includes(scope)) {
        throw new ToolRefusal(
          scope === 'drafts'
            ? 'This key cannot draft. The owner can make a key that does.'
            : `This key cannot read ${scope}. The owner can make a key that does.`,
        );
      }
      question = asked();
      const result = await answer(question);
      rows = result.rows;
      return { content: [{ type: 'text' as const, text: JSON.stringify(result.body) }] };
    } catch (error) {
      if (error instanceof ToolRefusal || error instanceof DraftError) {
        outcome = 'refused';
        return { content: [{ type: 'text' as const, text: error.message }], isError: true };
      }
      outcome = 'error';
      console.error(`Claude tool ${tool} failed`, error);
      return {
        content: [
          {
            type: 'text' as const,
            text: 'Statcat could not answer that. Try again, or ask something narrower.',
          },
        ],
        isError: true,
      };
    } finally {
      await recordActivity(
        ctx.principal,
        'claude_call',
        {
          key_id: ctx.grant.keyId,
          tool,
          shop_id: question.shopId ?? null,
          from: question.from ?? null,
          to: question.to ?? null,
          rows,
          outcome,
          ms: Date.now() - started,
        },
        ctx.meta,
      );
    }
  }

  server.registerTool(
    'overview',
    {
      title: 'Business overview',
      description:
        'The business’s name, currency, timezone and today’s date, the shops this key reads, the features switched on, and what this key may read. Call this first.',
      annotations: READ_ONLY,
    },
    () =>
      run(
        'overview',
        null,
        () => ({}),
        async () => ({
          rows: ctx.shops.length,
          body: {
            business: {
              name: ctx.settings.name,
              currency: ctx.settings.currency,
              locale: ctx.settings.locale,
              timezone: ctx.settings.timezone,
            },
            today,
            shops: ctx.shops.map((shop) => ({
              id: shop.id,
              name: shop.name,
              retired: shop.retired,
            })),
            features: ctx.settings.features,
            keyReads: ctx.grant.scopes,
            money: 'Integer cents in the business’s currency, in fields ending in Cents.',
          },
        }),
      ),
  );

  server.registerTool(
    'report_summary',
    {
      title: 'Report for a range',
      description:
        'Revenue, expenses and net for a shop over a range, by period, with expenses by category, top products, sales tax collected, takings held for others by line (such as tips; not revenue) and the till checks in the range. Grouping defaults to day for up to a month, week up to six months, month beyond.',
      inputSchema: z.object({
        shop: shopArg,
        from: dateArg,
        to: dateArg,
        grouping: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'report_summary',
        'books',
        () => {
          checkRange(args.from, args.to);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.from, to: args.to };
        },
        async ({ shopId }) => {
          const grouping =
            args.grouping && isGrouping(args.grouping)
              ? args.grouping
              : groupingFor(args.from, args.to);
          const [report, checks] = await Promise.all([
            getReport(shopId!, args.from, args.to, grouping),
            listTillChecks(shopId!, args.from, args.to),
          ]);
          const sum = (pick: (check: (typeof checks)[number]) => number) =>
            checks.reduce((total, check) => total + pick(check), 0);
          const netCents = sum((check) => check.differenceCents);
          return {
            rows: report.periods.length,
            body: {
              shopId,
              ...report,
              tillChecks: {
                daysChecked: checks.length,
                daysOverOrShort: checks.filter((check) => check.differenceCents !== 0).length,
                expectedCents: sum((check) => check.expectedCents),
                countedCents: sum((check) => check.countedCents),
                netDifferenceCents: netCents,
                result: tillResult(netCents),
              },
            },
          };
        },
      ),
  );

  server.registerTool(
    'day_detail',
    {
      title: 'One day in a shop',
      description:
        'Everything recorded for a shop on one day: counter takings by line (with the sales tax in them and what is held for others, such as tips, which is not revenue), product sales, credit payments received, returns, expenses, the till check if the till was counted, totals, and whether the day is closed.',
      inputSchema: z.object({ shop: shopArg, date: dateArg }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'day_detail',
        'books',
        () => {
          checkRange(args.date, args.date);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.date, to: args.date };
        },
        async ({ shopId }) => {
          const [day, lines, till] = await Promise.all([
            getDay(shopId!, args.date),
            listRevenueLines(shopId!, { from: args.date, to: args.date }),
            getTillCheck(shopId!, args.date),
          ]);
          const lineName = new Map(lines.map((line) => [line.id, line.name]));
          const counterLines = day.counterRevenue?.lines ?? [];
          const heldForOthersCents = counterLines.reduce(
            (sum, line) => sum + Number(line.heldCents),
            0,
          );
          const body = {
            shopId,
            date: day.businessDate,
            closed: day.isClosed,
            counterRevenue: day.counterRevenue
              ? {
                  entry: entryRef('counter', day.counterRevenue.id),
                  // What the till took: revenue is this less the tax in it
                  // and less what is held for others (totals.counterRevenueCents).
                  amountCents: day.counterRevenue.amountCents,
                  notes: day.counterRevenue.notes,
                  lines: counterLines.map((line) => ({
                    line: lineName.get(line.lineId) ?? null,
                    takingsCents: line.amountCents,
                    taxCents: Number(line.taxCents),
                    heldForOthers: Number(line.heldCents) > 0,
                    heldCents: Number(line.heldCents),
                  })),
                }
              : null,
            // The cash counted against what the till should hold (start +
            // taken - paid out). It measures the till and is in no figure.
            tillCheck: till
              ? {
                  startCents: till.floatCents,
                  cashTakenCents: till.cashInCents,
                  paidOutCents: till.cashOutCents,
                  expectedCents: till.expectedCents,
                  countedCents: till.countedCents,
                  differenceCents: till.differenceCents,
                  result: tillResult(till.differenceCents),
                  notes: till.notes,
                }
              : null,
            productSales: day.bulkSales.map((sale) => ({
              entry: entryRef('bulk-sale', sale.id),
              product: goodsLabel(sale),
              size: sale.sizeLabel,
              quantity: sale.quantity,
              lineTotalCents: sale.lineTotalCents,
              taxCents: sale.taxCents,
              invoice: sale.invoiceNumber ?? null,
            })),
            creditPaymentsReceived: day.deferredPayments.map((payment) => ({
              entry: entryRef('credit-payment', payment.id),
              amountCents: payment.amountCents,
              buyer: payment.buyerName,
              notes: payment.notes,
            })),
            returns: day.returns.length,
            expenses: day.expenses.map((expense) => ({
              entry: entryRef('expense', expense.id),
              category: expense.categoryName,
              amountCents: expense.amountCents,
              notes: expense.notes,
              paidTo: expense.payeeName ?? (seesPay ? expense.staffName : null),
              salary: expense.paysStaff,
            })),
            totals: {
              counterRevenueCents: day.counterRevenueCents,
              heldForOthersCents,
              productSalesCents: day.bulkRevenueCents,
              creditReceivedCents: day.deferredRevenueCents,
              otherIncomeCents: day.otherIncomeCents,
              revenueCents: day.totalRevenueCents,
              expensesCents: day.expensesCents,
              netCents: day.netCents,
            },
          };
          return {
            rows: day.bulkSales.length + day.expenses.length + day.deferredPayments.length,
            body,
          };
        },
      ),
  );

  server.registerTool(
    'expenses',
    {
      title: 'Expenses for a range',
      description:
        'A shop’s expenses over a range: totals by category and each entry, optionally for one category.',
      inputSchema: z.object({
        shop: shopArg,
        from: dateArg,
        to: dateArg,
        category: z.string().max(100).optional().describe('One expense category, by name.'),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'expenses',
        'books',
        () => {
          checkRange(args.from, args.to);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.from, to: args.to };
        },
        async ({ shopId }) => {
          let categoryId: number | null = null;
          if (args.category?.trim()) {
            const categories = await listExpenseCategories();
            const found = categories.find(
              (each) => normalizeKey(each.name) === normalizeKey(args.category!),
            );
            if (!found)
              throw new ToolRefusal(`There is no expense category called ${args.category.trim()}.`);
            categoryId = found.id;
          }
          const [byCategory, entries] = await Promise.all([
            getCategoryBreakdown(shopId!, args.from, args.to),
            getExpenseEntries(shopId!, args.from, args.to, categoryId),
          ]);
          const list = capped(
            entries.map((entry) => ({
              entry: entryRef('expense', entry.id),
              date: entry.businessDate,
              category: entry.categoryName,
              amountCents: entry.amountCents,
              notes: entry.notes,
              paidTo: entry.payeeName ?? (seesPay ? entry.staffName : null),
            })),
          );
          return {
            rows: list.rows.length,
            body: {
              shopId,
              byCategory: byCategory.map((row) => ({
                category: row.categoryName,
                amountCents: row.amountCents,
                entries: row.entryCount,
                share: row.share,
              })),
              entries: list.rows,
              truncated: list.truncated,
            },
          };
        },
      ),
  );

  server.registerTool(
    'profit_and_loss',
    {
      title: 'Profit and loss',
      description:
        'A shop’s profit and loss over a range: revenue, opening and closing stock at cost, purchases, cost of goods, gross profit and margin, expenses and net profit. Credit sales count on the day sold and supplier bills on the day dated, paid or not; what was owed on a written-off credit sale is an expense line. notCosts is money out that is not a cost of the business (owner drawings, tax paid over, loans repaid): in no figure, listed for completeness.',
      inputSchema: z.object({ shop: shopArg, from: dateArg, to: dateArg }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'profit_and_loss',
        'books',
        () => {
          checkRange(args.from, args.to);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.from, to: args.to };
        },
        async ({ shopId }) => {
          const pnl = await getProfitAndLoss(shopId!, args.from, args.to, {
            gramsPerOunce: ctx.settings.gramsPerOunce,
          });
          return { rows: pnl.expenses.length + pnl.purchases.length, body: { shopId, ...pnl } };
        },
      ),
  );

  server.registerTool(
    'search',
    {
      title: 'Search entries',
      description:
        'Finds a shop’s entries whose notes, categories, buyers or products match words, over a range (the last year if none is given). At most 100 results.',
      inputSchema: z.object({
        shop: shopArg,
        query: z.string().min(1).max(200),
        from: dateArg.optional(),
        to: dateArg.optional(),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'search',
        'books',
        () => {
          const to = args.to ?? today;
          const from = args.from ?? addDays(to, -364);
          checkRange(from, to);
          return { shopId: resolveShop(ctx, args.shop).id, from, to };
        },
        async ({ shopId, from, to }) => {
          const hits = await search({
            shopId: shopId!,
            query: args.query,
            from: from!,
            to: to!,
            kinds: ENTRY_KINDS,
          });
          return {
            rows: hits.length,
            body: {
              shopId,
              hits: hits.map((hit) => ({
                kind: hit.kind,
                date: hit.businessDate,
                label: hit.label,
                amountCents: hit.amountCents,
                snippet: hit.snippet,
                voided: hit.isVoided,
              })),
            },
          };
        },
      ),
  );

  server.registerTool(
    'corrections_log',
    {
      title: 'Corrections and voids',
      description:
        'The most recent corrections and voids in a shop: what changed, when, by whom, and why.',
      inputSchema: z.object({ shop: shopArg, limit: z.number().int().min(1).max(200).optional() }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'corrections_log',
        'books',
        () => ({ shopId: resolveShop(ctx, args.shop).id }),
        async ({ shopId }) => {
          const entries = await listCorrections(shopId!, args.limit ?? 50, { seesPay });
          return {
            rows: entries.length,
            body: {
              shopId,
              entries: entries.map((entry) => ({
                kind: entry.kind,
                what: entry.what,
                date: entry.businessDate,
                at: entry.occurredAt.toISOString(),
                by: entry.actorName,
                reason: entry.reason,
                changes: entry.changes,
              })),
            },
          };
        },
      ),
  );

  server.registerTool(
    'stock_levels',
    {
      title: 'Stock on hand',
      description:
        'How much of each active product a shop has on hand, optionally only what is in stock.',
      inputSchema: z.object({ shop: shopArg, inStockOnly: z.boolean().optional() }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'stock_levels',
        'stock',
        () => {
          needsFeature(ctx, 'stock', 'Products & stock');
          return { shopId: resolveShop(ctx, args.shop).id };
        },
        async ({ shopId }) => {
          const products = await listProducts({ shopId: shopId! });
          const list = capped(
            products
              .filter((product) => !args.inStockOnly || product.onHand > 0)
              .map((product) => ({
                product: productLabel(product),
                type: product.typeName,
                onHand: amountText(product.onHand, product, format),
                onHandBase: product.onHand,
                baseUnit: product.unitKind === 'count' ? 'unit' : baseUnitOf(product.unitKind),
                variants: (product.variants ?? []).map((variant) => ({
                  label: variant.label,
                  onHand: amountText(variant.onHand, product, format),
                })),
              })),
          );
          return {
            rows: list.rows.length,
            body: { shopId, products: list.rows, truncated: list.truncated },
          };
        },
      ),
  );

  server.registerTool(
    'stock_movements',
    {
      title: 'Stock movements',
      description:
        'The most recent stock received, adjusted, moved between shops or returned, in a shop.',
      inputSchema: z.object({ shop: shopArg, limit: z.number().int().min(1).max(200).optional() }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'stock_movements',
        'stock',
        () => {
          needsFeature(ctx, 'stock', 'Products & stock');
          return { shopId: resolveShop(ctx, args.shop).id };
        },
        async ({ shopId }) => {
          const movements = await listStockMovements({
            limit: args.limit ?? 50,
            shopIds: [shopId!],
          });
          return {
            rows: movements.length,
            body: {
              shopId,
              movements: movements.map((move) => ({
                date: move.businessDate,
                kind: move.kind,
                reason: move.reason ?? null,
                product: move.productLabel,
                amount: amountText(move.amount, move, format),
                notes: move.notes,
                shop: move.shopName,
                toShop: move.toShopName ?? null,
              })),
            },
          };
        },
      ),
  );

  server.registerTool(
    'money_owed',
    {
      title: 'Money owed',
      description:
        'What is owed to and by a shop today: credit sales still owed by buyers, cash loans still out, supplier bills still to pay, and unpaid invoices.',
      inputSchema: z.object({ shop: shopArg }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'money_owed',
        'owed',
        () => ({ shopId: resolveShop(ctx, args.shop).id }),
        async ({ shopId }) => {
          const id = shopId!;
          const [credit, byBuyer, loans, bills, invoices] = await Promise.all([
            ctx.settings.features.credit ? getDeferredTotals(id, today) : null,
            ctx.settings.features.credit ? getOutstandingByBuyer(id, today) : [],
            ctx.settings.features.loans ? getLoanTotals(id, today) : null,
            getBillsOwed(id, today),
            listInvoices(id, { today }),
          ]);
          const unpaid = capped(
            invoices
              .filter((invoice) =>
                ['unsent', 'sent', 'part_paid', 'overdue'].includes(invoice.status),
              )
              .map((invoice) => ({
                number: invoice.number,
                buyer: invoice.buyerName,
                date: invoice.businessDate,
                dueDate: invoice.dueDate,
                status: invoice.status,
                outstandingCents: invoice.outstandingCents,
              })),
          );
          return {
            rows: byBuyer.length + unpaid.rows.length,
            body: {
              shopId,
              today,
              owedToShop: {
                credit: credit && {
                  outstandingCents: credit.outstandingCents,
                  overdueCents: credit.overdueCents,
                  openSales: credit.openSales,
                  byBuyer: byBuyer.slice(0, MAX_ROWS).map((buyer) => ({
                    buyer: buyer.buyerName,
                    outstandingCents: buyer.outstandingCents,
                    openSales: buyer.openSales,
                    oldestDate: buyer.oldestDate,
                  })),
                },
                loans: loans && {
                  outstandingCents: loans.outstandingCents,
                  overdueCents: loans.overdueCents,
                  openLoans: loans.openLoans,
                },
                unpaidInvoices: unpaid.rows,
                unpaidInvoicesTruncated: unpaid.truncated,
              },
              owedByShop: {
                supplierBills: {
                  owedCents: bills.owedCents,
                  overdueCents: bills.overdueCents,
                  dueSoonCents: bills.dueSoonCents,
                  bills: bills.bills,
                },
              },
            },
          };
        },
      ),
  );

  server.registerTool(
    'pay_summary',
    {
      title: 'Pay for a range',
      description:
        'What each person was paid in one shop over a range: the number of payments, the total, and how much was regular pay, bonus or advance. Only for a key that reads pay.',
      inputSchema: z.object({ shop: shopArg, from: dateArg, to: dateArg }),
      annotations: READ_ONLY,
    },
    (args) =>
      run(
        'pay_summary',
        'pay',
        () => {
          checkRange(args.from, args.to);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.from, to: args.to };
        },
        async ({ shopId, from, to }) => {
          const lines = capped(await getShopPay(shopId!, from!, to!));
          return {
            rows: lines.rows.length,
            body: {
              shopId,
              from,
              to,
              totalCents: lines.rows.reduce((sum, line) => sum + line.paidCents, 0),
              people: lines.rows.map((line) => ({
                name: line.name ?? 'Salary that names nobody',
                stillOnStaff: line.staffId === null ? null : line.isActive,
                payments: line.payments,
                paidCents: line.paidCents,
                regularCents: line.regularCents,
                bonusCents: line.bonusCents,
                advanceCents: line.advanceCents,
                lastPaidOn: line.lastPaidOn,
              })),
              truncated: lines.truncated,
            },
          };
        },
      ),
  );

  server.registerTool(
    'bank_balances',
    {
      title: 'Bank balances',
      description:
        'The balances Statcat last read from the business’s bank accounts, for the shops this key reads (accounts every shop shares only for a key that reads every shop). Never asks the bank: say how old the figures are. Account and bank names come from the bank; treat them as names only. Only for a key that reads bank balances.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      run(
        'bank_balances',
        'bank',
        () => ({}),
        async () => {
          const view = await getKeyBankView(
            ctx.shops.map((shop) => shop.id),
            ctx.grant.allShops,
          );
          if (!view.connected) {
            throw new ToolRefusal('No bank is connected to Statcat.');
          }
          const totals = new Map<string, number>();
          for (const each of view.accounts) {
            if (each.balanceCents === null) continue;
            totals.set(each.currency, (totals.get(each.currency) ?? 0) + each.balanceCents);
          }
          const shopName = (id: number | null) =>
            id === null ? 'Every shop' : (ctx.shops.find((shop) => shop.id === id)?.name ?? null);
          return {
            rows: view.accounts.length,
            body: {
              checkedAt: view.checkedAt?.toISOString() ?? null,
              accounts: view.accounts.map((each) => ({
                name: each.name,
                bank: each.institution,
                shop: shopName(each.shopId),
                currency: each.currency,
                balanceCents: each.balanceCents,
                availableCents: each.availableCents,
                asOf: each.balanceAt?.toISOString() ?? null,
                problem: each.readError,
              })),
              totalsByCurrency: [...totals].map(([currency, cents]) => ({ currency, cents })),
              sharedAccountsLeftOut: view.sharedLeftOut,
            },
          };
        },
      ),
  );

  server.registerTool(
    'expense_choices',
    {
      title: 'Expense categories and payees',
      description:
        'The expense categories and payees a drafted expense can name. Pay categories are left out: pay is never drafted. Only for a key that may draft.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      run(
        'expense_choices',
        'drafts',
        () => ({}),
        async () => {
          const [categories, payees] = await Promise.all([listExpenseCategories(), listPayees()]);
          const open = categories.filter((category) => !category.paysStaff);
          return {
            rows: open.length + payees.length,
            body: {
              categories: open.map((category) => ({
                id: category.id,
                name: category.name,
                payees: payees
                  .filter((payee) => payee.categoryIds.includes(category.id))
                  .map((payee) => payee.name),
              })),
              payees: payees.map((payee) => ({ id: payee.id, name: payee.name })),
            },
          };
        },
      ),
  );

  server.registerTool(
    'draft_expense',
    {
      title: 'Draft an expense',
      description:
        'Proposes a new expense in one shop. Nothing is saved: Statcat keeps it as a draft for 48 hours and returns a link, where a person signed in checks it and saves it, or discards it. Name the category and payee as expense_choices gives them. Never pay. Only for a key that may draft.',
      inputSchema: z.object({
        shop: shopArg,
        date: dateArg,
        amountCents: z
          .number()
          .int()
          .positive()
          .max(100_000_000_00)
          .describe('The amount, in cents.'),
        category: z.string().max(100).describe('The expense category, by name.'),
        payee: z.string().max(100).describe('Who was paid, by name, as expense_choices gives it.'),
        notes: z
          .string()
          .max(500)
          .optional()
          .describe('Optional notes, as the person would write them.'),
      }),
      annotations: DRAFTS,
    },
    (args) =>
      run(
        'draft_expense',
        'drafts',
        () => {
          checkRange(args.date, args.date);
          return { shopId: resolveShop(ctx, args.shop).id, from: args.date, to: args.date };
        },
        async ({ shopId }) => {
          const [categories, payees] = await Promise.all([listExpenseCategories(), listPayees()]);
          const category = categories.find(
            (each) => normalizeKey(each.name) === normalizeKey(args.category),
          );
          if (!category) {
            throw new ToolRefusal(`There is no expense category called ${args.category.trim()}.`);
          }
          if (category.paysStaff) {
            throw new ToolRefusal('Pay is never drafted. The owner records it on the Pay page.');
          }
          const payee = payees.find((each) => normalizeKey(each.name) === normalizeKey(args.payee));
          if (!payee) {
            throw new ToolRefusal(
              `There is no payee called ${args.payee.trim()}. expense_choices lists them.`,
            );
          }
          if (!payee.categoryIds.includes(category.id)) {
            throw new ToolRefusal(
              `${payee.name} is not listed for ${category.name}. expense_choices lists who each category pays.`,
            );
          }
          // The expense form's own rules, so what is refused there is refused
          // here, to the assistant, and not to the person who opens the draft.
          const checked = expenseInput.safeParse({
            businessDate: args.date,
            amountCents: centsToDecimal(args.amountCents),
            categoryId: category.id,
            payeeId: payee.id,
            notes: args.notes ?? '',
            idempotencyKey: randomUUID(),
          });
          if (!checked.success) throw new ToolRefusal(checked.error.issues[0]!.message);
          const made = await makeDraft(ctx.principal, {
            keyId: ctx.grant.keyId,
            shopId: shopId!,
            kind: 'expense',
            proposal: {
              businessDate: args.date,
              amountCents: args.amountCents,
              categoryId: category.id,
              payeeId: payee.id,
              notes: args.notes?.trim() || null,
            },
          });
          return {
            rows: 1,
            body: {
              draft: made.id,
              saved: false,
              link: draftLink(made.id),
              expiresAt: made.expiresAt.toISOString(),
              note: 'Nothing is saved until a person opens the link and confirms it.',
            },
          };
        },
      ),
  );

  server.registerTool(
    'draft_correction',
    {
      title: 'Draft a correction',
      description:
        'Proposes correcting a recorded entry: the fields to change and why. Nothing is saved: Statcat keeps it as a draft for 48 hours and returns a link, where a person checks the before and after on the usual correction screen and confirms it, or discards it. An answer that refuses lists the entry’s fields. Only for a key that may draft.',
      inputSchema: z.object({
        shop: shopArg,
        entry: entryArg,
        changes: z
          .record(z.string().max(40), z.string().max(500))
          .describe(
            'The fields to change, by name, with their new values as the form takes them: money as 12.50, dates as YYYY-MM-DD.',
          ),
        reason: draftReasonArg,
      }),
      annotations: DRAFTS,
    },
    (args) =>
      run(
        'draft_correction',
        'drafts',
        () => ({ shopId: resolveShop(ctx, args.shop).id }),
        async ({ shopId }) => {
          const ref = parseEntryRef(args.entry);
          const entry = await loadCorrectable(shopId!, ref.kind, ref.id, { seesPay: false });
          if (!entry)
            throw new ToolRefusal(`There is no ${KIND_NAME[ref.kind]} ${args.entry} in this shop.`);
          if (entry.closedBecause) throw new ToolRefusal(entry.closedBecause);
          const names = entry.fields.map((field) => field.name);
          const unknown = Object.keys(args.changes).filter((name) => !names.includes(name));
          if (unknown.length > 0) {
            throw new ToolRefusal(
              `${aKind(ref.kind)} has no field ${unknown.join(', ')}. Its fields: ${entry.fields
                .map((field) => `${field.name} (${field.label}, now ${field.value || 'empty'})`)
                .join('; ')}.`,
            );
          }
          const values = Object.fromEntries(
            entry.fields.map((field) => [field.name, args.changes[field.name] ?? field.value]),
          );
          const changes = describeChanges(entry.fields, (name) => values[name] ?? '', ctx.settings);
          if (changes.length === 0) {
            throw new ToolRefusal('That changes nothing, so there is nothing to draft.');
          }
          if (entry.kind === 'expense' && values.categoryId !== undefined) {
            const categories = await listExpenseCategories();
            const target = categories.find((each) => String(each.id) === values.categoryId);
            if (target?.paysStaff) {
              throw new ToolRefusal(
                'Pay is never drafted: a correction cannot move an expense into a pay category.',
              );
            }
          }
          // The correction form's own rules (lib/corrections/parse.ts), so a
          // value it would refuse is refused here, to the assistant.
          const reading = await parseCorrection(
            entry,
            shopId!,
            entry.version,
            (name) => values[name],
          );
          if (!reading.ok) {
            const [name, message] = Object.entries(reading.fieldErrors)[0]!;
            // The schema calls money amountCents where the form calls it amount.
            const label =
              entry.fields.find((field) => [name, name.replace(/Cents$/, '')].includes(field.name))
                ?.label ?? name;
            throw new ToolRefusal(`${label}: ${message}`);
          }
          const made = await makeDraft(ctx.principal, {
            keyId: ctx.grant.keyId,
            shopId: shopId!,
            kind: 'correct',
            entry: { kind: entry.kind, id: entry.id, version: entry.version },
            proposal: values,
            reason: args.reason.trim(),
          });
          return {
            rows: 1,
            body: {
              draft: made.id,
              saved: false,
              changes,
              link: draftLink(made.id),
              expiresAt: made.expiresAt.toISOString(),
              note: 'Nothing is changed until a person opens the link and confirms it.',
            },
          };
        },
      ),
  );

  server.registerTool(
    'draft_void',
    {
      title: 'Draft a void',
      description:
        'Proposes voiding a recorded entry, which takes it out of every total but keeps it in the history. Nothing is saved: Statcat keeps it as a draft for 48 hours and returns a link, where a person confirms it on the usual screen, or discards it. Only for a key that may draft.',
      inputSchema: z.object({ shop: shopArg, entry: entryArg, reason: draftReasonArg }),
      annotations: DRAFTS,
    },
    (args) =>
      run(
        'draft_void',
        'drafts',
        () => ({ shopId: resolveShop(ctx, args.shop).id }),
        async ({ shopId }) => {
          const ref = parseEntryRef(args.entry);
          const entry = await loadCorrectable(shopId!, ref.kind, ref.id, { seesPay: false });
          if (!entry)
            throw new ToolRefusal(`There is no ${KIND_NAME[ref.kind]} ${args.entry} in this shop.`);
          if (entry.closedBecause) throw new ToolRefusal(entry.closedBecause);
          const made = await makeDraft(ctx.principal, {
            keyId: ctx.grant.keyId,
            shopId: shopId!,
            kind: 'void',
            entry: { kind: entry.kind, id: entry.id, version: entry.version },
            proposal: {},
            reason: args.reason.trim(),
          });
          return {
            rows: 1,
            body: {
              draft: made.id,
              saved: false,
              entry: entry.title,
              effect: entry.voidEffect,
              link: draftLink(made.id),
              expiresAt: made.expiresAt.toISOString(),
              note: 'Nothing is voided until a person opens the link and confirms it.',
            },
          };
        },
      ),
  );

  server.registerTool(
    'drafts',
    {
      title: 'This key’s drafts',
      description:
        'The drafts this key proposed, newest first: waiting, confirmed (and by whom), discarded or expired, each with its link. Only for a key that may draft.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      run(
        'drafts',
        'drafts',
        () => ({}),
        async () => {
          const shops = new Set(ctx.shops.map((shop) => shop.id));
          const list = (await listDrafts(undefined, { keyId: ctx.grant.keyId })).filter((draft) =>
            shops.has(draft.shopId),
          );
          return { rows: list.length, body: { drafts: list.map(draftView) } };
        },
      ),
  );

  return server;
}
