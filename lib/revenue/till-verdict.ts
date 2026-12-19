/**
 * How a till check came out, in words (migration 0047): the difference is
 * the cash counted less what the till should hold.
 */
export function tillVerdictText(differenceCents: number, format: (cents: number) => string) {
  if (differenceCents > 0) return `Over by ${format(differenceCents)}`;
  if (differenceCents < 0) return `Short by ${format(-differenceCents)}`;
  return 'Balanced';
}
