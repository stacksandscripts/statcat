import { businessName } from '@/lib/branding';
import {
  ACCENT,
  FIGURES,
  FONT,
  INK,
  LINE,
  MUTED,
  PAGE_MARGIN,
  contentWidth,
  drawLogo,
  finishDocument,
  generatedText,
  hairline,
  openDocument,
  pdfMoney,
} from '@/lib/pdf/kit';
import { roomLeft } from '@/lib/pdf/table';
import { addDays, daysBetween } from './range';
import { formatDay, formatSpan } from './days';
import { change, percentText } from './pdf-summary';
import {
  CREDIT_SALES_LABEL,
  MONEY_IN_LINE_LABELS,
  TIMING_NOTE,
  entriesLabel,
  stockNote,
  type ExpenseLine,
  type ProfitAndLoss,
} from './profit';
import { NOT_COSTS, NOT_COSTS_NOTE, PAID_IN, PAID_IN_NOTE, REFUND_NOTE } from './profit-business';
import type { PdfContext } from './pdf';

/**
 * Profit and loss as a PDF, for the owner and their accountant: revenue,
 * the cost of the goods sold worked out from stock, gross profit, the
 * running costs and net profit, each beside the same number of days just
 * before when anything was recorded then. Drawn with the same kit as the
 * report, so the two read as a set.
 */
export function buildProfitPdf(
  pl: ProfitAndLoss,
  previous: ProfitAndLoss | null,
  context: Omit<PdfContext, 'today'>,
): Promise<Buffer> {
  const money = (cents: number) => pdfMoney(cents, context.business);
  const name = businessName(context.business);
  const span = formatSpan(pl.from, pl.to);
  const { doc, finished } = openDocument({
    title: `${name} shop ${context.shopName} profit and loss ${pl.from} to ${pl.to}`,
    author: context.shopName,
    creator: `${name} dashboard`,
    createdAt: context.generatedAt,
  });
  const width = contentWidth(doc);
  const days = daysBetween(pl.from, pl.to);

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
      `${drewLogo ? `${name.toUpperCase()} · ` : ''}PROFIT AND LOSS · ${context.shopName.toUpperCase()}`,
      PAGE_MARGIN,
      top,
      { width: titleWidth, characterSpacing: 1 },
    );
  doc
    .font(FONT.display)
    .fontSize(24)
    .fillColor(INK)
    .text(span, PAGE_MARGIN, doc.y + 3, { width: titleWidth });
  doc
    .font(FONT.body)
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(
      [
        `${days} ${days === 1 ? 'day' : 'days'}`,
        previous
          ? `beside the ${days} ${days === 1 ? 'day' : 'days'} before (${formatSpan(previous.from, previous.to)})`
          : 'nothing recorded before it to compare with',
        'for the owner only',
      ].join(' · '),
      PAGE_MARGIN,
      doc.y + 2,
      { width: titleWidth },
    );
  doc.y = Math.max(doc.y, top + (drewLogo ? logoBox[1] : 20)) + 14;

  // --- Headline figures -------------------------------------------------------
  const margin = (value: number | null) =>
    value === null ? null : `${(value * 100).toFixed(1)}% of revenue`;
  const tiles: [string, number, number | null, string | null][] = [
    ['Revenue', pl.revenueCents, previous?.revenueCents ?? null, null],
    [
      'Gross profit',
      pl.grossProfitCents,
      previous?.grossProfitCents ?? null,
      margin(pl.grossMargin),
    ],
    ['Net profit', pl.netProfitCents, previous?.netProfitCents ?? null, null],
  ];
  const tileWidth = width / tiles.length;
  const tileTop = doc.y;
  doc.save();
  doc.roundedRect(PAGE_MARGIN, tileTop, width, 54, 5).fillAndStroke('#fcfbf7', LINE);
  doc.restore();
  tiles.forEach(([label, cents, before, note], index) => {
    const x = PAGE_MARGIN + tileWidth * index;
    if (index > 0) {
      doc
        .strokeColor(LINE)
        .lineWidth(0.6)
        .moveTo(x, tileTop)
        .lineTo(x, tileTop + 54)
        .stroke();
    }
    doc
      .font(FONT.strong)
      .fontSize(6.3)
      .fillColor(MUTED)
      .text(label.toUpperCase(), x + 10, tileTop + 9, {
        width: tileWidth - 20,
        characterSpacing: 0.7,
      });
    doc
      .font(FONT.strong)
      .fontSize(15)
      .fillColor(index === tiles.length - 1 ? ACCENT : INK)
      .text(money(cents), x + 10, tileTop + 19, {
        width: tileWidth - 20,
        lineBreak: false,
        ...FIGURES,
      });
    const delta = change(cents, before);
    const sub =
      delta !== null && before !== null
        ? `${delta >= 0 ? '▲' : '▼'} ${percentText(delta)} vs ${money(before)}`
        : (note ?? '');
    doc
      .font(FONT.body)
      .fontSize(6.8)
      .fillColor(MUTED)
      .text(sub, x + 10, tileTop + 39, { width: tileWidth - 20, lineBreak: false, ...FIGURES });
  });
  doc.y = tileTop + 54 + 18;

  // --- Statement --------------------------------------------------------------
  const labelWidth = width * (previous ? 0.46 : 0.7);
  const figureWidth = previous ? (width - labelWidth) / 3 : width - labelWidth;
  const header = () => {
    const y = doc.y;
    doc.font(FONT.strong).fontSize(6.8).fillColor(MUTED);
    const heads = previous ? ['This period', 'Period before', 'Change'] : ['Amount'];
    heads.forEach((head, index) => {
      doc.text(head.toUpperCase(), PAGE_MARGIN + labelWidth + figureWidth * index, y, {
        width: figureWidth,
        align: 'right',
        characterSpacing: 0.5,
      });
    });
    hairline(doc, PAGE_MARGIN, y + 12, width);
    doc.y = y + 17;
  };

  type Kind = 'line' | 'section' | 'total' | 'result';
  const row = (
    label: string,
    cents: number | null,
    before: number | null,
    kind: Kind = 'line',
    sub?: string,
  ) => {
    const height = kind === 'section' ? 20 : kind === 'result' ? 20 : 14.5;
    if (roomLeft(doc) < height + 4) {
      doc.addPage();
      header();
    }
    const y = doc.y + (kind === 'section' ? 6 : 0);
    if (kind === 'result') {
      doc.save();
      doc.rect(PAGE_MARGIN, y - 3, width, 17).fill('#eef1ec');
      doc.restore();
    }
    if (kind === 'total')
      hairline(doc, PAGE_MARGIN + labelWidth, y - 2, width - labelWidth, LINE, 0.8);
    const strong = kind !== 'line';
    doc
      .font(strong ? FONT.strong : FONT.body)
      .fontSize(kind === 'section' ? 7 : 8.8)
      .fillColor(kind === 'section' ? ACCENT : INK);
    const shown = kind === 'section' ? label.toUpperCase() : label;
    doc.text(shown, PAGE_MARGIN + (kind === 'line' ? 8 : 0), y, {
      width: labelWidth - 12,
      lineBreak: false,
      ellipsis: true,
      characterSpacing: kind === 'section' ? 0.8 : 0,
    });
    if (sub) {
      const labelEnd = PAGE_MARGIN + 8 + doc.widthOfString(shown) + 6;
      doc
        .font(FONT.body)
        .fontSize(7)
        .fillColor(MUTED)
        .text(sub, labelEnd, y + 1.5, {
          width: PAGE_MARGIN + labelWidth - labelEnd,
          lineBreak: false,
          ellipsis: true,
        });
    }
    if (cents !== null) {
      const cells = previous
        ? [money(cents), before === null ? '—' : money(before), changeText(change(cents, before))]
        : [money(cents)];
      cells.forEach((cell, index) => {
        doc
          .font(strong ? FONT.strong : FONT.body)
          .fontSize(index === 2 ? 7.5 : 8.8)
          .fillColor(index === 2 ? MUTED : INK)
          .text(cell, PAGE_MARGIN + labelWidth + figureWidth * index, y + (index === 2 ? 1 : 0), {
            width: figureWidth,
            align: 'right',
            lineBreak: false,
            ...FIGURES,
          });
      });
    }
    doc.y = y + height;
    if (kind === 'line') hairline(doc, PAGE_MARGIN, doc.y - 3.5, width, '#f0efea', 0.5);
  };

  const beforeLine = (lines: readonly ExpenseLine[] | undefined, categoryName: string) =>
    lines ? (lines.find((line) => line.categoryName === categoryName)?.amountCents ?? 0) : null;
  const refunded = [...pl.purchases, ...pl.expenses, ...pl.notCosts].some(
    (line) => line.refundCents,
  );

  header();
  row('Revenue', null, null, 'section');
  row('Counter sales', pl.counterCents, previous?.counterCents ?? null);
  row('Product sales', pl.productSalesCents, previous?.productSalesCents ?? null);
  row(CREDIT_SALES_LABEL, pl.creditCents, previous?.creditCents ?? null);
  if (pl.otherIncomeCents !== 0 || (previous && previous.otherIncomeCents !== 0)) {
    row('Other income', pl.otherIncomeCents, previous?.otherIncomeCents ?? null);
  }
  row('Total revenue', pl.revenueCents, previous?.revenueCents ?? null, 'total');

  row('Cost of goods sold', null, null, 'section');
  row(
    `Stock at cost, end of ${formatDay(addDays(pl.from, -1))}`,
    pl.openingStock.cents,
    previous?.openingStock.cents ?? null,
  );
  if (pl.purchases.length > 0) {
    for (const line of pl.purchases) {
      row(
        line.categoryName,
        line.amountCents,
        beforeLine(previous?.purchases, line.categoryName),
        'line',
        entriesLabel(line),
      );
    }
  } else {
    row('Stock bought', 0, previous?.purchasesCents ?? null);
  }
  if (pl.movedInCents !== 0 || (previous && previous.movedInCents !== 0)) {
    row(
      'Stock moved in from other shops, at cost',
      pl.movedInCents,
      previous?.movedInCents ?? null,
    );
  }
  if (pl.movedOutCents !== 0 || (previous && previous.movedOutCents !== 0)) {
    row(
      'Less stock moved out to other shops, at cost',
      pl.movedOutCents === 0 ? 0 : -pl.movedOutCents,
      previous ? (previous.movedOutCents === 0 ? 0 : -previous.movedOutCents) : null,
    );
  }
  row(
    `Less stock at cost, end of ${formatDay(pl.to)}`,
    pl.closingStock.cents === 0 ? 0 : -pl.closingStock.cents,
    previous ? (previous.closingStock.cents === 0 ? 0 : -previous.closingStock.cents) : null,
  );
  row('Total cost of goods sold', pl.costOfGoodsCents, previous?.costOfGoodsCents ?? null, 'total');
  row(
    'Gross profit',
    pl.grossProfitCents,
    previous?.grossProfitCents ?? null,
    'result',
    margin(pl.grossMargin) ?? undefined,
  );

  row('Running costs', null, null, 'section');
  if (pl.expenses.length > 0) {
    for (const line of pl.expenses) {
      row(
        line.categoryName,
        line.amountCents,
        beforeLine(previous?.expenses, line.categoryName),
        'line',
        entriesLabel(line),
      );
    }
  } else {
    row('No expenses in this range', 0, previous?.expensesCents ?? null);
  }
  row('Total running costs', pl.expensesCents, previous?.expensesCents ?? null, 'total');
  row('Net profit', pl.netProfitCents, previous?.netProfitCents ?? null, 'result');

  // Money out that is not a cost: after the result, and in none of it.
  if (pl.notCosts.length > 0 || (previous && previous.notCostsCents !== 0)) {
    row(NOT_COSTS, null, null, 'section');
    for (const line of pl.notCosts) {
      row(
        line.categoryName,
        line.amountCents,
        beforeLine(previous?.notCosts, line.categoryName),
        'line',
        entriesLabel(line),
      );
    }
    row(
      `Total ${NOT_COSTS.toLowerCase()}`,
      pl.notCostsCents,
      previous?.notCostsCents ?? null,
      'total',
    );
  }

  if (pl.paidIn.length > 0 || (previous && previous.paidInCents !== 0)) {
    row(PAID_IN, null, null, 'section');
    for (const line of pl.paidIn) {
      row(
        MONEY_IN_LINE_LABELS[line.kind],
        line.amountCents,
        previous ? (previous.paidIn.find((own) => own.kind === line.kind)?.amountCents ?? 0) : null,
        'line',
        `${line.entries} ${line.entries === 1 ? 'entry' : 'entries'}`,
      );
    }
    row(`Total ${PAID_IN.toLowerCase()}`, pl.paidInCents, previous?.paidInCents ?? null, 'total');
  }

  // --- Notes ----------------------------------------------------------------
  const notes = [
    `Stock is valued at what each product cost on the day. ${TIMING_NOTE}`,
    ...(pl.hasStockCategory
      ? []
      : [
          'No expense category counts as stock bought yet, so what was paid for stock is shown with the running costs.',
        ]),
    ...(refunded ? [REFUND_NOTE] : []),
    ...(pl.notCosts.length > 0 ? [NOT_COSTS_NOTE] : []),
    ...(pl.paidIn.length > 0 ? [PAID_IN_NOTE] : []),
    stockNote('the start', pl.openingStock),
    stockNote('the end', pl.closingStock),
  ].filter((note): note is string => Boolean(note));
  doc.moveDown(1);
  doc.font(FONT.body).fontSize(7).fillColor(MUTED);
  for (const note of notes) {
    if (roomLeft(doc) < 20) doc.addPage();
    doc.text(note, PAGE_MARGIN, doc.y, { width, lineGap: 1 });
    doc.moveDown(0.3);
  }

  finishDocument(doc, {
    running: `${name} · ${context.shopName} · Profit and loss, ${span}`,
    footer: `${name} · ${context.shopName} · ${generatedText(context.generatedAt, context.generatedBy, context.business)}`,
    logo: context.logo,
  });
  return finished;
}

function changeText(delta: number | null): string {
  if (delta === null) return '—';
  return `${delta >= 0 ? '+' : '−'}${percentText(delta)}`;
}
