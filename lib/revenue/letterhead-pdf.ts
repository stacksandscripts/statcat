import { FONT, INK, MUTED, PAGE_MARGIN, contentWidth, drawLogo, type PdfLogo } from '@/lib/pdf/kit';
import type { InvoiceSeller } from './invoices';

/**
 * The top of a document sent to a buyer, an invoice or a statement alike: the
 * seller on the left (logo, trading name, and how to reach them) and, on the
 * right, what the document is in capitals over its few facts ("Date", "Payment
 * due"). Leaves the cursor at the left margin under whichever side ran longer.
 * The invoice and the statement each drew this for themselves, line for line.
 */
export function drawLetterhead(
  doc: PDFKit.PDFDocument,
  head: {
    readonly logo: PdfLogo;
    readonly seller: InvoiceSeller;
    /** The name the seller trades under: theirs, or the business's. */
    readonly tradingName: string;
    readonly shopName: string;
    /** "INVOICE", "STATEMENT". */
    readonly title: string;
    readonly facts: readonly (readonly [label: string, value: string])[];
  },
): void {
  const { seller, tradingName } = head;
  const width = contentWidth(doc);
  const left = width * 0.55;
  const rightX = PAGE_MARGIN + left + width * 0.05;
  const rightWidth = width * 0.4;
  const top = doc.y;

  // The seller, on the left: logo, name, and how to reach them.
  if (drawLogo(doc, head.logo, PAGE_MARGIN, doc.y, [160, 44])) {
    doc.y += 50;
  }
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
    `Shop ${head.shopName}`,
  ]) {
    if (line) doc.text(line, PAGE_MARGIN, doc.y, { width: left });
  }
  const leftBottom = doc.y;

  // The document itself, on the right: what it is, over its facts.
  doc
    .font(FONT.strong)
    .fontSize(18)
    .fillColor(INK)
    .text(head.title, rightX, top, { width: rightWidth, align: 'right' });
  doc.moveDown(0.3);
  doc.fontSize(9.5);
  for (const [label, value] of head.facts) {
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
}
