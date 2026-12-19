/**
 * Sales from a count kept in the browser until they are saved: what was typed
 * beside each product, by the row's key ("12", or "12:3" for a variant).
 *
 * Read back with care. Whatever is in the browser's storage under the draft's
 * name is not ours to trust: anything that is not a plain set of typed fields
 * is no draft, and the count starts empty.
 */
export interface CountSalesTyped {
  left?: string;
  given?: string;
  damaged?: string;
  price?: string;
}

const FIELDS = ['left', 'given', 'damaged', 'price'] as const;

export function readCountSalesDraft(stored: string | null): Record<string, CountSalesTyped> | null {
  if (!stored) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const draft: Record<string, CountSalesTyped> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!/^\d{1,15}(:\d{1,15})?$/.test(key)) continue;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const entry: CountSalesTyped = {};
    for (const field of FIELDS) {
      const typed = (value as Record<string, unknown>)[field];
      if (typeof typed === 'string' && typed.length <= 40) entry[field] = typed;
    }
    if (entry.left?.trim() || entry.given?.trim() || entry.damaged?.trim()) draft[key] = entry;
  }
  return Object.keys(draft).length > 0 ? draft : null;
}
