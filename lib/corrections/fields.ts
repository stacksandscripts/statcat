import { formatCents, parseMoneyToCents, type MoneyFormat } from '@/lib/money';

/**
 * The fields of a correction form, and what a correction would change.
 *
 * Pure, so the review step in the browser and the tests share it: what the
 * person confirms is computed by the same code the tests prove.
 */

export type FieldType = 'money' | 'integer' | 'text' | 'date' | 'select';

export interface FieldSpec {
  /** The form field's name, as the action reads it. */
  readonly name: string;
  readonly label: string;
  readonly type: FieldType;
  /** The value recorded now, as the input holds it. */
  readonly value: string;
  readonly required?: boolean;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** Spans the form's full width, as notes do. */
  readonly wide?: boolean;
}

export interface Change {
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

const EMPTY = '—';

/** A value as the review shows it. Unreadable money is shown as typed. */
export function display(field: FieldSpec, raw: string, format: MoneyFormat): string {
  const value = raw.trim();
  if (!value) return EMPTY;
  if (field.type === 'money') {
    const parsed = parseMoneyToCents(value);
    return parsed.ok ? formatCents(parsed.cents, format) : value;
  }
  if (field.type === 'select') {
    return field.options?.find((option) => option.value === value)?.label ?? value;
  }
  return value;
}

/** Whether two values mean the same thing: "12" and "12.00" are one amount. */
function same(field: FieldSpec, a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (field.type === 'money') {
    const x = parseMoneyToCents(left);
    const y = parseMoneyToCents(right);
    if (x.ok && y.ok) return x.cents === y.cents;
  }
  if (field.type === 'integer' && left !== '' && right !== '') {
    return Number(left) === Number(right);
  }
  return left === right;
}

/**
 * Every field whose value would change, before and after, in form order. An
 * empty list means the correction changes nothing, and is not offered.
 */
export function describeChanges(
  fields: readonly FieldSpec[],
  read: (name: string) => string,
  format: MoneyFormat,
): Change[] {
  return fields
    .filter((field) => !same(field, field.value, read(field.name)))
    .map((field) => ({
      label: field.label,
      before: display(field, field.value, format),
      after: display(field, read(field.name), format),
    }));
}

/**
 * The sum of money fields, in cents, or null if one cannot be read. For a
 * shop that counts in lines, whose day's figure is the sum of its lines.
 */
export function sumMoney(
  fields: readonly FieldSpec[],
  read: (name: string) => string,
): number | null {
  let total = 0;
  for (const field of fields) {
    const raw = read(field.name).trim();
    if (!raw) continue;
    const parsed = parseMoneyToCents(raw);
    if (!parsed.ok) return null;
    total += parsed.cents;
  }
  return total;
}
