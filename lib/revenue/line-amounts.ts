import { moneyCents } from './schemas';

/**
 * The kinds of counter sales a shop counts separately at close, as a form
 * carries them. Free of database code, so the entry form can use it too.
 *
 * A shop that counts, say, Window and Floor has a counter figure that is
 * their sum. A shop with no lines counts one figure.
 */

export interface RevenueLine {
  readonly id: number;
  readonly name: string;
  /** The sales tax a new day's takings on it include (migration 0046), if any. */
  readonly tax?: { readonly name: string; readonly percent: number };
  /**
   * Takings held for others, such as tips (migration 0053): counted with
   * the day but not revenue.
   */
  readonly held?: true;
}

/** One line's amount on a day. */
export interface CounterLineAmount {
  readonly lineId: number;
  readonly amountCents: number;
}

/** The form field that carries one line's amount. */
export function lineField(lineId: number): string {
  return `line-${lineId}`;
}

const lineAmount = moneyCents.refine((cents) => cents >= 0, 'An amount cannot be negative.');

/**
 * Reads every line's amount from a submitted form, and their total.
 *
 * Every line must be given, zero included: a day is counted in all its lines
 * or not at all, so a blank is a mistake to point at, not a zero to assume.
 * Errors are keyed by each line's field, so the form can show them in place.
 */
export function readCounterLines(
  lines: readonly RevenueLine[],
  read: (field: string) => FormDataEntryValue | null,
):
  | { ok: true; amounts: CounterLineAmount[]; totalCents: number }
  | { ok: false; fieldErrors: Record<string, string> } {
  const amounts: CounterLineAmount[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const line of lines) {
    const field = lineField(line.id);
    const parsed = lineAmount.safeParse(read(field) ?? '');
    if (parsed.success) amounts.push({ lineId: line.id, amountCents: parsed.data });
    else fieldErrors[field] = `${line.name}: ${parsed.error.issues[0]!.message}`;
  }
  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, amounts, totalCents: amounts.reduce((sum, a) => sum + a.amountCents, 0) };
}
