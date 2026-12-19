import { describe, expect, it } from 'vitest';
import {
  PDF_CURRENCY_SIGNS,
  FONT,
  finishDocument,
  generatedText,
  openDocument,
  pdfMoney,
} from '@/lib/pdf/kit';
import { table } from '@/lib/pdf/table';
import { pdfText } from './pdf-text';

const meta = { title: 'T', author: 'A', creator: 'C', createdAt: new Date('2026-01-01T00:00:00Z') };

describe('the PDF kit', () => {
  it('embeds the app’s fonts and carries every currency sign it claims to print', async () => {
    const { doc, finished } = openDocument(meta);
    for (const name of Object.values(FONT)) {
      doc.font(name);
      // pdfkit's font is fontkit's, which knows its own characters.
      const font = (
        doc as unknown as { _font: { font: { hasGlyphForCodePoint(c: number): boolean } } }
      )._font.font;
      if (name === FONT.display) continue; // titles carry no money
      for (const sign of PDF_CURRENCY_SIGNS) {
        expect(font.hasGlyphForCodePoint(sign.codePointAt(0)!), `${name} ${sign}`).toBe(true);
      }
    }
    finishDocument(doc, { running: 'r', footer: 'f' });
    expect((await finished).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('writes money the font can print, by code when it cannot', () => {
    expect(pdfMoney(1234_56, { currency: 'INR', locale: 'en-IN' })).toBe('₹1,234.56');
    expect(pdfMoney(1234_56, { currency: 'THB', locale: 'en-US' })).toMatch(/^THB\s?1,234\.56$/);
    // French groups digits with a narrow no-break space, which the font lacks.
    const french = pdfMoney(1234_56, { currency: 'EUR', locale: 'fr-FR' });
    expect(french).not.toContain(' ');
    expect(french).toContain('€');
  });

  it('numbers every page and heads every page after the first', async () => {
    const { doc, finished } = openDocument(meta);
    table(
      doc,
      [
        { label: 'Item', width: 300 },
        { label: 'Amount', width: 200, align: 'right' },
      ],
      Array.from({ length: 120 }, (_, i) => [`Row ${i}`, String(i)]),
      ['Total', '7140'],
      { continued: 'Items, continued' },
    );
    finishDocument(doc, { running: 'Invented Co · Running', footer: 'Invented Co · Footer' });
    const text = pdfText(await finished);
    const pages = text.filter((run) => /^Page \d+ of \d+$/.test(run));
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.at(-1)).toBe(`Page ${pages.length} of ${pages.length}`);
    expect(text.filter((run) => run === 'Invented Co · Running')).toHaveLength(pages.length - 1);
    expect(text.filter((run) => run === 'Invented Co · Footer')).toHaveLength(pages.length);
    // A table that breaks says so, and never loses a row.
    expect(text).toContain('Items, continued');
    for (const i of [0, 59, 119]) expect(text).toContain(`Row ${i}`);
  });

  it('keeps a table’s total with its last rows', async () => {
    const { doc, finished } = openDocument(meta);
    // Fill the page to just above where one more row and the total fit.
    doc.y = doc.page.height - doc.page.margins.bottom - 40;
    table(doc, [{ label: 'Item', width: 500 }], [['Last row A'], ['Last row B']], ['Total']);
    finishDocument(doc, { running: 'r', footer: 'f' });
    const text = pdfText(await finished);
    const lastPage = text.lastIndexOf('Page 1 of 2');
    // Both rows went over with the total.
    expect(text.indexOf('Last row A')).toBeGreaterThan(lastPage);
    expect(text.indexOf('Total')).toBeGreaterThan(lastPage);
  });

  it('says when a document was made in the business’s time zone', () => {
    const at = new Date('2026-07-01T23:30:00Z');
    expect(generatedText(at, 'Sam', { locale: 'en-GB', timezone: 'Europe/London' })).toBe(
      'Generated 2 Jul 2026, 00:30 by Sam',
    );
    // A zone the runtime does not know falls back to UTC, and says so.
    expect(generatedText(at, 'Sam', { locale: 'en-GB', timezone: 'Nowhere/Invented' })).toBe(
      'Generated 2026-07-01 23:30 UTC by Sam',
    );
  });
});

describe('a table cell longer than its column', () => {
  it('wraps rather than cutting the text short', async () => {
    const { doc, finished } = openDocument(meta);
    const long = 'Invented Wholesale Provisions of the Northern Quarter';
    table(
      doc,
      [
        { label: 'Shop', width: 60 },
        { label: 'Amount', width: 80, align: 'right' },
      ],
      [[long, '1.00']],
    );
    finishDocument(doc, { running: 'r', footer: 'f' });
    const text = pdfText(await finished)
      .join(' ')
      .replace(/\s+/g, ' ');
    expect(text).toContain(long);
    expect(text).not.toContain('…');
  });
});
