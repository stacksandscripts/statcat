import { inflateSync } from 'node:zlib';

/**
 * The standard fonts use WinAnsi, which agrees with Latin-1 except in
 * 0x80–0x9F. These are the ones a report can contain.
 */
const WIN_ANSI: Record<number, string> = {
  0x80: '€',
  0x85: '…',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
};

/** A deflated stream's text, or null for one that is not deflated. */
function inflated(bytes: Buffer): string | null {
  try {
    return inflateSync(bytes).toString('latin1');
  } catch {
    return null;
  }
}

/** UTF-16BE hex, as a ToUnicode map writes a character, to a string. */
function utf16(hex: string): string {
  const units: number[] = [];
  for (let i = 0; i + 4 <= hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
  return String.fromCharCode(...units);
}

/** A ToUnicode CMap: glyph code (as four hex digits, lower case) to text. */
function toUnicode(cmap: string): Map<string, string> {
  const map = new Map<string, string>();
  const code = (n: number) => n.toString(16).padStart(4, '0');
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const entry of block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F\s]+>)/g,
    )) {
      const from = parseInt(entry[1]!, 16);
      const to = parseInt(entry[2]!, 16);
      const target = entry[3]!;
      if (target.startsWith('[')) {
        // A ligature maps to more than one character: <0074 0074> is "tt".
        const values = [...target.matchAll(/<([0-9a-fA-F\s]*)>/g)].map((m) =>
          m[1]!.replace(/\s+/g, ''),
        );
        values.forEach((value, i) => map.set(code(from + i), utf16(value)));
      } else {
        const base = target.slice(1, -1).replace(/\s+/g, '');
        for (let n = from; n <= to; n++) {
          const last = parseInt(base.slice(-4), 16) + (n - from);
          map.set(code(n), utf16(base.slice(0, -4) + last.toString(16).padStart(4, '0')));
        }
      }
    }
  }
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const entry of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      map.set(entry[1]!.toLowerCase().padStart(4, '0'), utf16(entry[2]!));
    }
  }
  return map;
}

/**
 * The text a pdfkit document draws, one string per drawn run, in order.
 *
 * pdfkit writes each run as hex inside a `[...] TJ` array, in a deflated
 * content stream, with kerning numbers between the pieces. With one of the
 * fourteen standard fonts the hex is WinAnsi bytes; with an embedded font
 * (lib/pdf/kit.ts) it is two-byte glyph codes, read back through the font's
 * ToUnicode map, chosen by the `Tf` operator before the run. That is all
 * this reads; it is a test helper for our own output, not a PDF parser.
 */
export function pdfText(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');

  // Every object, by number, with its stream inflated when it has one.
  const objects = new Map<string, { dict: string; stream: string | null }>();
  for (const object of raw.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) {
    const body = object[2]!;
    const at = body.search(/stream\r?\n/);
    if (at === -1) {
      objects.set(object[1]!, { dict: body, stream: null });
      continue;
    }
    const data = /stream\r?\n([\s\S]*?)\nendstream/.exec(body);
    objects.set(object[1]!, {
      dict: body.slice(0, at),
      stream: data ? inflated(Buffer.from(data[1]!, 'latin1')) : null,
    });
  }

  // Font resource names (F1, F2...) to their ToUnicode maps. pdfkit numbers
  // fonts once per document, so a name means the same font on every page.
  const fonts = new Map<string, Map<string, string>>();
  for (const resources of raw.matchAll(/\/Font\s*<<([\s\S]*?)>>/g)) {
    for (const ref of resources[1]!.matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const font = objects.get(ref[2]!);
      const unicode = font && /\/ToUnicode\s+(\d+) 0 R/.exec(font.dict);
      const cmap = unicode && objects.get(unicode[1]!)?.stream;
      if (cmap) fonts.set(ref[1]!, toUnicode(cmap));
    }
  }

  const runs: string[] = [];
  // pdfkit ends each stream's bytes with "\nendstream". The bytes are not
  // trimmed of a carriage return before it: deflated data ends with any byte,
  // 0x0D included, and taking that byte for a line ending dropped the page's
  // text about one PDF in 256.
  for (const stream of raw.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
    const content = inflated(Buffer.from(stream[1]!, 'latin1'));
    if (content === null) continue; // an image stream, not page content
    let font: Map<string, string> | undefined;
    for (const op of content.matchAll(/\/(\w+)\s+[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ/g)) {
      if (op[1] !== undefined) {
        font = fonts.get(op[1]);
        continue;
      }
      const hex = [...op[2]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((m) => m[1]).join('');
      if (font) {
        let text = '';
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          text += font.get(hex.slice(i, i + 4).toLowerCase()) ?? '�';
        }
        runs.push(text);
      } else {
        runs.push(
          [...Buffer.from(hex, 'hex')].map((b) => WIN_ANSI[b] ?? String.fromCharCode(b)).join(''),
        );
      }
    }
  }
  return runs;
}
