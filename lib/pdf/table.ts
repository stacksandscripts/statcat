import { FIGURES, FONT, INK, LINE, MUTED, PAGE_MARGIN, contentWidth, hairline } from './kit';

export interface Column {
  label: string;
  width: number;
  align?: 'left' | 'right';
}

/** A table row, optionally with a line beneath it and drawn quietly. */
export interface Row {
  cells: string[];
  /** Wraps across the full width under the row: a day's note or status. */
  remark?: string | null;
  /** Greyed, for a day that was not an ordinary trading day. */
  quiet?: boolean;
  /** Set in the strong face, for a subtotal inside the table. */
  strong?: boolean;
}

export interface TableOptions {
  /** Drawn above the repeated header on a later page: "Items, continued". */
  readonly continued?: string;
  /** Text size of the rows. */
  readonly size?: number;
}

const ROW_HEIGHT = 15;

/** The room left above the page's bottom margin. */
export function roomLeft(doc: PDFKit.PDFDocument): number {
  return doc.page.height - doc.page.margins.bottom - doc.y;
}

/** A section title, starting a new page when the title would sit alone at the foot. */
export function heading(doc: PDFKit.PDFDocument, text: string, keepWith = 0, note?: string): void {
  if (keepWith > 0 && roomLeft(doc) < keepWith + 24) doc.addPage();
  // Explicit x, or the heading inherits the indent of whatever was drawn last.
  doc.x = PAGE_MARGIN;
  const y = doc.y;
  const width = contentWidth(doc);
  doc.font(FONT.strong).fontSize(10.5).fillColor(INK);
  doc.text(text, PAGE_MARGIN, y, { width: note ? width * 0.55 : width });
  const after = doc.y;
  if (note) {
    doc
      .font(FONT.body)
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(note, PAGE_MARGIN + width * 0.55, y + 2.5, { width: width * 0.45, align: 'right' });
  }
  doc.y = Math.max(after, doc.y) + 4;
}

/** A thin rule across the page, with a gap above and below. */
export function rule(doc: PDFKit.PDFDocument, gap: number): void {
  doc.x = PAGE_MARGIN;
  doc.moveDown(gap / 20);
  hairline(doc, PAGE_MARGIN, doc.y, contentWidth(doc));
  doc.moveDown(0.6);
}

/**
 * Draws a table, breaking across pages and repeating the header when it does.
 * A report that silently dropped rows at a page boundary would be worse than
 * no report at all, so a footer whose cells do not match the columns throws.
 */
export function table(
  doc: PDFKit.PDFDocument,
  columns: Column[],
  rows: (string[] | Row)[],
  footer?: string[],
  options: TableOptions = {},
): void {
  if (footer && footer.length !== columns.length) {
    throw new Error(
      `Report table footer has ${footer.length} cells for ${columns.length} columns.`,
    );
  }
  const size = options.size ?? 8.8;
  const tableWidth = columns.reduce((sum, column) => sum + column.width, 0);

  const headerHeight = () => {
    doc.font(FONT.strong).fontSize(6.8);
    return Math.max(
      ...columns.map((column) =>
        doc.heightOfString(column.label.toUpperCase(), {
          width: column.width - 4,
          characterSpacing: 0.5,
        }),
      ),
    );
  };

  const drawHeader = () => {
    doc.x = PAGE_MARGIN;
    const y = doc.y;
    const height = headerHeight();
    let x = PAGE_MARGIN;
    doc.font(FONT.strong).fontSize(6.8).fillColor(MUTED);
    for (const column of columns) {
      // Bottom-aligned, so a two-line label sits on the same rule as the rest.
      const own = doc.heightOfString(column.label.toUpperCase(), {
        width: column.width - 4,
        characterSpacing: 0.5,
      });
      doc.text(
        column.label.toUpperCase(),
        x + (column.align === 'right' ? 4 : 0),
        y + height - own,
        {
          width: column.width - 4,
          align: column.align ?? 'left',
          characterSpacing: 0.5,
        },
      );
      x += column.width;
    }
    hairline(doc, PAGE_MARGIN, y + height + 3, tableWidth);
    doc.y = y + height + 7;
  };

  const startPage = () => {
    doc.addPage();
    if (options.continued) {
      doc
        .font(FONT.strong)
        .fontSize(9)
        .fillColor(MUTED)
        .text(options.continued, PAGE_MARGIN, doc.y, { width: tableWidth });
      doc.moveDown(0.3);
    }
    drawHeader();
  };

  // Never a header alone at the foot of a page.
  if (roomLeft(doc) < headerHeight() + ROW_HEIGHT * 2 + 8) startPage();
  else drawHeader();

  // Indented under the first column's text, so it reads as belonging to it.
  const remarkIndent = 8;

  for (const [index, entry] of rows.entries()) {
    const row: Row = Array.isArray(entry) ? { cells: entry } : entry;
    doc.font(FONT.italic).fontSize(7.2);
    const remarkHeight = row.remark
      ? doc.heightOfString(row.remark, { width: tableWidth - remarkIndent }) + 2
      : 0;
    // The last two rows go over with the total, so a total never stands alone.
    const after = rows.length - index;
    const keep = footer && after <= 2 ? (after - 1) * ROW_HEIGHT + ROW_HEIGHT + 6 : 0;

    // A cell too long for its column wraps, and the row grows to hold it:
    // a name cut short on a printed record would be worse than a taller row.
    doc.font(row.strong ? FONT.strong : FONT.body).fontSize(size);
    const lineHeight = doc.currentLineHeight();
    const cellHeight = Math.max(
      ...columns.map((column, index) =>
        doc.heightOfString(row.cells[index] ?? '', { width: column.width - 4 }),
      ),
    );
    const rowHeight = ROW_HEIGHT + Math.max(0, cellHeight - lineHeight);

    if (roomLeft(doc) < rowHeight + remarkHeight + keep) startPage();

    const y = doc.y;
    let x = PAGE_MARGIN;
    doc
      .font(row.strong ? FONT.strong : FONT.body)
      .fontSize(size)
      .fillColor(row.quiet ? MUTED : INK);
    for (const [index, column] of columns.entries()) {
      const right = column.align === 'right';
      doc.text(row.cells[index] ?? '', x + (right ? 4 : 0), y, {
        width: column.width - 4,
        align: column.align ?? 'left',
        ...(right ? FIGURES : {}),
      });
      x += column.width;
    }

    if (row.remark) {
      doc
        .font(FONT.italic)
        .fontSize(7.2)
        .fillColor(MUTED)
        .text(row.remark, PAGE_MARGIN + remarkIndent, y + rowHeight - 3, {
          width: tableWidth - remarkIndent,
        });
    }
    doc.y = y + rowHeight + remarkHeight;
    hairline(doc, PAGE_MARGIN, doc.y - 3.5, tableWidth, '#f0efea', 0.5);
    doc.x = PAGE_MARGIN;
  }

  if (footer) {
    if (roomLeft(doc) < ROW_HEIGHT + 6) startPage();
    const y = doc.y;
    let x = PAGE_MARGIN;
    hairline(doc, PAGE_MARGIN, y - 2, tableWidth, LINE, 0.8);
    doc.font(FONT.strong).fontSize(size).fillColor(INK);
    for (const [index, column] of columns.entries()) {
      const right = column.align === 'right';
      doc.text(footer[index] ?? '', x + (right ? 4 : 0), y + 3, {
        width: column.width - 4,
        align: column.align ?? 'left',
        lineBreak: false,
        ellipsis: true,
        ...(right ? FIGURES : {}),
      });
      x += column.width;
    }
    doc.y = y + ROW_HEIGHT + 4;
    doc.x = PAGE_MARGIN;
  }
}
