'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { savedTo } from '@/lib/shops/label';
import { useShopName } from './shop-field';

/** Where a form shows a field's own message, beside its input. */
const PLACED = '.error';

/**
 * The field messages a form has no place for: those that do not already stand
 * as an error inside the same form. A form that places every field's message
 * shows nothing more here; one that places none shows them all.
 */
export function unplacedMessages(
  fieldErrors: Record<string, string> | undefined,
  placed: readonly string[],
  error?: string,
): string[] {
  if (!fieldErrors) return [];
  const shown = new Set(placed.map((text) => text.trim()));
  if (error) shown.add(error.trim());
  const left: string[] = [];
  for (const message of Object.values(fieldErrors)) {
    const text = message.trim();
    if (text && !shown.has(text) && !left.includes(text)) left.push(text);
  }
  return left;
}

/**
 * The answer to a save, under the form.
 *
 * A refusal the server gives for one field is shown beside that field when
 * the form has a place for it. Where it has none, it is shown here, so a
 * refusal is never silent: a credit payment typed as "12,50" used to be
 * refused with no word on the page, and Save seemed to do nothing.
 */
// `exactOptionalPropertyTypes` is on, so an explicitly-undefined prop must be
// allowed in the type, not merely omitted.
export function FormMessage({
  error,
  ok,
  saved,
  fieldErrors,
}: {
  error?: string | undefined;
  ok?: boolean | undefined;
  /** What was saved, from the form (see useEntryForm). */
  saved?: string | null | undefined;
  /** The server's messages by field; any the form does not show are shown here. */
  fieldErrors?: Record<string, string> | undefined;
}) {
  // Every form this is shown under saves into the shop, so the confirmation
  // says which one.
  const shopName = useShopName();
  const marker = useRef<HTMLSpanElement>(null);
  const [unplaced, setUnplaced] = useState<string[]>([]);

  useLayoutEffect(() => {
    const own = marker.current;
    const scope = own?.closest('form') ?? own?.parentElement ?? null;
    const placed = scope
      ? Array.from(scope.querySelectorAll(PLACED))
          .filter((element) => !element.hasAttribute('data-form-message'))
          .map((element) => element.textContent ?? '')
      : [];
    const next = unplacedMessages(fieldErrors, placed, error);
    setUnplaced((current) =>
      current.length === next.length && current.every((text, i) => text === next[i])
        ? current
        : next,
    );
  }, [fieldErrors, error]);

  const markerSpan = <span ref={marker} hidden />;
  if (error || unplaced.length > 0) {
    return (
      <>
        {markerSpan}
        <p className="error" role="alert" data-form-message="" tabIndex={-1}>
          {[error, ...unplaced].filter(Boolean).join(' ')}
        </p>
      </>
    );
  }
  if (ok) {
    return (
      <>
        {markerSpan}
        <p className="success" role="status">
          {savedTo(shopName, saved ?? null)}
        </p>
      </>
    );
  }
  return markerSpan;
}
