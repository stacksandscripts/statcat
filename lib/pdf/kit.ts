import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { formatCents, type MoneyFormat } from '@/lib/money';

/**
 * What every PDF the app makes shares: the fonts, the colours, the page
 * frame (a running header from page 2, a footer with "Page 2 of 3" on every
 * page) and the logo.
 *
 * Rendered with pdfkit, which is pure JavaScript. That matters: the container
 * is cross-built, dependencies installed on the build host and the runtime
 * targeting arm64, so a headless-browser renderer or any library with a
 * platform-specific binary would build cleanly and then fail on the install
 * machine.
 *
 * The fonts are the app's own, Geist for text and Gloock for titles, as
 * static TrueType files in public/fonts/pdf. They are embedded (subset) in
 * each PDF, so a printed report reads like the screen it came from, and a
 * name with accents beyond Latin-1 prints rather than turning into boxes.
 * public/ is copied whole into the runtime image, so they need no tracing.
 */

export const PAGE_MARGIN = 44;
/** Where the body starts on every page: below the running header from page 2. */
export const PAGE_TOP = 52;
/** Room kept free at the foot of every page for the footer. */
export const PAGE_BOTTOM = 50;

// The app's light theme (app/globals.css): ink, muted ink, rules, the ledger
// green, and the warning amber used for a figure that moved the wrong way.
export const INK = '#252729';
export const MUTED = '#626568';
export const LINE = '#d6d4cf';
export const FAINT = '#ecebe6';
export const ACCENT = '#4d6855';
export const ACCENT_SOFT = '#8aa591';
export const ACCENT_WASH = '#eef1ec';
export const GOLD = '#c9b37a';
export const WARN = '#9a6200';
export const GOOD = '#436a4f';

/** Font names as registered on every document. */
export const FONT = {
  body: 'statcat-body',
  strong: 'statcat-strong',
  italic: 'statcat-italic',
  display: 'statcat-display',
} as const;

const FONT_FILES: Record<(typeof FONT)[keyof typeof FONT], string> = {
  [FONT.body]: 'Geist-Regular.ttf',
  [FONT.strong]: 'Geist-SemiBold.ttf',
  [FONT.italic]: 'Geist-Italic.ttf',
  [FONT.display]: 'Gloock-Regular.ttf',
};

let fontBytes: Map<string, Buffer> | null = null;

/** The font files, read once per process. */
function fonts(): Map<string, Buffer> {
  if (!fontBytes) {
    const dir = join(process.cwd(), 'public', 'fonts', 'pdf');
    fontBytes = new Map(
      Object.entries(FONT_FILES).map(([name, file]) => [name, readFileSync(join(dir, file))]),
    );
  }
  return fontBytes;
}

/** Tabular figures, so amounts line up digit under digit. */
export const FIGURES = { features: ['tnum'] as PDFKit.Mixins.OpenTypeFeatures[] };

export interface PdfMeta {
  readonly title: string;
  readonly author: string;
  readonly creator: string;
  readonly createdAt: Date;
}

/**
 * A new A4 document with the fonts registered and its pages kept until the
 * end, so the footer can say how many there are.
 */
export function openDocument(meta: PdfMeta): {
  doc: PDFKit.PDFDocument;
  finished: Promise<Buffer>;
} {
  const doc = new PDFDocument({
    size: 'A4',
    bufferPages: true,
    margins: { top: PAGE_TOP, bottom: PAGE_BOTTOM, left: PAGE_MARGIN, right: PAGE_MARGIN },
    info: {
      Title: meta.title,
      Author: meta.author,
      Creator: meta.creator,
      CreationDate: meta.createdAt,
    },
  });
  for (const [name, bytes] of fonts()) doc.registerFont(name, bytes);
  doc.font(FONT.body);

  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, finished };
}

export function contentWidth(doc: PDFKit.PDFDocument): number {
  return doc.page.width - PAGE_MARGIN * 2;
}

export type PdfLogo = { readonly contentType: string; readonly bytes: Buffer } | null | undefined;

/** pdfkit draws PNG and JPEG. A WebP logo is converted to PNG when uploaded. */
export const PDF_LOGO_TYPES = new Set(['image/png', 'image/jpeg']);

/**
 * Draws the logo fitted into a box, and says whether it did. A logo pdfkit
 * cannot draw is left off rather than costing the owner the document; the
 * name beside it says whose it is either way.
 */
export function drawLogo(
  doc: PDFKit.PDFDocument,
  logo: PdfLogo,
  x: number,
  y: number,
  fit: [number, number],
  align: 'left' | 'right' = 'left',
): boolean {
  if (!logo || !PDF_LOGO_TYPES.has(logo.contentType)) return false;
  try {
    doc.image(logo.bytes, x, y, align === 'right' ? { fit, align: 'right' } : { fit });
    return true;
  } catch {
    return false;
  }
}

export interface PageFrame {
  /** Business, shop and what the document is: across the top from page 2. */
  readonly running: string;
  /** Who made it and when, at the foot of every page. */
  readonly footer: string;
  readonly logo?: PdfLogo;
}

/**
 * Draws the running header (pages 2 on) and the footer (every page), then
 * ends the document. Call once, after everything else is drawn.
 */
export function finishDocument(doc: PDFKit.PDFDocument, frame: PageFrame): void {
  const range = doc.bufferedPageRange();
  const total = range.count;
  for (let index = range.start; index < range.start + total; index++) {
    doc.switchToPage(index);
    const width = contentWidth(doc);
    // Text below the bottom margin would start a new page; the frame sits
    // in the margins, so they are lifted while it is drawn.
    const margins = { ...doc.page.margins };
    doc.page.margins.bottom = 0;
    doc.page.margins.top = 0;

    if (index > range.start) {
      const top = 22;
      const logoWidth = 72;
      const drewLogo = drawLogo(
        doc,
        frame.logo,
        PAGE_MARGIN + width - logoWidth,
        top - 4,
        [logoWidth, 16],
        'right',
      );
      doc
        .font(FONT.body)
        .fontSize(7.5)
        .fillColor(MUTED)
        .text(frame.running, PAGE_MARGIN, top, {
          width: width - (drewLogo ? logoWidth + 12 : 0),
          lineBreak: false,
          ellipsis: true,
        });
      hairline(doc, PAGE_MARGIN, top + 15, width, LINE);
    }

    const footY = doc.page.height - 32;
    hairline(doc, PAGE_MARGIN, footY - 6, width, FAINT);
    const pageText = `Page ${index - range.start + 1} of ${total}`;
    doc.font(FONT.body).fontSize(7).fillColor(MUTED);
    const pageWidth = doc.widthOfString(pageText) + 2;
    doc.text(frame.footer, PAGE_MARGIN, footY, {
      width: width - pageWidth - 16,
      lineBreak: false,
      ellipsis: true,
    });
    doc.text(pageText, PAGE_MARGIN + width - pageWidth, footY, {
      width: pageWidth,
      align: 'right',
      lineBreak: false,
    });

    doc.page.margins.bottom = margins.bottom;
    doc.page.margins.top = margins.top;
  }
  doc.end();
}

/** "Generated 1 Dec 2026, 4:00 AM by Sam", in the business's own time. */
export function generatedText(
  at: Date,
  by: string,
  business: { readonly locale: string; readonly timezone: string },
): string {
  let when: string;
  try {
    // "00:30" on a 24-hour clock, "8:00 AM" on a 12-hour one.
    const cycle = new Intl.DateTimeFormat(business.locale, { hour: 'numeric' }).resolvedOptions()
      .hourCycle;
    when = new Intl.DateTimeFormat(business.locale, {
      timeZone: business.timezone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: cycle === 'h23' || cycle === 'h24' ? '2-digit' : 'numeric',
      minute: '2-digit',
    }).format(at);
  } catch {
    when = `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
  return `Generated ${when} by ${by}`;
}

export function hairline(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  colour: string = LINE,
  weight = 0.6,
): void {
  doc
    .strokeColor(colour)
    .lineWidth(weight)
    .moveTo(x, y)
    .lineTo(x + width, y)
    .stroke();
}

/**
 * Money as the PDF can print it. The embedded font has Latin-1, the euro
 * and a handful of other currency signs; a currency whose sign it lacks
 * (฿, ₫, ₦) is written by its code instead, "THB 1,234.56", never a blank
 * box. The narrow no-break space some locales group digits with is not in
 * the font either, so it becomes an ordinary no-break space.
 */
export function pdfMoney(cents: number, format: MoneyFormat): string {
  const shown = formatCents(cents, format).replace(/ /g, ' ');
  return PRINTABLE.test(shown) ? shown : formatCents(cents, format, 'code').replace(/ /g, ' ');
}

// Latin-1, the minus sign, and the currency signs Geist carries:
// ₪ € ₱ ₴ ₹ ₽. tests/unit/pdf-kit.test.ts checks each is in the font.
export const PDF_CURRENCY_SIGNS = '₪€₱₴₹₽';
const PRINTABLE = new RegExp(`^[\\u0000-\\u00ff\\u2212${PDF_CURRENCY_SIGNS}]*$`);
