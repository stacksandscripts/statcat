/**
 * How late what is owed is, in the bands an accountant reads: not yet due,
 * then 30, 60 and 90 days. One copy of the limits and the wording, for what
 * buyers owe the shop (invoices, statements) and what the shop owes its
 * suppliers (bills); each kept its own, which agreed only by care.
 */
export const AGE_BAND_LABELS = [
  'Not yet due',
  '1–30 days late',
  '31–60 days late',
  '61–90 days late',
  'Over 90 days late',
] as const;

/** Which band an amount falls in, from its whole days past due: 0 is not yet due, 4 is over 90. */
export function ageBand(daysLate: number): 0 | 1 | 2 | 3 | 4 {
  if (daysLate <= 0) return 0;
  if (daysLate <= 30) return 1;
  if (daysLate <= 60) return 2;
  if (daysLate <= 90) return 3;
  return 4;
}
