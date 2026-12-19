/**
 * A stock count kept in the browser until it is saved: what was typed beside
 * each product, by the row's key ("12", or "12:3" for a variant).
 *
 * Read back with care. Whatever is in the browser's storage under the draft's
 * name is not ours to trust: anything that is not a plain set of typed counts
 * is no draft, and the count starts empty.
 */
export function readDraft(stored: string | null): Record<string, string> | null {
  if (!stored) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const counts: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string' && value.trim() !== '') counts[key] = value;
  }
  return counts;
}
