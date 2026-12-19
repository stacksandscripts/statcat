/**
 * A return's refund, worked out as the database does (migration 0029), so a
 * form can show it before saving. No database here: the browser imports it.
 */

/** What has come back of a line so far, and what was refunded for it. */
export interface LineReturned {
  quantity: number;
  refundCents: number;
  refundTaxCents: number;
}

/**
 * The refund for `quantity` more of a line, as the database works it out
 * (enforce_sale_return): the share of the line returned so far, rounded half
 * up, less what earlier returns refunded. For the form to show before saving.
 */
export function refundFor(
  line: { quantity: number; totalCents: number; taxCents: number },
  before: LineReturned,
  quantity: number,
): { cents: number; taxCents: number } {
  const share = (total: number, n: number) => {
    // Half up on exact integers: (2·total·n + qty) div (2·qty), for total ≥ 0.
    const num = 2n * BigInt(total) * BigInt(n) + BigInt(line.quantity);
    return Number(num / (2n * BigInt(line.quantity)));
  };
  const upTo = before.quantity + quantity;
  return {
    cents: share(line.totalCents, upTo) - before.refundCents,
    taxCents: share(line.taxCents, upTo) - before.refundTaxCents,
  };
}
