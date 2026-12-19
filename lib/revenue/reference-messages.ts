/**
 * What to say when a name someone adds already answers to a row.
 *
 * A merged name answers to the row that absorbed it (second review, M3), and
 * saying only "already on the list" would send them looking for a name the
 * list no longer shows.
 */
export function alreadyListed(name: string, mergedInto?: string): string {
  return mergedInto === undefined
    ? `${name} is already on the list.`
    : `${name} was merged into ${mergedInto}. Choose ${mergedInto} instead.`;
}
