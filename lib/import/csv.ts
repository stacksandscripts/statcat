/**
 * Reading a CSV file someone uploads to import.
 *
 * Small on purpose: comma-separated, fields optionally in double quotes with
 * a doubled quote inside one, lines ending in LF or CRLF, and the byte-order
 * mark Excel puts at the start of a "CSV UTF-8" file. That is what Excel,
 * Numbers, Sheets and LibreOffice write, and what the template downloads as.
 *
 * Free of database and framework code, so it is tested on its own.
 */

export type CsvResult =
  { readonly ok: true; readonly rows: string[][] } | { readonly ok: false; readonly error: string };

export function parseCsv(text: string): CsvResult {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  /** Inside a quoted value. */
  let quoted = false;
  /** A quoted value just closed: only a comma or the end of the line may follow. */
  let closed = false;
  let line = 1;
  let openedOn = 0;

  const endField = () => {
    row.push(field);
    field = '';
    closed = false;
  };

  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char !== '"') {
        if (char === '\n') line++;
        field += char;
      } else if (input[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (char === ',') {
      endField();
    } else if (char === '\n' || (char === '\r' && input[i + 1] === '\n')) {
      if (char === '\r') i++;
      endField();
      rows.push(row);
      row = [];
      line++;
    } else if (closed) {
      return { ok: false, error: `Line ${line} has text after a closing quote mark.` };
    } else if (char === '"') {
      if (field.length > 0) {
        return { ok: false, error: `Line ${line} has a quote mark in the middle of a value.` };
      }
      quoted = true;
      openedOn = line;
    } else {
      field += char;
    }
  }
  if (quoted) {
    return { ok: false, error: `A quote mark opened on line ${openedOn} is never closed.` };
  }
  // The last line, unless the file ended with a newline.
  if (field.length > 0 || row.length > 0 || closed) {
    endField();
    rows.push(row);
  }
  return { ok: true, rows };
}
