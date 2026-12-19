import { businessName } from '@/lib/branding';
import { formatDay } from '@/lib/reporting/days';
import {
  FONT,
  INK,
  MUTED,
  PAGE_MARGIN,
  contentWidth,
  drawLogo,
  finishDocument,
  generatedText,
  openDocument,
  pdfMoney,
} from '@/lib/pdf/kit';
import { heading, rule, table } from '@/lib/pdf/table';
import type { PdfContext } from '@/lib/reporting/pdf';
import type { PayPayment } from './pay';
import {
  PAY_CYCLE_LABELS,
  PAY_KIND_LABELS,
  rateSuffix,
  unitsText,
  type PayTerms,
} from './pay-terms';

export interface PaySummary {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly terms: PayTerms;
  /** Every payment in the period, in every shop, newest first. */
  readonly payments: readonly PayPayment[];
  /** What the person owes in advances now, in cents (migration 0025). */
  readonly advanceOwedCents?: number;
}

/**
 * One person's pay for a period as a PDF, to print or hand over: who paid
 * it, who it is for, each payment with the days it was for, and the total.
 *
 * A record of what was paid, read from the expenses ledger. It is not a
 * payslip: it works out no tax and no deductions, and says so.
 */
export function buildPaySummaryPdf(
  summary: PaySummary,
  context: Omit<PdfContext, 'today' | 'shopName'>,
): Promise<Buffer> {
  const money = (cents: number) => pdfMoney(cents, context.business);
  const name = businessName(context.business);
  const { doc, finished } = openDocument({
    title: `${name} pay summary for ${summary.name}, ${summary.from} to ${summary.to}`,
    author: name,
    creator: `${name} dashboard`,
    createdAt: context.generatedAt,
  });

  const width = contentWidth(doc);
  const left = width * 0.55;
  const rightX = PAGE_MARGIN + left + width * 0.05;
  const rightWidth = width * 0.4;
  const top = doc.y;
  const total = summary.payments.reduce((sum, payment) => sum + payment.amountCents, 0);

  if (drawLogo(doc, context.logo, PAGE_MARGIN, doc.y, [160, 44])) {
    doc.y += 50;
  }
  doc.font(FONT.strong).fontSize(16).fillColor(INK).text(name, PAGE_MARGIN, doc.y, { width: left });
  const leftBottom = doc.y;

  doc
    .font(FONT.strong)
    .fontSize(18)
    .fillColor(INK)
    .text('PAY SUMMARY', rightX, top, { width: rightWidth, align: 'right' });
  doc.moveDown(0.3);
  doc.fontSize(9.5);
  for (const [label, value] of [
    ['From', formatDay(summary.from)],
    ['To', formatDay(summary.to)],
    ['Total paid', money(total)],
  ] as const) {
    const y = doc.y;
    doc
      .font(FONT.body)
      .fillColor(MUTED)
      .text(label, rightX, y, { width: rightWidth * 0.45 });
    doc
      .font(FONT.strong)
      .fillColor(INK)
      .text(value, rightX + rightWidth * 0.45, y, { width: rightWidth * 0.55, align: 'right' });
    doc.moveDown(0.15);
  }
  doc.y = Math.max(doc.y, leftBottom);
  doc.x = PAGE_MARGIN;

  rule(doc, 8);
  doc.font(FONT.body).fontSize(9).fillColor(MUTED).text('PAID TO', PAGE_MARGIN, doc.y);
  doc.moveDown(0.15);
  doc
    .font(FONT.strong)
    .fontSize(11)
    .fillColor(INK)
    .text(summary.name, PAGE_MARGIN, doc.y, { width: left });
  doc.font(FONT.body).fontSize(9.5).fillColor(INK);
  const { terms } = summary;
  for (const line of [
    terms.payCents !== null
      ? `Usual pay ${money(terms.payCents)}${rateSuffix(terms.payBasis ?? 'fixed')}${terms.payCycle ? `, ${PAY_CYCLE_LABELS[terms.payCycle].toLowerCase()}` : ''}`
      : null,
    terms.startedOn ? `Started ${formatDay(terms.startedOn)}` : null,
    terms.endedOn ? `Finished ${formatDay(terms.endedOn)}` : null,
  ]) {
    if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
  }

  rule(doc, 8);
  heading(doc, 'Payments');
  table(
    doc,
    [
      { label: 'Date paid', width: width * 0.17 },
      { label: 'Kind', width: width * 0.15 },
      { label: 'For', width: width * 0.32 },
      { label: 'Shop', width: width * 0.2 },
      { label: 'Amount', width: width * 0.16, align: 'right' },
    ],
    // Oldest first on paper, as a ledger reads.
    [...summary.payments].reverse().map((payment) => ({
      cells: [
        formatDay(payment.businessDate),
        PAY_KIND_LABELS[payment.payKind],
        payment.payPeriodStart && payment.payPeriodEnd
          ? `${formatDay(payment.payPeriodStart)} to ${formatDay(payment.payPeriodEnd)}`
          : '',
        payment.shopName,
        money(payment.amountCents),
      ],
      // On a line of its own under the row, where it has the full width.
      remark:
        [
          payment.payUnits !== null && payment.payUnit && payment.payRateCents !== null
            ? `${unitsText(payment.payUnits, payment.payUnit)} at ${money(payment.payRateCents)}`
            : null,
          payment.advanceSettledCents !== null
            ? `${money(payment.advanceSettledCents)} advance taken off`
            : null,
        ]
          .filter(Boolean)
          .join('; ') || null,
    })),
    ['Total paid', '', '', '', money(total)],
  );
  if (summary.payments.length === 0) {
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(MUTED)
      .text('No pay was recorded in this period.', PAGE_MARGIN, doc.y, { width });
  }

  if (summary.advanceOwedCents && summary.advanceOwedCents > 0) {
    doc.moveDown(0.6);
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(INK)
      .text(
        `Advances still to be taken off later pay, as of today: ${money(summary.advanceOwedCents)}`,
        PAGE_MARGIN,
        doc.y,
        { width },
      );
  }

  doc.moveDown(1.2);
  doc
    .font(FONT.body)
    .fontSize(8)
    .fillColor(MUTED)
    .text(
      'A record of amounts paid. No tax or deductions are worked out here.',
      PAGE_MARGIN,
      doc.y,
      { width },
    );

  finishDocument(doc, {
    running: `${name} · Pay summary for ${summary.name}, ${formatDay(summary.from)} to ${formatDay(summary.to)}`,
    footer: `${name} · Pay summary for ${summary.name} · ${generatedText(context.generatedAt, context.generatedBy, context.business)}`,
    logo: context.logo,
  });
  return finished;
}
