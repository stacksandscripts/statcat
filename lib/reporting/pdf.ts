import type { DaySummaryPoint, RangeBreakdown } from './summary';
import type { Grouping, Report, TaxCollectedRow } from './queries';
import type { AdjustmentByReason } from './stock-adjustments';
import { ADJUSTMENT_REASON_TEXT, amountText } from '@/lib/products';
import {
  axisLabel,
  countDays,
  dayRemark,
  dayStatus,
  formatDay,
  formatShortDay,
  formatSpan,
  notableDays,
  periodName,
  STATUS_LABEL,
} from './days';
import { counterColumns } from './counter-columns';
import { daysBetween } from './range';
import {
  busiestWeekday,
  categoriesWithBefore,
  change,
  closedDays,
  percentText,
  productTypes,
  topProducts,
  worthALook,
  type Comparison,
  type Stream,
} from './pdf-summary';
import { businessName } from '@/lib/branding';
import type { BusinessSettings } from '@/lib/settings/options';
import {
  ACCENT,
  ACCENT_SOFT,
  ACCENT_WASH,
  FAINT,
  FIGURES,
  FONT,
  GOLD,
  GOOD,
  INK,
  LINE,
  MUTED,
  PAGE_MARGIN,
  WARN,
  contentWidth,
  drawLogo,
  finishDocument,
  generatedText,
  hairline,
  openDocument,
  pdfMoney,
  type PdfLogo,
} from '@/lib/pdf/kit';
import { heading, roomLeft, table, type Column, type Row } from '@/lib/pdf/table';

/**
 * The downloadable report: a summary page first (headline figures against
 * the period before, a chart, where revenue came from, the top products and
 * expenses, and a few facts worth reading), then the detail, then, if asked
 * for, every day.
 *
 * It stays short whatever the range: the detail table is grouped by day up
 * to a month, by week up to six months and by month beyond (pdfGrouping),
 * products are the top fifteen plus one line for the rest, and day notes are
 * capped. Every day, every product and every note go in the appendix when
 * the person ticks "Include every day".
 */

export interface PdfContext {
  /** Whose report it is, how it writes money, and its clock. */
  business: Pick<
    BusinessSettings,
    'name' | 'shortName' | 'currency' | 'locale' | 'gramsPerOunce' | 'timezone'
  >;
  /** The business's logo, drawn at the top of the first page and small on the rest. */
  logo?: PdfLogo;
  generatedAt: Date;
  generatedBy: string;
  shopName: string;
  /** The business date the report was run on, so a later day is not "Not recorded". */
  today: string;
}

export interface ReportPdfInput {
  /** The range, grouped as the PDF groups it (pdfGrouping). */
  readonly report: Report;
  readonly breakdown: RangeBreakdown;
  /** The same number of days just before, when anything was recorded then. */
  readonly previous: Comparison | null;
  /** Stock counted up or down; valued only for someone who may see cost. */
  readonly adjustments: readonly AdjustmentByReason[];
  /** Adds the appendix: every day, every product, every note. */
  readonly includeDays: boolean;
}

/** Products listed in the detail before the rest are rolled into one line. */
export const TOP_PRODUCTS = 15;
/** Day notes listed in the detail; the rest go in the appendix. */
export const LISTED_NOTES = 12;

const MIX_COLOURS = [ACCENT, ACCENT_SOFT, '#2f4a3a', '#b9c8bc', GOLD, '#9a9d9f', '#6f8f78'];

const GROUPING_WORD: Record<Grouping, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
  quarter: 'quarter',
  year: 'year',
};

export function buildReportPdf(input: ReportPdfInput, context: PdfContext): Promise<Buffer> {
  const { report, breakdown, previous } = input;
  const money = (cents: number) => pdfMoney(cents, context.business);
  const name = businessName(context.business);
  const span = formatSpan(report.from, report.to);
  const { doc, finished } = openDocument({
    title: `${name} shop ${context.shopName} report ${report.from} to ${report.to}`,
    author: context.shopName,
    creator: `${name} dashboard`,
    createdAt: context.generatedAt,
  });
  const width = contentWidth(doc);
  const days = daysBetween(report.from, report.to);
  const counts = countDays(breakdown.days, context.today);
  const counter = counterColumns(report.lines);

  // --- Header ---------------------------------------------------------------
  const top = doc.y;
  const logoBox: [number, number] = [150, 50];
  const drewLogo = drawLogo(
    doc,
    context.logo,
    PAGE_MARGIN + width - logoBox[0],
    top,
    logoBox,
    'right',
  );
  const titleWidth = width - logoBox[0] - 16;
  if (!drewLogo) {
    // No logo to draw: the name stands in its place, in the title face.
    doc
      .font(FONT.display)
      .fontSize(15)
      .fillColor(INK)
      .text(name, PAGE_MARGIN + titleWidth + 16, top, { width: logoBox[0], align: 'right' });
  }
  doc
    .font(FONT.strong)
    .fontSize(7)
    .fillColor(ACCENT)
    .text(
      `${drewLogo ? `${name.toUpperCase()} · ` : ''}REVENUE REPORT · ${context.shopName.toUpperCase()}`,
      PAGE_MARGIN,
      top,
      {
        width: titleWidth,
        characterSpacing: 1,
      },
    );
  doc
    .font(FONT.display)
    .fontSize(24)
    .fillColor(INK)
    .text(span, PAGE_MARGIN, doc.y + 3, { width: titleWidth });
  const subline = [
    `${days} ${days === 1 ? 'day' : 'days'}`,
    `${breakdown.tradingDays} traded`,
    previous
      ? `compared with the ${days} ${days === 1 ? 'day' : 'days'} before (${formatSpan(previous.from, previous.to)})`
      : 'nothing recorded before it to compare with',
  ].join(' · ');
  doc
    .font(FONT.body)
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(subline, PAGE_MARGIN, doc.y + 2, { width: titleWidth });
  doc.y = Math.max(doc.y, top + (drewLogo ? logoBox[1] : 20)) + 12;

  // --- Headline figures -------------------------------------------------------
  const before = previous?.breakdown ?? null;
  kpiStrip(doc, width, [
    {
      label: 'Total revenue',
      value: money(breakdown.totalRevenueCents),
      accent: true,
      delta: change(breakdown.totalRevenueCents, before?.totalRevenueCents),
      beforeText: before ? money(before.totalRevenueCents) : null,
      fallback: `${breakdown.tradingDays} trading ${breakdown.tradingDays === 1 ? 'day' : 'days'}`,
    },
    {
      label: 'Expenses',
      value: money(breakdown.totalExpensesCents),
      delta: change(breakdown.totalExpensesCents, before?.totalExpensesCents),
      beforeText: before ? money(before.totalExpensesCents) : null,
      upIsBad: true,
      fallback:
        breakdown.expenseRatio === null
          ? 'no revenue'
          : `${Math.round(breakdown.expenseRatio * 100)}% of revenue`,
    },
    {
      label: 'Net',
      value: money(breakdown.netCents),
      delta: change(breakdown.netCents, before?.netCents),
      beforeText: before ? money(before.netCents) : null,
      fallback: 'revenue less expenses',
    },
    {
      label: 'Average counter day',
      value: money(breakdown.averageCounterDayCents),
      delta: change(breakdown.averageCounterDayCents, before?.averageCounterDayCents),
      beforeText: before ? money(before.averageCounterDayCents) : null,
      fallback: `median ${money(breakdown.medianCounterDayCents)}`,
    },
  ]);

  // --- Chart ----------------------------------------------------------------
  const word = GROUPING_WORD[report.grouping];
  if (report.periods.length > 1) {
    heading(
      doc,
      `Revenue by ${word}`,
      0,
      previous ? 'Bars this period · line the period before' : undefined,
    );
    revenueChart(doc, width, report, previous, money);
  }

  // --- Summary blocks, two to a row -------------------------------------------
  const streams: Stream[] = [
    ...counter.map((column) => ({
      name: report.lines.length > 0 ? column.header : 'Counter',
      cents: column.cents(report.totals),
      beforeCents: previous ? column.cents(previous.report.totals) : null,
    })),
    {
      name: 'Product sales',
      cents: report.totals.bulkRevenueCents,
      beforeCents: previous?.report.totals.bulkRevenueCents ?? null,
    },
    {
      name: 'Credit paid',
      cents: report.totals.deferredRevenueCents,
      beforeCents: previous?.report.totals.deferredRevenueCents ?? null,
    },
    {
      name: 'Loan interest',
      cents: report.totals.interestRevenueCents,
      beforeCents: previous?.report.totals.interestRevenueCents ?? null,
    },
  ];
  const categories = categoriesWithBefore(report.categories, previous?.report.categories ?? null);
  const taxCents = report.tax.reduce((sum, row) => sum + row.cents, 0);
  const facts = worthALook({
    streams,
    breakdown,
    previous,
    categories,
    products: report.products,
    notRecorded: counts.notRecorded,
    taxCents,
    money,
    days,
  });

  const half = (width - 18) / 2;
  const blocks: ((x: number, y: number) => number)[] = [
    (x, y) => revenueMix(doc, x, y, half, streams, breakdown, context.today, money),
    ...(report.products.length > 0
      ? [(x: number, y: number) => topProductsBlock(doc, x, y, half, report, money)]
      : []),
    ...(categories.length > 0
      ? [
          (x: number, y: number) =>
            expensesBlock(doc, x, y, half, categories, breakdown, previous, money),
        ]
      : []),
    ...(facts.length > 0 ? [(x: number, y: number) => factsBlock(doc, x, y, half, facts)] : []),
  ];
  for (let index = 0; index < blocks.length; index += 2) {
    const y = doc.y + 6;
    // A pair that would not fit goes to the next page together.
    if (roomLeft(doc) < 150) doc.addPage();
    const rowTop = doc.y === y - 6 ? y : doc.y;
    const left = blocks[index]!(PAGE_MARGIN, rowTop);
    const right = blocks[index + 1] ? blocks[index + 1]!(PAGE_MARGIN + half + 18, rowTop) : rowTop;
    doc.x = PAGE_MARGIN;
    doc.y = Math.max(left, right) + 8;
  }

  // --- Detail ---------------------------------------------------------------
  doc.addPage();
  periodTable(doc, width, input, context, counter, money);

  // Product sales by type, beside the day notes when there are both.
  const types = productTypes(report.products);
  const notes = report.grouping === 'day' ? [] : notableDays(breakdown.days, context.today);
  if (types.length > 1 || notes.length > 0) {
    doc.y += 10;
    if (roomLeft(doc) < 120) doc.addPage();
    const rowTop = doc.y;
    let left = rowTop;
    let right = rowTop;
    if (types.length > 1) left = typesBlock(doc, PAGE_MARGIN, rowTop, half, types, money);
    if (notes.length > 0) {
      right = notesBlock(
        doc,
        types.length > 1 ? PAGE_MARGIN + half + 18 : PAGE_MARGIN,
        rowTop,
        types.length > 1 ? half : width,
        notes,
        input.includeDays,
        counts.notRecorded,
      );
    }
    doc.x = PAGE_MARGIN;
    doc.y = Math.max(left, right) + 6;
  }

  if (report.products.length > 0) {
    const { top, rest, totalCents } = topProducts(report.products, TOP_PRODUCTS);
    doc.y += 10;
    heading(
      doc,
      rest.count > 0 ? `Product sales, top ${TOP_PRODUCTS}` : 'Product sales by product',
      70,
      rest.count > 0
        ? `${rest.count} more ${rest.count === 1 ? 'product' : 'products'}, ${money(rest.cents)} together${input.includeDays ? ', listed in the appendix' : ''}`
        : undefined,
    );
    table(
      doc,
      productColumns(width),
      [
        ...top.map(({ product, share }) => productRow(product, share, context, money)),
        ...(rest.count > 0
          ? [
              {
                cells: [
                  `${rest.count} more ${rest.count === 1 ? 'product' : 'products'}`,
                  '',
                  '',
                  '',
                  money(rest.cents),
                  shareText(totalCents === 0 ? 0 : rest.cents / totalCents),
                ],
                quiet: true,
              },
            ]
          : []),
      ],
      [
        `All ${report.products.length} ${report.products.length === 1 ? 'product' : 'products'}`,
        '',
        '',
        '',
        money(totalCents),
        '100%',
      ],
      { continued: 'Product sales, continued' },
    );
  }

  if (categories.length > 0) {
    doc.y += 10;
    heading(doc, 'Expenses by category', 70, previous ? 'Against the period before' : undefined);
    const columns: Column[] = [
      { label: 'Category', width: width * 0.4 },
      { label: 'Entries', width: width * 0.12, align: 'right' },
      { label: 'Amount', width: width * 0.18, align: 'right' },
      ...(previous
        ? [
            { label: 'Before', width: width * 0.18, align: 'right' } as Column,
            { label: 'Change', width: width * 0.12, align: 'right' } as Column,
          ]
        : [{ label: 'Share', width: width * 0.3, align: 'right' } as Column]),
    ];
    const total = breakdown.totalExpensesCents;
    table(
      doc,
      columns,
      categories.map((row) => [
        row.categoryName,
        String(row.entryCount),
        money(row.amountCents),
        ...(previous
          ? [money(row.beforeCents ?? 0), changeText(change(row.amountCents, row.beforeCents))]
          : [shareText(total === 0 ? 0 : row.amountCents / total)]),
      ]),
      [
        'Total',
        '',
        money(report.totals.expensesCents),
        ...(previous
          ? [
              money(previous.report.totals.expensesCents),
              changeText(change(report.totals.expensesCents, previous.report.totals.expensesCents)),
            ]
          : ['100%']),
      ],
      { continued: 'Expenses by category, continued' },
    );
  }

  if (report.tax.length > 0) {
    doc.y += 10;
    heading(doc, 'Sales tax collected (not revenue)', 60);
    table(
      doc,
      [
        { label: 'Tax', width: width * 0.5 },
        { label: 'Rate', width: width * 0.2, align: 'right' },
        { label: 'Collected', width: width * 0.3, align: 'right' },
      ],
      report.tax.map((row: TaxCollectedRow) => [row.name, `${row.percent}%`, money(row.cents)]),
      ['Total', '', money(taxCents)],
    );
  }

  if (input.adjustments.length > 0) {
    const valued = input.adjustments.some((row) => row.valueCents !== null);
    doc.y += 10;
    heading(doc, 'Stock counted up or down', 60);
    table(
      doc,
      [
        { label: 'Reason', width: width * (valued ? 0.5 : 0.7) },
        { label: 'Entries', width: width * 0.3, align: 'right' },
        ...(valued ? [{ label: 'At cost', width: width * 0.2, align: 'right' } as Column] : []),
      ],
      input.adjustments.map((row) => ({
        cells: [
          row.reason === 'unexplained' ? 'No reason given' : ADJUSTMENT_REASON_TEXT[row.reason],
          String(row.entries),
          ...(valued ? [row.valueCents === null ? '' : money(row.valueCents)] : []),
        ],
        remark:
          row.uncosted > 0 && valued
            ? `${row.uncosted} ${row.uncosted === 1 ? 'entry' : 'entries'} without a cost, not valued`
            : null,
      })),
    );
  }

  footnote(doc, width, report);

  // --- Appendix ---------------------------------------------------------------
  if (input.includeDays) {
    doc.addPage();
    heading(doc, 'Appendix: every day', 0, `${breakdown.days.length} days`);
    everyDay(doc, width, breakdown.days, context.today, money);

    const allNotes = notableDays(breakdown.days, context.today);
    if (allNotes.length > 0) {
      doc.y += 12;
      heading(doc, 'Every day note', 60);
      table(
        doc,
        [
          { label: 'Day', width: width * 0.22 },
          { label: 'Note', width: width * 0.78 },
        ],
        allNotes.map(({ businessDate, remark }) => ({
          cells: [formatDay(businessDate), ''],
          remark,
        })),
        undefined,
        { continued: 'Every day note, continued' },
      );
    }

    if (report.products.length > TOP_PRODUCTS) {
      const { top, totalCents } = topProducts(report.products, report.products.length);
      doc.y += 12;
      heading(doc, 'Every product sold', 60);
      table(
        doc,
        productColumns(width),
        top.map(({ product, share }) => productRow(product, share, context, money)),
        ['Total', '', '', '', money(totalCents), '100%'],
        { continued: 'Every product sold, continued' },
      );
    }
  }

  finishDocument(doc, {
    running: `${name} · ${context.shopName} · Revenue report, ${span}`,
    footer: `${name} · ${context.shopName} · ${generatedText(context.generatedAt, context.generatedBy, context.business)}`,
    logo: context.logo,
  });
  return finished;
}

// --- Pieces ------------------------------------------------------------------

interface Kpi {
  label: string;
  value: string;
  accent?: boolean;
  delta: number | null;
  beforeText: string | null;
  /** For expenses: a rise is drawn as a warning, not as good news. */
  upIsBad?: boolean;
  /** What to say under the figure when there is nothing to compare with. */
  fallback: string;
}

function kpiStrip(doc: PDFKit.PDFDocument, width: number, kpis: Kpi[]): void {
  const top = doc.y;
  const height = 54;
  doc.save();
  doc.roundedRect(PAGE_MARGIN, top, width, height, 5).fillAndStroke('#fcfbf7', LINE);
  doc.restore();
  const cell = width / kpis.length;
  kpis.forEach((kpi, index) => {
    const x = PAGE_MARGIN + cell * index;
    if (index > 0) {
      doc
        .strokeColor(LINE)
        .lineWidth(0.6)
        .moveTo(x, top)
        .lineTo(x, top + height)
        .stroke();
    }
    const inner = cell - 20;
    doc
      .font(FONT.strong)
      .fontSize(6.3)
      .fillColor(MUTED)
      .text(kpi.label.toUpperCase(), x + 10, top + 9, {
        width: inner,
        characterSpacing: 0.7,
        lineBreak: false,
      });
    // Shrunk to fit, so a seven-figure total never wraps.
    let size = 14.5;
    doc.font(FONT.strong);
    while (size > 9 && doc.fontSize(size).widthOfString(kpi.value, FIGURES) > inner) size -= 0.5;
    doc
      .fontSize(size)
      .fillColor(kpi.accent ? ACCENT : INK)
      .text(kpi.value, x + 10, top + 19, { width: inner, lineBreak: false, ...FIGURES });
    const lineY = top + 39;
    if (kpi.delta !== null && kpi.beforeText !== null) {
      const up = kpi.delta >= 0;
      const good = kpi.upIsBad ? !up : up;
      const arrow = `${up ? '▲' : '▼'} ${percentText(kpi.delta)}`;
      doc
        .font(FONT.strong)
        .fontSize(6.8)
        .fillColor(good ? GOOD : WARN);
      const arrowWidth = doc.widthOfString(arrow);
      doc.text(arrow, x + 10, lineY, { lineBreak: false });
      doc
        .font(FONT.body)
        .fillColor(MUTED)
        .text(` vs ${kpi.beforeText}`, x + 10 + arrowWidth, lineY, {
          width: inner - arrowWidth,
          lineBreak: false,
          ellipsis: true,
          ...FIGURES,
        });
    } else {
      doc
        .font(FONT.body)
        .fontSize(6.8)
        .fillColor(MUTED)
        .text(kpi.fallback, x + 10, lineY, { width: inner, lineBreak: false, ellipsis: true });
    }
  });
  doc.x = PAGE_MARGIN;
  doc.y = top + height + 16;
}

/** "1.2k", "$12k" style axis numbers, from cents. */
function axisMoney(cents: number, money: (cents: number) => string): string {
  const whole = cents / 100;
  if (Math.abs(whole) >= 1000) {
    // The currency's own sign, from how it writes a whole amount.
    const sign = money(0).replace(/[\d.,\s ]/g, '');
    const thousands = whole / 1000;
    const text = Number.isInteger(thousands) ? String(thousands) : thousands.toFixed(1);
    return sign.length <= 3 ? `${sign}${text}k` : `${text}k`;
  }
  return String(Math.round(whole));
}

/** A tidy top for the axis: 1, 2, 2.5 or 5 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

function revenueChart(
  doc: PDFKit.PDFDocument,
  width: number,
  report: Report,
  previous: Comparison | null,
  money: (cents: number) => string,
): void {
  const top = doc.y + 2;
  const height = 120;
  const axisWidth = 34;
  const plotLeft = PAGE_MARGIN + axisWidth;
  const plotWidth = width - axisWidth;
  const plotBottom = top + height - 16;
  const plotHeight = plotBottom - top - 4;
  const now = report.periods.map((period) => period.totalRevenueCents);
  const before =
    previous && previous.report.periods.length > 0
      ? previous.report.periods.map((period) => period.totalRevenueCents)
      : null;
  const max = niceMax(Math.max(1, ...now, ...(before ?? [])));
  const y = (cents: number) => plotBottom - (Math.max(0, cents) / max) * plotHeight;

  // Gridlines and the axis.
  doc.font(FONT.body).fontSize(6.5).fillColor(MUTED);
  for (let step = 0; step <= 4; step++) {
    const value = (max / 4) * step;
    const lineY = y(value);
    hairline(doc, plotLeft, lineY, plotWidth, step === 0 ? LINE : FAINT, 0.5);
    doc.text(axisMoney(value, money), PAGE_MARGIN, lineY - 3.5, {
      width: axisWidth - 6,
      align: 'right',
      lineBreak: false,
    });
  }

  const count = now.length;
  const slot = plotWidth / count;
  const barWidth = Math.max(2, Math.min(30, slot * 0.62));
  const labelEvery = Math.ceil(count / 13);
  now.forEach((cents, index) => {
    const x = plotLeft + slot * index + (slot - barWidth) / 2;
    const period = report.periods[index]!;
    if (cents > 0) {
      doc.save();
      doc
        .roundedRect(x, y(cents), barWidth, plotBottom - y(cents), Math.min(2, barWidth / 3))
        .fill(period.isPartial ? ACCENT_SOFT : ACCENT);
      doc.restore();
    }
    if (index % labelEvery === 0) {
      doc
        .font(FONT.body)
        .fontSize(6.3)
        .fillColor(MUTED)
        .text(axisLabel(period.bucketStart, report.grouping), x - slot, plotBottom + 4, {
          width: barWidth + slot * 2,
          align: 'center',
          lineBreak: false,
        });
    }
  });

  // The period before, as a line over the same slots.
  if (before) {
    const points = before
      .slice(0, count)
      .map((cents, index) => [plotLeft + slot * index + slot / 2, y(cents)] as const);
    if (points.length > 1) {
      doc.save();
      doc.strokeColor(GOLD).lineWidth(1.4).lineJoin('round');
      doc.moveTo(points[0]![0], points[0]![1]);
      for (const [px, py] of points.slice(1)) doc.lineTo(px, py);
      doc.stroke();
      doc.restore();
    }
  }
  doc.x = PAGE_MARGIN;
  doc.y = top + height + 8;
}

/** A block's title with a rule above it, as the ledger draws a section. */
function blockTitle(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  title: string,
  note?: string,
): number {
  doc
    .strokeColor(INK)
    .lineWidth(1.1)
    .moveTo(x, y)
    .lineTo(x + width, y)
    .stroke();
  doc
    .font(FONT.strong)
    .fontSize(9.5)
    .fillColor(INK)
    .text(title, x, y + 6, { width: note ? width * 0.6 : width, lineBreak: false });
  if (note) {
    doc
      .font(FONT.body)
      .fontSize(7)
      .fillColor(MUTED)
      .text(note, x + width * 0.6, y + 8, { width: width * 0.4, align: 'right', lineBreak: false });
  }
  return y + 22;
}

/** Label on the left, value on the right, a faint rule beneath. */
function pairs(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  rows: [string, string][],
): number {
  let at = y;
  for (const [label, value] of rows) {
    doc
      .font(FONT.body)
      .fontSize(8.2)
      .fillColor(MUTED)
      .text(label, x, at, {
        width: width * 0.42,
        lineBreak: false,
      });
    doc.fillColor(INK).text(value, x + width * 0.42, at, {
      width: width * 0.58,
      align: 'right',
      lineBreak: false,
      ellipsis: true,
      ...FIGURES,
    });
    at += 13.5;
    hairline(doc, x, at - 3.5, width, '#f0efea', 0.5);
  }
  return at;
}

function revenueMix(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  streams: readonly Stream[],
  breakdown: RangeBreakdown,
  today: string,
  money: (cents: number) => string,
): number {
  let at = blockTitle(doc, x, y, width, 'Where revenue came from');
  const shown = streams.filter((stream) => stream.cents > 0);
  const total = shown.reduce((sum, stream) => sum + stream.cents, 0);
  if (total > 0) {
    let segmentX = x;
    doc.save();
    doc.roundedRect(x, at, width, 10, 3).clip();
    shown.forEach((stream, index) => {
      const segment = (stream.cents / total) * width;
      doc.rect(segmentX, at, segment, 10).fill(MIX_COLOURS[index % MIX_COLOURS.length]!);
      segmentX += segment;
    });
    doc.restore();
    at += 16;
    // The legend, wrapping as it needs to.
    let legendX = x;
    doc.font(FONT.body).fontSize(7);
    shown.forEach((stream, index) => {
      const text = `${stream.name} ${Math.round((stream.cents / total) * 100)}%`;
      const itemWidth = doc.widthOfString(text) + 18;
      if (legendX + itemWidth > x + width) {
        legendX = x;
        at += 11;
      }
      doc.save();
      doc.roundedRect(legendX, at + 1.2, 6, 6, 1.5).fill(MIX_COLOURS[index % MIX_COLOURS.length]!);
      doc.restore();
      doc.fillColor(MUTED).text(text, legendX + 9, at, { lineBreak: false });
      legendX += itemWidth;
    });
    at += 17;
  }

  const counterDay = (day: DaySummaryPoint | null) =>
    day ? `${formatShortDay(day.businessDate)} · ${money(day.counterCents)}` : '—';
  const weekday = busiestWeekday(breakdown.days);
  const closed = closedDays(breakdown.days, today);
  const counts = countDays(breakdown.days, today);
  const rows: [string, string][] = [
    ['Best counter day', counterDay(breakdown.bestCounterDay)],
    ['Weakest counter day', counterDay(breakdown.weakestCounterDay)],
    ...(weekday
      ? [
          ['Busiest weekday', `${weekday.name} · avg ${money(weekday.averageCents)}`] as [
            string,
            string,
          ],
        ]
      : []),
    [
      'Closed',
      closed.total === 0
        ? 'None'
        : `${closed.total} ${closed.total === 1 ? 'day' : 'days'}${closed.weekday ? ` (${closed.onWeekday} ${closed.weekday}s)` : ''}`,
    ],
    ...(counts.noSales > 0 ? [['No sales', `${counts.noSales} days`] as [string, string]] : []),
    [
      'Days not recorded',
      counts.notRecorded === 0
        ? 'None'
        : `${counts.notRecorded} ${counts.notRecorded === 1 ? 'day' : 'days'}`,
    ],
  ];
  return pairs(doc, x, at, width, rows);
}

function topProductsBlock(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  report: Report,
  money: (cents: number) => string,
): number {
  const { top } = topProducts(report.products, 6);
  let at = blockTitle(doc, x, y, width, 'Top products', `of ${report.products.length} sold`);
  for (const { product } of top) {
    const label = `${product.brandName} ${product.varietyName}`;
    doc.font(FONT.body).fontSize(8.2).fillColor(INK);
    const labelWidth = Math.min(doc.widthOfString(label), width * 0.62);
    doc.text(label, x, at, { width: width * 0.62, lineBreak: false, ellipsis: true });
    if (labelWidth < width * 0.58) {
      doc.fillColor(MUTED).text(` ${product.typeName}`, x + labelWidth, at, {
        width: width * 0.62 - labelWidth,
        lineBreak: false,
        ellipsis: true,
      });
    }
    doc.fillColor(INK).text(money(product.amountCents), x + width * 0.62, at, {
      width: width * 0.38,
      align: 'right',
      lineBreak: false,
      ...FIGURES,
    });
    at += 13.5;
    hairline(doc, x, at - 3.5, width, '#f0efea', 0.5);
  }
  return at;
}

function expensesBlock(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  categories: ReturnType<typeof categoriesWithBefore>,
  breakdown: RangeBreakdown,
  previous: Comparison | null,
  money: (cents: number) => string,
): number {
  let at = blockTitle(
    doc,
    x,
    y,
    width,
    'Expenses by category',
    previous ? 'vs period before' : undefined,
  );
  const shown = categories.length > 7 ? categories.slice(0, 6) : categories;
  const restCents = categories.slice(shown.length).reduce((sum, row) => sum + row.amountCents, 0);
  const largest = Math.max(1, ...categories.map((row) => row.amountCents));
  const rows = [
    ...shown.map((row) => ({
      name: row.categoryName,
      cents: row.amountCents,
      delta: change(row.amountCents, row.beforeCents),
    })),
    ...(restCents > 0 || categories.length > shown.length
      ? [{ name: `${categories.length - shown.length} more`, cents: restCents, delta: null }]
      : []),
  ];
  const labelWidth = width * 0.36;
  const barWidth = width * 0.22;
  for (const row of rows) {
    doc
      .font(FONT.body)
      .fontSize(8.2)
      .fillColor(INK)
      .text(row.name, x, at, {
        width: labelWidth - 6,
        lineBreak: false,
        ellipsis: true,
      });
    doc.save();
    doc.roundedRect(x + labelWidth, at + 2.5, barWidth, 4, 2).fill(ACCENT_WASH);
    doc
      .roundedRect(x + labelWidth, at + 2.5, Math.max(2, (row.cents / largest) * barWidth), 4, 2)
      .fill(ACCENT);
    doc.restore();
    doc.fillColor(INK).text(money(row.cents), x + labelWidth + barWidth, at, {
      width: width * (previous ? 0.28 : 0.42),
      align: 'right',
      lineBreak: false,
      ...FIGURES,
    });
    if (previous) {
      doc
        .fontSize(7)
        .fillColor(row.delta !== null && row.delta > 0 ? WARN : MUTED)
        .text(row.delta === null ? '' : changeText(row.delta), x + width * 0.86, at + 1, {
          width: width * 0.14,
          align: 'right',
          lineBreak: false,
          ...FIGURES,
        });
    }
    at += 13.5;
    hairline(doc, x, at - 3.5, width, '#f0efea', 0.5);
  }
  doc.font(FONT.strong).fontSize(8.2).fillColor(INK).text('Total', x, at, { lineBreak: false });
  doc.text(money(breakdown.totalExpensesCents), x + labelWidth + barWidth, at, {
    width: width * (previous ? 0.28 : 0.42),
    align: 'right',
    lineBreak: false,
    ...FIGURES,
  });
  return at + 14;
}

function factsBlock(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  facts: string[],
): number {
  const at = blockTitle(doc, x, y, width, 'Worth a look');
  doc.font(FONT.body).fontSize(8);
  const textWidth = width - 22;
  const heights = facts.map((fact) => doc.heightOfString(fact, { width: textWidth }) + 4);
  const boxHeight = heights.reduce((sum, h) => sum + h, 0) + 12;
  doc.save();
  doc.roundedRect(x, at, width, boxHeight, 4).fill(ACCENT_WASH);
  doc.restore();
  let line = at + 7;
  facts.forEach((fact, index) => {
    doc.save();
    doc.circle(x + 10, line + 4.2, 1.6).fill(ACCENT);
    doc.restore();
    doc.fillColor(INK).text(fact, x + 17, line, { width: textWidth });
    line += heights[index]!;
  });
  return at + boxHeight + 4;
}

function periodTable(
  doc: PDFKit.PDFDocument,
  width: number,
  input: ReportPdfInput,
  context: PdfContext,
  counter: ReturnType<typeof counterColumns>,
  money: (cents: number) => string,
): void {
  const { report, breakdown } = input;
  const hasInterest = report.totals.interestRevenueCents !== 0;
  const revenueFigures = counter.length + 3 + (hasInterest ? 1 : 0);
  // Expenses and net beside revenue while the row has room for them.
  const withNet = revenueFigures + 2 <= 8;
  const figures = revenueFigures + (withNet ? 2 : 0);
  const periodWidth = width * (report.grouping === 'week' ? 0.24 : 0.2);
  const figureWidth = (width - periodWidth) / figures;
  const word = GROUPING_WORD[report.grouping];
  const days = daysBetween(report.from, report.to);
  heading(
    doc,
    `Revenue by ${word}`,
    0,
    report.grouping === 'day'
      ? undefined
      : `${report.periods.length} ${word}s${days > 31 ? (input.includeDays ? ' · every day is in the appendix' : ' · tick “Include every day” for each day') : ''}`,
  );
  const columns: Column[] = [
    {
      label: report.grouping === 'day' ? 'Day' : word[0]!.toUpperCase() + word.slice(1),
      width: periodWidth,
    },
    ...counter.map((column): Column => ({
      label: report.lines.length > 0 ? column.header : 'Counter',
      width: figureWidth,
      align: 'right',
    })),
    { label: 'Product sales', width: figureWidth, align: 'right' },
    { label: 'Credit', width: figureWidth, align: 'right' },
    ...(hasInterest ? [{ label: 'Interest', width: figureWidth, align: 'right' } as Column] : []),
    { label: 'Revenue', width: figureWidth, align: 'right' },
    ...(withNet
      ? [
          { label: 'Expenses', width: figureWidth, align: 'right' } as Column,
          { label: 'Net', width: figureWidth, align: 'right' } as Column,
        ]
      : []),
  ];
  const daysByDate = new Map(breakdown.days.map((day) => [day.businessDate, day]));
  table(
    doc,
    columns,
    report.periods.map((period): Row => {
      const label =
        report.grouping === 'day'
          ? formatShortDay(period.bucketStart)
          : periodName(period, report.grouping);
      const cells = [
        period.isPartial ? `${label} (part)` : label,
        ...counter.map((column) => money(column.cents(period))),
        money(period.bulkRevenueCents),
        money(period.deferredRevenueCents),
        ...(hasInterest ? [money(period.interestRevenueCents)] : []),
        money(period.totalRevenueCents),
        ...(withNet ? [money(period.expensesCents), money(period.netCents)] : []),
      ];
      // A day row carries its own status and note.
      const day = report.grouping === 'day' ? daysByDate.get(period.bucketStart) : undefined;
      if (!day) return { cells };
      const status = dayStatus(day, context.today);
      return {
        cells,
        remark: dayRemark(day, context.today),
        quiet: status !== 'traded' && status !== 'upcoming',
      };
    }),
    [
      'Total',
      ...counter.map((column) => money(column.cents(report.totals))),
      money(report.totals.bulkRevenueCents),
      money(report.totals.deferredRevenueCents),
      ...(hasInterest ? [money(report.totals.interestRevenueCents)] : []),
      money(report.totals.totalRevenueCents),
      ...(withNet ? [money(report.totals.expensesCents), money(report.totals.netCents)] : []),
    ],
    { continued: `Revenue by ${word}, continued`, size: 8.2 },
  );
}

function typesBlock(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  types: ReturnType<typeof productTypes>,
  money: (cents: number) => string,
): number {
  let at = blockTitle(doc, x, y, width, 'Product sales by type');
  const shown = types.slice(0, 8);
  const largest = Math.max(1, ...shown.map((row) => row.cents));
  for (const row of shown) {
    doc
      .font(FONT.body)
      .fontSize(8.2)
      .fillColor(INK)
      .text(row.typeName, x, at, {
        width: width * 0.34,
        lineBreak: false,
        ellipsis: true,
      });
    doc.fillColor(MUTED).text(String(row.products), x + width * 0.34, at, {
      width: width * 0.1,
      align: 'right',
      lineBreak: false,
    });
    doc.fillColor(INK).text(money(row.cents), x + width * 0.44, at, {
      width: width * 0.24,
      align: 'right',
      lineBreak: false,
      ...FIGURES,
    });
    doc.save();
    doc.roundedRect(x + width * 0.72, at + 2.5, width * 0.28, 4, 2).fill(ACCENT_WASH);
    doc
      .roundedRect(
        x + width * 0.72,
        at + 2.5,
        Math.max(2, (row.cents / largest) * width * 0.28),
        4,
        2,
      )
      .fill(ACCENT);
    doc.restore();
    at += 13.5;
    hairline(doc, x, at - 3.5, width, '#f0efea', 0.5);
  }
  if (types.length > shown.length) {
    doc
      .font(FONT.body)
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(`${types.length - shown.length} more types`, x, at);
    at += 12;
  }
  return at;
}

function notesBlock(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  notes: { businessDate: string; remark: string }[],
  includeDays: boolean,
  notRecorded: number,
): number {
  let at = blockTitle(doc, x, y, width, 'Day notes', 'noted and unrecorded days');
  const shown = notes.slice(0, LISTED_NOTES);
  for (const { businessDate, remark } of shown) {
    doc.font(FONT.body).fontSize(8);
    const height = Math.max(doc.heightOfString(remark, { width: width * 0.7 }), 10) + 3.5;
    doc
      .fillColor(MUTED)
      .text(formatShortDay(businessDate), x, at, { width: width * 0.3, lineBreak: false });
    doc.fillColor(INK).text(remark, x + width * 0.3, at, { width: width * 0.7 });
    at += height;
  }
  const more = notes.length - shown.length;
  const unlisted = notRecorded > 31;
  if (more > 0 || unlisted) {
    const text = [
      more > 0
        ? `${more} more ${more === 1 ? 'note' : 'notes'}${includeDays ? ' in the appendix' : '; tick “Include every day” to list them'}.`
        : null,
      unlisted ? `${notRecorded} days have nothing recorded, too many to list.` : null,
    ]
      .filter(Boolean)
      .join(' ');
    doc
      .font(FONT.italic)
      .fontSize(7.3)
      .fillColor(MUTED)
      .text(text, x, at + 2, { width });
    at = doc.y + 2;
  }
  return at;
}

function productColumns(width: number): Column[] {
  return [
    { label: 'Type', width: width * 0.15 },
    { label: 'Brand', width: width * 0.19 },
    { label: 'Product', width: width * 0.24 },
    { label: 'Sold', width: width * 0.16, align: 'right' },
    { label: 'Revenue', width: width * 0.16, align: 'right' },
    { label: 'Share', width: width * 0.1, align: 'right' },
  ];
}

function productRow(
  product: Report['products'][number],
  share: number,
  context: PdfContext,
  money: (cents: number) => string,
): Row {
  return {
    cells: [
      product.typeName,
      product.brandName,
      product.varietyName,
      amountText(product.amount, product, context.business),
      money(product.amountCents),
      shareText(share),
    ],
  };
}

function shareText(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

function changeText(delta: number | null): string {
  if (delta === null) return '—';
  return `${delta >= 0 ? '+' : '−'}${percentText(delta)}`;
}

/**
 * Every day in two columns, so ninety days fit one page: counter, the other
 * streams together, and the day's revenue. A day that did not trade says
 * what it was instead.
 */
function everyDay(
  doc: PDFKit.PDFDocument,
  width: number,
  days: readonly DaySummaryPoint[],
  today: string,
  money: (cents: number) => string,
): void {
  const gap = 18;
  const columnWidth = (width - gap) / 2;
  const rowHeight = 11.6;
  const widths = [0.34, 0.22, 0.2, 0.24].map((share) => share * columnWidth);
  const labels = ['Day', 'Counter', 'Other', 'Revenue'];

  let column = 0;
  let top = doc.y;
  let y = top;
  let leftBottom = top;

  const drawHeader = (x: number) => {
    let cx = x;
    doc.font(FONT.strong).fontSize(6.5).fillColor(MUTED);
    labels.forEach((label, index) => {
      doc.text(label.toUpperCase(), cx, top, {
        width: widths[index]! - (index > 0 ? 0 : 4),
        align: index > 0 ? 'right' : 'left',
        characterSpacing: 0.5,
        lineBreak: false,
      });
      cx += widths[index]!;
    });
    hairline(doc, x, top + 10, columnWidth);
    return top + 14;
  };

  y = drawHeader(PAGE_MARGIN);
  for (const day of days) {
    if (y + rowHeight > doc.page.height - doc.page.margins.bottom) {
      if (column === 0) {
        column = 1;
        leftBottom = y;
      } else {
        doc.addPage();
        column = 0;
        top = doc.y;
      }
      y = drawHeader(PAGE_MARGIN + column * (columnWidth + gap));
    }
    const x = PAGE_MARGIN + column * (columnWidth + gap);
    const status = dayStatus(day, today);
    const quiet = status !== 'traded' && status !== 'upcoming';
    doc
      .font(FONT.body)
      .fontSize(7.6)
      .fillColor(quiet ? MUTED : INK);
    doc.text(formatShortDay(day.businessDate), x, y, { width: widths[0]!, lineBreak: false });
    if (quiet) {
      doc.text(STATUS_LABEL[status], x + widths[0]!, y, {
        width: columnWidth - widths[0]!,
        align: 'right',
        lineBreak: false,
      });
    } else {
      const other = day.revenueCents - day.counterCents;
      const cells = [money(day.counterCents), money(other), money(day.revenueCents)];
      let cx = x + widths[0]!;
      cells.forEach((cell, index) => {
        doc.text(cell, cx, y, {
          width: widths[index + 1]!,
          align: 'right',
          lineBreak: false,
          ...FIGURES,
        });
        cx += widths[index + 1]!;
      });
    }
    y += rowHeight;
    hairline(doc, x, y - 2.8, columnWidth, '#f0efea', 0.4);
  }
  doc.x = PAGE_MARGIN;
  doc.y = column === 0 ? y : Math.max(y, leftBottom);
}

function footnote(doc: PDFKit.PDFDocument, width: number, report: Report): void {
  doc.x = PAGE_MARGIN;
  doc.moveDown(1.2);
  const text =
    'Counter revenue, product sales and credit payments received are separate, additive streams. ' +
    (report.lines.length > 0
      ? `${listInWords(report.lines.map((line) => line.name))} are this shop's counter revenue, counted separately at close. `
      : '') +
    'Credit is counted on the day payment arrived, not the day the goods left. Voided entries are excluded. ' +
    'Averages, the median and the best and weakest days are counter revenue only, over days the counter took money. ' +
    'Closed means a counter entry of zero was recorded; not recorded means nothing at all was entered for the day. ' +
    'The period before is the same number of days immediately before this range.';
  doc.font(FONT.body).fontSize(6.8);
  if (roomLeft(doc) < doc.heightOfString(text, { width }) + 4) doc.addPage();
  doc.fillColor(MUTED).text(text, PAGE_MARGIN, doc.y, { width, lineGap: 1 });
}

/** "A", "A and B", "A, B and C". */
function listInWords(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
