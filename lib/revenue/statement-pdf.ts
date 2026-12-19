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
import { heading, rule, table, type Column } from '@/lib/pdf/table';
import type { PdfContext } from '@/lib/reporting/pdf';
import { AGE_BUCKETS, type InvoiceBillTo, type InvoiceSeller } from './invoices';
import { AGE_BUCKET_TEXT } from './invoice-text';
import type { Statement, StatementEntry } from './statements';

/** What an entry was, in words: "Invoice INV-1004", "Payment, INV-1004". */
export function statementEntryText(entry: StatementEntry): string {
  switch (entry.kind) {
    case 'invoice':
      return `Invoice ${entry.reference}`;
    case 'sale':
      return `Credit sale: ${entry.reference}`;
    case 'payment':
      return `Payment, ${entry.reference}`;
    case 'return':
      return `Returned, ${entry.reference}`;
    case 'write_off':
      return `Written off, ${entry.reference}`;
  }
}

/**
 * A customer statement as a PDF, to send to a buyer with what they owe:
 * who it is from and to, the period, the balance it opened with, each
 * invoice, credit sale, payment and write-off in it with the running
 * balance, what is owed at its end and how late that is, and how to pay.
 * The parties are the seller's and buyer's details as they stand now.
 * Drawn with the report's helpers, as an invoice is.
 */
export function buildStatementPdf(
  statement: Statement,
  context: Omit<PdfContext, 'today'> & {
    readonly seller: InvoiceSeller | null;
    readonly billTo: InvoiceBillTo | null;
  },
): Promise<Buffer> {
  const money = (cents: number) => pdfMoney(cents, context.business);
  const name = businessName(context.business);
  const seller: InvoiceSeller = context.seller ?? {};
  const billTo: InvoiceBillTo = context.billTo ?? { name: statement.buyerName };
  const { doc, finished } = openDocument({
    title: `${name} statement for ${statement.buyerName}, ${statement.from} to ${statement.to}`,
    author: context.shopName,
    creator: `${name} dashboard`,
    createdAt: context.generatedAt,
  });

  const width = contentWidth(doc);
  const left = width * 0.55;
  const rightX = PAGE_MARGIN + left + width * 0.05;
  const rightWidth = width * 0.4;
  const top = doc.y;

  // The seller, on the left.
  if (drawLogo(doc, context.logo, PAGE_MARGIN, doc.y, [160, 44])) {
    doc.y += 50;
  }
  const tradingName = seller.name ?? name;
  doc
    .font(FONT.strong)
    .fontSize(16)
    .fillColor(INK)
    .text(tradingName, PAGE_MARGIN, doc.y, { width: left });
  doc.font(FONT.body).fontSize(9.5).fillColor(MUTED);
  for (const line of [
    seller.legalName && seller.legalName !== tradingName ? seller.legalName : null,
    seller.address ?? null,
    seller.phone ?? null,
    seller.email ?? null,
    seller.taxNumber ? `Tax no. ${seller.taxNumber}` : null,
    `Shop ${context.shopName}`,
  ]) {
    if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
  }
  const leftBottom = doc.y;

  // The statement, on the right: its period and what it comes to.
  doc
    .font(FONT.strong)
    .fontSize(18)
    .fillColor(INK)
    .text('STATEMENT', rightX, top, { width: rightWidth, align: 'right' });
  doc.moveDown(0.3);
  doc.fontSize(9.5);
  for (const [label, value] of [
    ['From', formatDay(statement.from)],
    ['To', formatDay(statement.to)],
    ['Balance due', money(statement.closingCents)],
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

  // Who it is to.
  rule(doc, 8);
  doc.font(FONT.body).fontSize(9).fillColor(MUTED).text('STATEMENT FOR', PAGE_MARGIN, doc.y);
  doc.moveDown(0.15);
  doc
    .font(FONT.strong)
    .fontSize(11)
    .fillColor(INK)
    .text(billTo.name ?? statement.buyerName, PAGE_MARGIN, doc.y, { width: left });
  doc.font(FONT.body).fontSize(9.5).fillColor(INK);
  for (const line of [
    billTo.contactName ? `Attn: ${billTo.contactName}` : null,
    billTo.address ?? null,
    billTo.phone ?? null,
    billTo.email ?? null,
    billTo.taxNumber ? `Tax no. ${billTo.taxNumber}` : null,
  ]) {
    if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
  }

  rule(doc, 8);
  heading(doc, 'Account activity');
  const columns: Column[] = [
    { label: 'Date', width: width * 0.15 },
    { label: 'Details', width: width * 0.31 },
    { label: 'Due', width: width * 0.15 },
    { label: 'Charges', width: width * 0.13, align: 'right' },
    { label: 'Payments', width: width * 0.13, align: 'right' },
    { label: 'Balance', width: width * 0.13, align: 'right' },
  ];
  table(
    doc,
    columns,
    [
      [formatDay(statement.from), 'Opening balance', '', '', '', money(statement.openingCents)],
      ...statement.entries.map((entry) => [
        formatDay(entry.date),
        statementEntryText(entry),
        entry.dueDate ? formatDay(entry.dueDate) : '',
        entry.chargeCents ? money(entry.chargeCents) : '',
        entry.creditCents ? money(entry.creditCents) : '',
        money(entry.balanceCents),
      ]),
    ],
    ['Balance due', '', '', '', '', money(statement.closingCents)],
  );
  if (statement.entries.length === 0) {
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(MUTED)
      .text('Nothing was charged or paid in this period.', PAGE_MARGIN, doc.y, { width });
  }

  if (statement.closingCents > 0) {
    doc.moveDown(0.8);
    heading(doc, `What is owed on ${formatDay(statement.to)}, by age`);
    table(
      doc,
      AGE_BUCKETS.map((bucket) => ({
        label: AGE_BUCKET_TEXT[bucket],
        width: width / 5,
        align: 'right',
      })),
      [AGE_BUCKETS.map((bucket) => money(statement.ageing[bucket]))],
    );
  }

  if (seller.paymentInstructions && statement.closingCents > 0) {
    doc.moveDown(0.8);
    heading(doc, 'How to pay');
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(INK)
      .text(seller.paymentInstructions, PAGE_MARGIN, doc.y, { width });
  }

  if (seller.footer) {
    doc.moveDown(1);
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(INK)
      .text(seller.footer, PAGE_MARGIN, doc.y, { width, align: 'center' });
  }

  finishDocument(doc, {
    running: `${seller.name ?? name} · Statement for ${statement.buyerName}, ${formatDay(statement.from)} to ${formatDay(statement.to)}`,
    footer: `${seller.name ?? name} · Statement for ${statement.buyerName} · ${generatedText(context.generatedAt, context.generatedBy, context.business)}`,
    logo: context.logo,
  });
  return finished;
}
