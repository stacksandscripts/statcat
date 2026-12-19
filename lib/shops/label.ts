/**
 * A label naming the shop an entry goes to, for the button that saves it.
 *
 * The last thing read before tapping is where the entry will land, which is
 * the moment a wrong shop can still be caught. With one shop (null) there is
 * nowhere else it could go, and the label is left as it was.
 */
export function withShop(label: string, shopName: string | null): string {
  return shopName ? `${label} at ${shopName}` : label;
}

/**
 * The confirmation after a save, naming the shop it went to and, when the form
 * says, what was saved ("Expense of $42.10 (Supplies) saved to North.").
 */
export function savedTo(shopName: string | null, what: string | null = null): string {
  if (what) return shopName ? `${what} saved to ${shopName}.` : `${what} saved.`;
  return shopName ? `Saved to ${shopName}.` : 'Saved.';
}
