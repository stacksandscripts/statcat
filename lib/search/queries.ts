import { getPool } from '@/lib/db/client';

/**
 * Searching the books by text.
 *
 * Notes were imported verbatim and several reference money. They are exactly
 * the rows someone needs to find a year later, and the only way to reach one
 * used to be paging through a date range until it appeared.
 *
 * The match happens in PostgreSQL against a GIN-indexed tsvector, never by
 * reading rows into the application and filtering them here. That is not only
 * about speed: filtering in the application would mean every search pulled the
 * whole ledger across the wire, and the moment the shop has a few years of
 * history the page would quietly get slower with no one able to say why.
 *
 * Nothing here decides who may see what. The page asks for `revenue:read`
 * before calling, and each result links to the screen that owns the entry —
 * where closed periods, voiding rules and capability checks apply exactly as
 * they do when the same row is reached any other way. A search result is a way
 * to find a row, never a way around the rules attached to it.
 */

export type EntryKind = 'revenue' | 'expense' | 'pack' | 'credit' | 'payment';

export const ENTRY_KINDS: readonly EntryKind[] = [
  'revenue',
  'expense',
  'pack',
  'credit',
  'payment',
];

export function isEntryKind(value: string): value is EntryKind {
  return (ENTRY_KINDS as readonly string[]).includes(value);
}

export const KIND_LABEL: Record<EntryKind, string> = {
  revenue: 'Counter revenue',
  expense: 'Expense',
  pack: 'Delivery checked',
  credit: 'Credit sale',
  payment: 'Credit payment',
};

/**
 * The markers ts_headline wraps a match in.
 *
 * Deliberately control characters rather than the default `<b>`: the snippet is
 * rendered as React text and split on these, so a match can be highlighted
 * without ever putting database content through dangerouslySetInnerHTML. A note
 * containing literal HTML is then just text, which is what it is.
 */
export const HIGHLIGHT_START = '';
export const HIGHLIGHT_END = '';

export interface SearchHit {
  kind: EntryKind;
  id: number;
  businessDate: string;
  /** What the row is about: a category, a buyer, a product name. */
  label: string;
  /** Null for packs, which record quantities rather than an amount. */
  amountCents: number | null;
  /** The matching fragment, with matches wrapped in the markers above. */
  snippet: string;
  isVoided: boolean;
  /** The screen that owns this entry, which enforces its own rules. */
  href: string;
  rank: number;
}

export interface SearchParams {
  shopId: number;
  query: string;
  from: string;
  to: string;
  kinds: readonly EntryKind[];
  limit?: number;
  offset?: number;
}

/** Enough to scan, small enough that nobody waits for it. */
export const MAX_RESULTS = 100;

/**
 * The parsed query, written once.
 *
 * `websearch_to_tsquery` rather than `to_tsquery`: it accepts what people
 * actually type. Quoted phrases work, `or` works, a leading `-` excludes, and
 * punctuation is never a syntax error — `to_tsquery` raises on a stray
 * apostrophe, which would turn a typo into a stack trace.
 */
const TSQUERY = `websearch_to_tsquery('english'::regconfig, $4)`;

/**
 * One SELECT per kind, each producing the same shape.
 *
 * Written out rather than generated from a descriptor: every kind names a
 * different amount column, joins a different table for its label, and links to
 * a different screen, so a generic version would be a lookup table of four
 * differences pretending to be one query.
 *
 * `%Q%` stands for the parsed query and is substituted below. Parameters are
 * `$1` shop, `$2` from, `$3` to, `$4` the raw search text.
 */
const SOURCES: Record<EntryKind, string> = {
  revenue: `
    SELECT 'revenue' AS kind, r.id, r.business_date::text AS "businessDate",
           'Counter revenue' AS label,
           r.amount_cents AS "amountCents",
           r.notes AS body,
           (r.voided_at IS NOT NULL) AS "isVoided",
           '/days/' || r.business_date::text AS href,
           ts_rank_cd(r.search_vector, %Q%) AS rank
      FROM daily_revenue r
     WHERE r.shop_id = $1 AND r.business_date BETWEEN $2::date AND $3::date
       AND r.search_vector @@ %Q%`,

  expense: `
    SELECT 'expense' AS kind, e.id, e.business_date::text AS "businessDate",
           c.name AS label,
           e.amount_cents AS "amountCents",
           e.notes AS body,
           (e.voided_at IS NOT NULL) AS "isVoided",
           '/days/' || e.business_date::text AS href,
           ts_rank_cd(e.search_vector, %Q%) AS rank
      FROM expenses e
      JOIN expense_categories c ON c.id = e.category_id
     WHERE e.shop_id = $1 AND e.business_date BETWEEN $2::date AND $3::date
       AND e.search_vector @@ %Q%`,

  pack: `
    SELECT 'pack' AS kind, p.id, p.business_date::text AS "businessDate",
           coalesce(b.name || ' · ', '') || coalesce(v.canonical_name, p.variety_source_text, '—') AS label,
           NULL::int AS "amountCents",
           p.notes AS body,
           (p.voided_at IS NOT NULL) AS "isVoided",
           '/deliveries' AS href,
           ts_rank_cd(p.search_vector, %Q%) AS rank
      FROM pack_receipts p
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN varieties v ON v.id = p.variety_id
     WHERE p.shop_id = $1 AND p.business_date BETWEEN $2::date AND $3::date
       AND p.search_vector @@ %Q%`,

  credit: `
    SELECT 'credit' AS kind, d.id, d.business_date::text AS "businessDate",
           coalesce(y.name, d.buyer_source_text, '—') AS label,
           d.total_cents AS "amountCents",
           d.notes AS body,
           (d.voided_at IS NOT NULL) AS "isVoided",
           '/deferred' AS href,
           ts_rank_cd(d.search_vector, %Q%) AS rank
      FROM deferred_sales d
      LEFT JOIN buyers y ON y.id = d.buyer_id
     WHERE d.shop_id = $1 AND d.business_date BETWEEN $2::date AND $3::date
       AND d.search_vector @@ %Q%`,

  payment: `
    SELECT 'payment' AS kind, m.id, m.business_date::text AS "businessDate",
           coalesce(y.name, d.buyer_source_text, '—') AS label,
           m.amount_cents AS "amountCents",
           m.notes AS body,
           (m.voided_at IS NOT NULL) AS "isVoided",
           '/days/' || m.business_date::text AS href,
           ts_rank_cd(m.search_vector, %Q%) AS rank
      FROM deferred_payments m
      JOIN deferred_sales d ON d.id = m.deferred_sale_id
      LEFT JOIN buyers y ON y.id = d.buyer_id
     WHERE m.shop_id = $1 AND m.business_date BETWEEN $2::date AND $3::date
       AND m.search_vector @@ %Q%`,
};

/**
 * Whether a query has anything to match on.
 *
 * `websearch_to_tsquery` turns a string of only stopwords — "the and of" — into
 * an empty tsquery, which matches nothing. Without this the page would report
 * "no results" for a search that was never actually run, and the difference
 * matters to someone deciding whether an entry exists.
 */
export async function hasSearchableTerms(query: string): Promise<boolean> {
  if (query.trim() === '') return false;
  const { rows } = await getPool().query<{ terms: number }>(
    `SELECT numnode(websearch_to_tsquery('english'::regconfig, $1)) AS terms`,
    [query],
  );
  return (rows[0]?.terms ?? 0) > 0;
}

/**
 * Searches entries and notes.
 *
 * Ranked by ts_rank_cd, which accounts for how close the matched terms are to
 * each other, then by date descending so that equally good matches arrive
 * newest first. Kind and ID break ties so a match has a stable place across
 * pages even when several notes match equally well on the same day.
 */
export async function search(params: SearchParams): Promise<SearchHit[]> {
  if (params.query.trim() === '') return [];

  const kinds = params.kinds.length > 0 ? params.kinds : ENTRY_KINDS;
  const limit = Math.min(params.limit ?? MAX_RESULTS, MAX_RESULTS);

  // Only `%Q%` is substituted, and only with SQL written above. Everything the
  // caller supplies — the search text included — is bound as a parameter.
  const union = kinds
    .map((kind) => SOURCES[kind].split('%Q%').join(TSQUERY))
    .join('\n    UNION ALL\n');

  const { rows } = await getPool().query<SearchHit>(
    `WITH hits AS (
       ${union}
     )
     SELECT kind, id, "businessDate", label, "amountCents", "isVoided", href, rank,
            ts_headline('english'::regconfig, coalesce(body, ''), ${TSQUERY},
              'StartSel="${HIGHLIGHT_START}", StopSel="${HIGHLIGHT_END}", MaxWords=28, MinWords=8, ShortWord=2, MaxFragments=2, FragmentDelimiter=" … "'
            ) AS snippet
       FROM hits
      ORDER BY rank DESC, "businessDate" DESC, kind, id
      LIMIT $5 OFFSET $6`,
    [params.shopId, params.from, params.to, params.query, limit, params.offset ?? 0],
  );

  return rows;
}
