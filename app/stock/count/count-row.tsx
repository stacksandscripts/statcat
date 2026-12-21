import type { ReactNode } from 'react';

/** What a row of either count table is known by. */
interface Counted {
  readonly label: string;
  readonly variantLabel: string | null | undefined;
}

/**
 * Whether a product is one the filter box asks for: every word typed is
 * somewhere in its name or its variant's. The stock count and the sales from
 * a count each matched this for themselves.
 */
export function matchesFilter(row: Counted, filter: string): boolean {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${row.label} ${row.variantLabel ?? ''}`.toLowerCase();
  return terms.every((term) => text.includes(term));
}

/**
 * The start of a row in a count table: the product, as the label of the
 * row's first field, and what the books say is on hand.
 */
export function CountRowHead({
  fieldId,
  row,
  books,
}: {
  /** The id of the row's first input, which the product's name labels. */
  fieldId: string;
  row: Counted;
  /** What the books say is on hand, already written out. */
  books: ReactNode;
}) {
  return (
    <>
      <th scope="row">
        <label htmlFor={fieldId}>
          {row.label}
          {row.variantLabel ? <span className="muted"> · {row.variantLabel}</span> : null}
        </label>
      </th>
      <td className="numeric stocktake-books" data-label="By the books">
        {books}
      </td>
    </>
  );
}
