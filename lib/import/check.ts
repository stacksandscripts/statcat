import { normalizeKey } from '@/lib/normalize';
import {
  businessDate,
  hasControlCharacter,
  moneyCents,
  NO_CONTROL_MESSAGE,
} from '@/lib/revenue/schemas';
import { NOTES_MAX } from '@/lib/text-limits';
import type { CounterLineAmount, RevenueLine } from '@/lib/revenue/line-amounts';
import { parseCsv } from './csv';
import { centsToDecimal } from '@/lib/money';

/**
 * Checking a CSV file before anything in it is saved.
 *
 * Two kinds of file can be imported: a shop's daily counter revenue, and its
 * expenses. Every row is checked and every problem is listed, with the line of
 * the file it is on, so the whole file can be fixed in one pass. Nothing is
 * saved unless the file has no problems at all; the database then checks
 * every row again as it is written (lib/import/save.ts).
 *
 * Nothing is created from a file: a category, payee or staff name must already
 * be on the Lists page, so a typo cannot become a new category.
 *
 * Free of database and framework code. The names it checks against are passed
 * in, read for the shop the file is for.
 */

export type ImportKind = 'revenue' | 'expenses';

export const IMPORT_KINDS: readonly ImportKind[] = ['revenue', 'expenses'];

export const IMPORT_LABEL: Record<ImportKind, string> = {
  revenue: 'Daily revenue',
  expenses: 'Expenses',
};

/** The largest file accepted, in bytes. Well under the 1 MB a form may send. */
export const MAX_IMPORT_BYTES = 512 * 1024;

/** The most rows one file may hold. About five years of days for one shop. */
export const MAX_IMPORT_ROWS = 2000;

export interface ImportCategory {
  readonly id: number;
  readonly name: string;
  /** An expense here is pay, and names one of the staff rather than a payee. */
  readonly paysStaff: boolean;
}

export interface ImportPayee {
  readonly id: number;
  readonly name: string;
  readonly categoryIds: readonly number[];
}

export interface ImportStaff {
  readonly id: number;
  readonly name: string;
}

/** What a file is checked against: the shop's lines, the lists, and its recorded days. */
export interface ImportContext {
  readonly lines: readonly RevenueLine[];
  readonly categories: readonly ImportCategory[];
  readonly payees: readonly ImportPayee[];
  readonly staff: readonly ImportStaff[];
  /** Days the shop already has counter revenue for (not voided), as YYYY-MM-DD. */
  readonly recordedDays: ReadonlySet<string>;
}

/** One problem, on a line of the file, or with the file as a whole (line null). */
export interface ImportProblem {
  readonly line: number | null;
  readonly message: string;
}

export interface RevenueImportRow {
  readonly line: number;
  readonly businessDate: string;
  readonly amountCents: number;
  readonly lines: readonly CounterLineAmount[];
  readonly notes: string | null;
}

export interface ExpenseImportRow {
  readonly line: number;
  readonly businessDate: string;
  readonly amountCents: number;
  readonly categoryId: number;
  readonly categoryName: string;
  readonly staffId: number | null;
  readonly payeeId: number | null;
  readonly paidTo: string;
  readonly notes: string | null;
}

export type ImportCheck =
  | {
      readonly kind: 'revenue';
      readonly problems: ImportProblem[];
      readonly rows: RevenueImportRow[];
    }
  | {
      readonly kind: 'expenses';
      readonly problems: ImportProblem[];
      readonly rows: ExpenseImportRow[];
    };

const DATE = 'date';
const AMOUNT = 'amount';
const NOTES = 'notes';
const CATEGORY = 'category';
const PAID_TO = 'paid to';

/** The columns a template has, in order. A shop that counts in lines has one per line. */
export function templateHeaders(kind: ImportKind, lines: readonly RevenueLine[]): string[] {
  if (kind === 'expenses') return ['Date', 'Category', 'Paid to', 'Amount', 'Notes'];
  if (lines.length === 0) return ['Date', 'Amount', 'Notes'];
  return ['Date', ...lines.map((line) => line.name), 'Notes'];
}

const notesText = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

function firstIssue(result: { success: false; error: { issues: { message: string }[] } }): string {
  return result.error.issues[0]?.message ?? 'Not valid.';
}

/** Reads and checks a whole file. */
export function checkImport(kind: ImportKind, text: string, context: ImportContext): ImportCheck {
  const empty: ImportCheck =
    kind === 'revenue' ? { kind, problems: [], rows: [] } : { kind, problems: [], rows: [] };
  const fail = (message: string): ImportCheck => ({
    ...empty,
    problems: [{ line: null, message }],
  });

  const parsed = parseCsv(text);
  if (!parsed.ok) return fail(parsed.error);

  // Blank lines, and lines of empty cells a spreadsheet leaves, are skipped.
  const numbered = parsed.rows
    .map((cells, index) => ({ line: index + 1, cells }))
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ''));
  const [header, ...body] = numbered;
  if (!header) return fail('The file is empty. Download the template and fill it in.');
  if (body.length === 0) return fail('The file has a heading row but no entries under it.');
  if (body.length > MAX_IMPORT_ROWS) {
    return fail(
      `The file has ${body.length} entries. Split it into files of up to ${MAX_IMPORT_ROWS}.`,
    );
  }

  const columns = header.cells.map((cell) => normalizeKey(cell));
  const expected = templateHeaders(kind, context.lines);
  const allowed = new Set(expected.map(normalizeKey));
  // A shop that counts in lines may also give the day's total, as a check.
  if (kind === 'revenue' && context.lines.length > 0) allowed.add(AMOUNT);

  const headerProblems: ImportProblem[] = [];
  const seen = new Set<string>();
  for (const [index, column] of columns.entries()) {
    if (column === '') {
      headerProblems.push({
        line: header.line,
        message: `Column ${index + 1} has no heading. Remove it, or use the template's headings.`,
      });
    } else if (!allowed.has(column)) {
      headerProblems.push({
        line: header.line,
        message: `"${header.cells[index]!.trim()}" is not a column this file can have. The columns are: ${expected.join(', ')}.`,
      });
    } else if (seen.has(column)) {
      headerProblems.push({
        line: header.line,
        message: `"${header.cells[index]!.trim()}" is there twice.`,
      });
    }
    seen.add(column);
  }
  for (const name of expected) {
    if (normalizeKey(name) !== NOTES && !seen.has(normalizeKey(name))) {
      headerProblems.push({ line: header.line, message: `The "${name}" column is missing.` });
    }
  }
  if (headerProblems.length > 0) return { ...empty, problems: headerProblems };

  const cellOf = (cells: string[], name: string): string => {
    const index = columns.indexOf(name);
    return index === -1 ? '' : (cells[index] ?? '');
  };

  const problems: ImportProblem[] = [];
  for (const { line, cells } of body) {
    if (cells.length > columns.length && cells.slice(columns.length).some((c) => c.trim())) {
      problems.push({ line, message: 'This line has more values than there are columns.' });
    }
  }

  const readDate = (line: number, cells: string[]): string | null => {
    const raw = cellOf(cells, DATE).trim();
    if (raw === '') {
      problems.push({ line, message: 'Date: enter the date, as YYYY-MM-DD.' });
      return null;
    }
    const result = businessDate.safeParse(raw);
    if (!result.success) {
      problems.push({
        line,
        message: `Date: "${raw}" is not a date in YYYY-MM-DD form, like 2026-03-31.`,
      });
      return null;
    }
    return result.data;
  };

  const readMoney = (line: number, label: string, raw: string): number | null => {
    const result = moneyCents.safeParse(raw.trim());
    if (!result.success) {
      problems.push({ line, message: `${label}: ${firstIssue(result)}` });
      return null;
    }
    return result.data;
  };

  const readNotes = (line: number, cells: string[]): string | null | undefined => {
    const notes = notesText(cellOf(cells, NOTES));
    if (notes && notes.length > NOTES_MAX) {
      problems.push({ line, message: `Notes must be ${NOTES_MAX} characters or fewer.` });
      return undefined;
    }
    if (notes && hasControlCharacter(notes)) {
      problems.push({ line, message: `Notes: ${NO_CONTROL_MESSAGE}` });
      return undefined;
    }
    return notes;
  };

  if (kind === 'revenue') {
    const rows: RevenueImportRow[] = [];
    const firstLineFor = new Map<string, number>();
    for (const { line, cells } of body) {
      const date = readDate(line, cells);
      const notes = readNotes(line, cells);
      let amountCents: number | null = null;
      const amounts: CounterLineAmount[] = [];
      let complete = true;

      if (context.lines.length === 0) {
        amountCents = readMoney(line, 'Amount', cellOf(cells, AMOUNT));
        if (amountCents !== null && amountCents < 0) {
          problems.push({ line, message: 'Amount: revenue cannot be negative.' });
          amountCents = null;
        }
      } else {
        for (const counterLine of context.lines) {
          const cents = readMoney(
            line,
            counterLine.name,
            cellOf(cells, normalizeKey(counterLine.name)),
          );
          if (cents === null) {
            complete = false;
          } else if (cents < 0) {
            problems.push({ line, message: `${counterLine.name}: an amount cannot be negative.` });
            complete = false;
          } else {
            amounts.push({ lineId: counterLine.id, amountCents: cents });
          }
        }
        if (complete) {
          amountCents = amounts.reduce((sum, amount) => sum + amount.amountCents, 0);
          const total = cellOf(cells, AMOUNT).trim();
          if (total !== '') {
            const given = readMoney(line, 'Amount', total);
            if (given !== null && given !== amountCents) {
              problems.push({
                line,
                message: `Amount: the lines add up to ${centsToDecimal(amountCents)}, not ${centsToDecimal(given)}.`,
              });
            }
          }
        }
      }

      if (date) {
        const earlier = firstLineFor.get(date);
        if (earlier !== undefined) {
          problems.push({
            line,
            message: `Date: ${date} is also on line ${earlier}. A day is recorded once.`,
          });
        } else {
          firstLineFor.set(date, line);
          if (context.recordedDays.has(date)) {
            problems.push({
              line,
              message: `Date: ${date} already has counter revenue recorded. Correct it on the Corrections page instead.`,
            });
          }
        }
      }

      if (date && amountCents !== null && notes !== undefined) {
        rows.push({ line, businessDate: date, amountCents, lines: amounts, notes });
      }
    }
    return { kind, problems: sortProblems(problems), rows: problems.length > 0 ? [] : rows };
  }

  const categoryByKey = new Map(context.categories.map((c) => [normalizeKey(c.name), c]));
  const payeeByKey = new Map(context.payees.map((p) => [normalizeKey(p.name), p]));
  const staffByKey = new Map(context.staff.map((s) => [normalizeKey(s.name), s]));

  const rows: ExpenseImportRow[] = [];
  for (const { line, cells } of body) {
    const date = readDate(line, cells);
    const notes = readNotes(line, cells);

    let amountCents: number | null = null;
    const amountRaw = cellOf(cells, AMOUNT);
    amountCents = readMoney(line, 'Amount', amountRaw);
    if (amountCents !== null && amountCents <= 0) {
      problems.push({ line, message: 'Amount: an expense must be greater than zero.' });
      amountCents = null;
    }

    const categoryName = cellOf(cells, CATEGORY).trim();
    const category = categoryName ? categoryByKey.get(normalizeKey(categoryName)) : undefined;
    if (!categoryName) {
      problems.push({ line, message: 'Category: enter the expense category.' });
    } else if (!category) {
      problems.push({
        line,
        message: `Category: there is no category called "${categoryName}". Add it on the Lists page first, or use one that is there.`,
      });
    }

    const paidTo = cellOf(cells, PAID_TO).trim();
    let staffId: number | null = null;
    let payeeId: number | null = null;
    let paidOk = false;
    if (category) {
      if (!paidTo) {
        problems.push({
          line,
          message: category.paysStaff
            ? 'Paid to: enter who was paid, as named in Staff on the Lists page.'
            : 'Paid to: enter who was paid, as named in Payees on the Lists page.',
        });
      } else if (category.paysStaff) {
        const person = staffByKey.get(normalizeKey(paidTo));
        if (person) {
          staffId = person.id;
          paidOk = true;
        } else {
          problems.push({
            line,
            message: `Paid to: there is no one called "${paidTo}" in Staff. Add them on the Lists page first.`,
          });
        }
      } else {
        const payee = payeeByKey.get(normalizeKey(paidTo));
        if (!payee) {
          problems.push({
            line,
            message: `Paid to: there is no payee called "${paidTo}". Add them on the Lists page first.`,
          });
        } else if (!payee.categoryIds.includes(category.id)) {
          problems.push({
            line,
            message: `Paid to: ${payee.name} is not paid under ${category.name}. Tag them with it on the Lists page, or check the category.`,
          });
        } else {
          payeeId = payee.id;
          paidOk = true;
        }
      }
    }

    if (date && amountCents !== null && category && paidOk && notes !== undefined) {
      rows.push({
        line,
        businessDate: date,
        amountCents,
        categoryId: category.id,
        categoryName: category.name,
        staffId,
        payeeId,
        paidTo,
        notes,
      });
    }
  }
  return { kind, problems: sortProblems(problems), rows: problems.length > 0 ? [] : rows };
}

function sortProblems(problems: ImportProblem[]): ImportProblem[] {
  // Stable: a line's problems stay in column order.
  return problems
    .map((problem, index) => ({ problem, index }))
    .sort((a, b) => (a.problem.line ?? 0) - (b.problem.line ?? 0) || a.index - b.index)
    .map(({ problem }) => problem);
}
