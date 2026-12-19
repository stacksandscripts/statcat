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
import type { InvoiceBillTo, InvoiceDetail, InvoiceSeller } from './invoices';
import {
  invoiceLineGoods,
  invoiceLinePrice,
  invoiceLineQuantity,
  invoiceTermsText,
  invoiceTaxLabel,
} from './invoice-text';

/**
 * An invoice as a PDF, to print or send to another company: who sent it
 * (name, address, contact, tax number), who it is billed to, its number,
 * dates, terms and the buyer's reference, every line, and what it comes to.
 * A credit invoice adds what has been paid, what is still owed and how to
 * pay. A draft says so at the top and has no number; a voided invoice says
 * so too, so a printed copy cannot pass for a live one. Drawn with the
 * report's helpers and the standard fonts, for the same reasons
 * (lib/reporting/pdf.ts).
 *
 * The parties are the ones the invoice was issued with (migration 0013); a
 * draft passes the details as they stand now.
 */
export function buildInvoicePdf(
  invoice: InvoiceDetail,
  context: Omit<PdfContext, 'today'> & {
    /** For a draft, or an invoice issued before details were kept: the details as they stand. */
    readonly currentSeller?: InvoiceSeller | null;
    readonly currentBillTo?: InvoiceBillTo | null;
  },
): Promise<Buffer> {
  const money = (cents: number) => pdfMoney(cents, context.business);
  const name = businessName(context.business);
  const seller: InvoiceSeller = invoice.seller ?? context.currentSeller ?? {};
  const billTo: InvoiceBillTo | null =
    invoice.billTo ??
    context.currentBillTo ??
    (invoice.buyerName ? { name: invoice.buyerName } : null);
  const { doc, finished } = openDocument({
    title: invoice.number ? `${name} invoice ${invoice.number}` : `${name} draft invoice`,
    author: context.shopName,
    creator: `${name} dashboard`,
    createdAt: context.generatedAt,
  });

  const width = contentWidth(doc);
  const left = width * 0.55;
  const rightX = PAGE_MARGIN + left + width * 0.05;
  const rightWidth = width * 0.4;
  const top = doc.y;

  // The seller, on the left: logo, name, and how to reach them.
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
  const sellerLines = [
    seller.legalName && seller.legalName !== tradingName ? seller.legalName : null,
    seller.address ?? null,
    seller.phone ?? null,
    seller.email ?? null,
    seller.taxNumber ? `Tax no. ${seller.taxNumber}` : null,
    `Shop ${context.shopName}`,
  ];
  for (const line of sellerLines) {
    if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
  }
  const leftBottom = doc.y;

  // The invoice itself, on the right: what it is and when it is due.
  doc
    .font(FONT.strong)
    .fontSize(18)
    .fillColor(INK)
    .text(invoice.number ? 'INVOICE' : 'DRAFT INVOICE', rightX, top, {
      width: rightWidth,
      align: 'right',
    });
  doc.moveDown(0.3);
  const facts: [string, string][] = [
    ...(invoice.number ? [['Invoice no.', invoice.number] as [string, string]] : []),
    ['Date', formatDay(invoice.businessDate)],
    ['Terms', invoiceTermsText(invoice.kind, invoice.paymentTermsDays)],
    ...(invoice.dueDate ? [['Payment due', formatDay(invoice.dueDate)] as [string, string]] : []),
    ...(invoice.customerReference
      ? [['Your reference', invoice.customerReference] as [string, string]]
      : []),
  ];
  doc.fontSize(9.5);
  for (const [label, value] of facts) {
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

  if (!invoice.number && !invoice.voided) {
    doc.moveDown(0.5);
    doc
      .font(FONT.strong)
      .fontSize(11)
      .fillColor(INK)
      .text('DRAFT: not issued, not for payment', PAGE_MARGIN, doc.y, { width });
  }
  if (invoice.voided) {
    doc.moveDown(0.5);
    doc
      .font(FONT.strong)
      .fontSize(12)
      .fillColor(INK)
      .text(`VOID${invoice.voidReason ? `: ${invoice.voidReason}` : ''}`, PAGE_MARGIN, doc.y, {
        width,
      });
  }

  // Who it is billed to.
  if (billTo) {
    rule(doc, 8);
    doc.font(FONT.body).fontSize(9).fillColor(MUTED).text('BILL TO', PAGE_MARGIN, doc.y);
    doc.moveDown(0.15);
    doc
      .font(FONT.strong)
      .fontSize(11)
      .fillColor(INK)
      .text(billTo.name ?? '', PAGE_MARGIN, doc.y, { width: left });
    doc.font(FONT.body).fontSize(9.5).fillColor(INK);
    const billLines = [
      billTo.contactName ? `Attn: ${billTo.contactName}` : null,
      billTo.address ?? null,
      billTo.phone ?? null,
      billTo.email ?? null,
      billTo.taxNumber ? `Tax no. ${billTo.taxNumber}` : null,
      billTo.taxExemptNumber ? `Exempt from sales tax, no. ${billTo.taxExemptNumber}` : null,
    ];
    for (const line of billLines) {
      if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
    }
  }

  rule(doc, 8);
  heading(doc, 'Items');
  const columns: Column[] = [
    { label: 'Item', width: width * 0.52 },
    { label: 'Qty', width: width * 0.14, align: 'right' },
    { label: 'Price', width: width * 0.17, align: 'right' },
    { label: 'Amount', width: width * 0.17, align: 'right' },
  ];
  // With sales tax charged, the table ends at the subtotal, and the tax and
  // the total follow; a line not taxed says so.
  const taxed = invoice.taxPercent !== null;
  if (invoice.lines.length > 0 || invoice.number) {
    table(
      doc,
      columns,
      invoice.lines.map((line) => [
        taxed && line.taxPercent === 0
          ? `${invoiceLineGoods(line, context.business)} (no tax)`
          : invoiceLineGoods(line, context.business),
        invoiceLineQuantity(line, context.business),
        invoiceLinePrice(line, context.business, money),
        money(line.lineTotalCents),
      ]),
      taxed
        ? ['Subtotal', '', '', money(invoice.subtotalCents)]
        : ['Total', '', '', money(invoice.totalCents)],
    );
  } else {
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(MUTED)
      .text(
        `${invoice.lineCount} ${invoice.lineCount === 1 ? 'line' : 'lines'}, priced when the invoice is issued.`,
        PAGE_MARGIN,
        doc.y,
        { width },
      );
  }

  const sums: [string, string][] = [];
  if (taxed && invoice.number) {
    sums.push([invoiceTaxLabel(invoice), money(invoice.taxCents)]);
    sums.push(['Total', money(invoice.totalCents)]);
  }
  if (invoice.kind === 'credit' && !invoice.voided && invoice.number) {
    sums.push(
      ['Paid', money(invoice.paidCents)],
      ...(invoice.writtenOffCents > 0
        ? [['Written off', money(invoice.writtenOffCents)] as [string, string]]
        : []),
      ['Balance due', money(invoice.outstandingCents)],
    );
  }
  doc.font(FONT.body).fontSize(9.5);
  for (const [label, value] of sums) {
    const y = doc.y;
    doc.fillColor(MUTED).text(label, PAGE_MARGIN + width * 0.5, y, { width: width * 0.33 });
    doc
      .fillColor(INK)
      .text(value, PAGE_MARGIN + width * 0.83, y, { width: width * 0.17, align: 'right' });
    doc.moveDown(0.2);
  }

  // How to pay, wherever something is or will be owed.
  if (seller.paymentInstructions && invoice.kind === 'credit' && !invoice.voided) {
    doc.moveDown(0.8);
    heading(doc, 'How to pay');
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(INK)
      .text(seller.paymentInstructions, PAGE_MARGIN, doc.y, { width });
  }

  if (invoice.notes) {
    doc.moveDown(0.8);
    heading(doc, 'Notes');
    doc.font(FONT.body).fontSize(9.5).fillColor(INK).text(invoice.notes, PAGE_MARGIN, doc.y, {
      width,
    });
  }

  if (seller.footer) {
    doc.moveDown(1);
    doc
      .font(FONT.body)
      .fontSize(9.5)
      .fillColor(INK)
      .text(seller.footer, PAGE_MARGIN, doc.y, { width, align: 'center' });
  }

  const what = invoice.number ? `Invoice ${invoice.number}` : 'Draft invoice';
  finishDocument(doc, {
    running: `${tradingName} · ${what}${billTo?.name ? ` · ${billTo.name}` : ''}`,
    footer: `${tradingName} · ${what} · ${generatedText(context.generatedAt, context.generatedBy, context.business)}`,
    logo: context.logo,
  });
  return finished;
}
