/**
 * The rule that decides whether two names are the same thing.
 *
 * Shared deliberately: it keys the reference data that answers "is this the
 * same buyer, brand or product name". If two copies of it ever drifted, the same name
 * entered two ways would produce two rows with two balances, which is the
 * duplicate-debtor problem the credit ledger exists to avoid. One definition
 * means they cannot drift.
 *
 * Deliberately conservative: trim, collapse runs of whitespace, casefold.
 * Nothing about punctuation or accents, because deciding that "Marcus-M" and
 * "Marcus M" are one person is a judgement the shop should make explicitly by
 * merging them, not one this function should make silently.
 *
 * Changing this function is a data migration, not a code change. Every
 * normalized_key already stored was computed with the current rule, so editing
 * it desynchronises stored keys from computed ones: lookups miss, resolution
 * inserts a second row, and the duplicates this exists to prevent reappear —
 * silently, because both rows look correct on their own. A change has to come
 * with a migration that recomputes every key and merges the collisions it
 * creates.
 */
export function normalizeKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}
