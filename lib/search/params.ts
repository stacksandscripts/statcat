import { isValidDate } from '@/lib/reporting/range';
import { isEntryKind, type EntryKind } from './queries';

/**
 * Turning a query string into a search.
 *
 * These values arrive in a URL that people edit, bookmark and share, so a
 * malformed one falls back rather than erroring — the same rule the report
 * range follows.
 *
 * Where search deliberately differs from reports: the default range is the
 * whole history, not the last thirty days. Finding an entry from a year ago is
 * the entire reason this screen exists, and a default that excluded it would
 * make the feature answer "nothing found" to the question it was built for.
 */

/** Wide enough to mean "everything", without an open-ended comparison. */
export const EARLIEST = '1970-01-01';
export const LATEST = '2999-12-31';

/** Long enough for a sentence from a note, short enough to bound the parse. */
export const MAX_QUERY_LENGTH = 200;

export interface SearchRequest {
  query: string;
  from: string;
  to: string;
  /** Empty means every kind, which is what an unfiltered search should do. */
  kinds: EntryKind[];
  /** Set when the request was adjusted, so the page can say why. */
  notice?: string;
}

export interface SearchParamsInput {
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** Repeated checkboxes arrive as an array, a single one as a string. */
  kind?: string | string[] | undefined;
}

export function resolveSearchRequest(params: SearchParamsInput): SearchRequest {
  const query = (params.q ?? '').trim().slice(0, MAX_QUERY_LENGTH);

  let from = params.from && isValidDate(params.from) ? params.from : EARLIEST;
  let to = params.to && isValidDate(params.to) ? params.to : LATEST;
  let notice: string | undefined;

  if (from > to) {
    // Reversed dates are a slip rather than an intent, and running them would
    // return nothing at all — indistinguishable from the entry not existing.
    [from, to] = [to, from];
    notice = 'The start and end dates were the wrong way round, so they have been swapped.';
  }

  const requested =
    params.kind === undefined ? [] : Array.isArray(params.kind) ? params.kind : [params.kind];
  // An unknown kind is dropped rather than rejected: a stale bookmark should
  // still search, just without the filter it named.
  const kinds = [...new Set(requested.filter(isEntryKind))];

  return notice === undefined ? { query, from, to, kinds } : { query, from, to, kinds, notice };
}

/** Rebuilds the query string, so filters compose instead of replacing each other. */
export function searchHref(request: SearchRequest, overrides: Partial<SearchRequest> = {}): string {
  const merged = { ...request, ...overrides };
  const parts: string[] = [];
  if (merged.query !== '') parts.push(`q=${encodeURIComponent(merged.query)}`);
  if (merged.from !== EARLIEST) parts.push(`from=${merged.from}`);
  if (merged.to !== LATEST) parts.push(`to=${merged.to}`);
  for (const kind of merged.kinds) parts.push(`kind=${kind}`);
  return parts.length === 0 ? '/search' : `/search?${parts.join('&')}`;
}
