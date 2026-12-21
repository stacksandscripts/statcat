/**
 * How many filters are on, beside the word "Filters" on a folded filter
 * panel: the number for the eye, and the sentence for a screen reader.
 * Nothing when none is on.
 */
export function FilterCount({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <>
      <span className="search-filter-count" aria-hidden="true">
        {count}
      </span>
      <span className="visually-hidden">
        {count} active {count === 1 ? 'filter' : 'filters'}
      </span>
    </>
  );
}
