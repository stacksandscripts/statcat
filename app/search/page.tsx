import Link from 'next/link';
import { correctionPath } from '@/lib/corrections/kinds';
import { formatDay } from '@/lib/reporting/days';
import { getBusinessSettings } from '@/lib/settings/business';
import { requireCapability } from '@/lib/auth/current';

import {
  ENTRY_KINDS,
  HIGHLIGHT_END,
  HIGHLIGHT_START,
  KIND_LABEL,
  hasSearchableTerms,
  search,
} from '@/lib/search/queries';
import {
  EARLIEST,
  LATEST,
  MAX_QUERY_LENGTH,
  resolveSearchRequest,
  searchHref,
  type SearchParamsInput,
} from '@/lib/search/params';
import { formatCents } from '@/lib/money';
import { AppShell } from '@/components/app-shell';
import { currentShop } from '@/lib/shops/current';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Search' };

const PAGE_SIZE = 25;

/**
 * The matching fragment, with the matches marked.
 *
 * `ts_headline` wraps hits in two control characters chosen for this purpose,
 * so the snippet is split on them and rendered as text. Nothing from the
 * database reaches the page as markup, which means a note containing HTML is
 * shown as the characters someone typed rather than interpreted.
 */
function Snippet({ text }: { text: string }) {
  const segments = text.split(HIGHLIGHT_START);
  return (
    <>
      {segments.map((segment, index) => {
        if (index === 0) return <span key={index}>{segment}</span>;
        const end = segment.indexOf(HIGHLIGHT_END);
        // A fragment with no closing marker would mean ts_headline truncated
        // mid-match; showing it plainly beats dropping the text.
        if (end === -1) return <span key={index}>{segment}</span>;
        return (
          <span key={index}>
            <mark>{segment.slice(0, end)}</mark>
            {segment.slice(end + HIGHLIGHT_END.length)}
          </span>
        );
      })}
    </>
  );
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput & { page?: string | string[] }>;
}) {
  const business = await getBusinessSettings();
  // A pack or credit sale found after its feature was switched off opens its
  // correction page, since the page it was recorded on answers 404.
  const hrefOf = (hit: { kind: string; id: number; href: string }): string =>
    hit.kind === 'pack' && !business.features.packs
      ? correctionPath('pack', hit.id)
      : hit.kind === 'credit' && !business.features.credit
        ? correctionPath('credit-sale', hit.id)
        : hit.href;
  const user = await requireCapability('revenue:read', '/search');

  const params = await searchParams;
  const request = resolveSearchRequest(params);
  const requestedPage = typeof params.page === 'string' ? Number(params.page) : 1;
  const page =
    Number.isSafeInteger(requestedPage) &&
    requestedPage > 0 &&
    requestedPage <= Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)
      ? requestedPage
      : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const asked = request.query !== '';
  // A query made only of stopwords never ran, so distinguish it from a
  // search that ran and did not find any records.
  const searchable = asked && (await hasSearchableTerms(request.query));
  const matches = searchable
    ? await search({
        shopId: (await currentShop()).id,
        query: request.query,
        from: request.from,
        to: request.to,
        kinds: request.kinds,
        limit: PAGE_SIZE + 1,
        offset,
      })
    : [];
  const hasNext = matches.length > PAGE_SIZE;
  const hits = matches.slice(0, PAGE_SIZE);
  const href = searchHref(request);
  const pageHref = (number: number) =>
    `${href}${number > 1 ? `&page=${number}` : ''}#search-results`;
  const selected = new Set(request.kinds);
  const activeFilters =
    Number(request.from !== EARLIEST || request.to !== LATEST) + Number(selected.size > 0);
  const paginated = hits.length > 0 && (page > 1 || hasNext);
  const rangeText = paginated
    ? `Showing ${offset + 1}–${offset + hits.length}`
    : `${hits.length} ${hits.length === 1 ? 'result' : 'results'}`;

  function pagination(label: string) {
    return (
      <nav className="search-pages" aria-label={label}>
        {page > 1 ? (
          <Link className="button secondary" href={pageHref(page - 1)} prefetch={false}>
            ← Previous
          </Link>
        ) : null}
        <span className="muted small">Page {page}</span>
        {hasNext ? (
          <Link className="button secondary" href={pageHref(page + 1)} prefetch={false}>
            Next →
          </Link>
        ) : null}
      </nav>
    );
  }

  return (
    <AppShell user={user}>
      <main className="page search-page">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Search</h1>
            <p>Find entries by the words in their notes.</p>
          </div>
        </header>

        <form method="get" action="/search" className="search-form" aria-label="Search the books">
          <div className="search-bar">
            <div className="field">
              <label htmlFor="q" className="visually-hidden">
                Words
              </label>
              <input
                id="q"
                name="q"
                type="search"
                maxLength={MAX_QUERY_LENGTH}
                defaultValue={request.query}
                placeholder='Try rent or "paid in full"'
              />
            </div>
            <button type="submit">Search</button>
          </div>
          <details className="search-filter-panel">
            <summary>
              Filters
              {activeFilters > 0 ? (
                <>
                  <span className="search-filter-count" aria-hidden="true">
                    {activeFilters}
                  </span>
                  <span className="visually-hidden">
                    {activeFilters} active {activeFilters === 1 ? 'filter' : 'filters'}
                  </span>
                </>
              ) : null}
            </summary>
            <div className="search-filter-fields">
              <div className="search-dates">
                <div className="field">
                  <label htmlFor="from">From</label>
                  <input
                    id="from"
                    name="from"
                    type="date"
                    defaultValue={request.from === EARLIEST ? '' : request.from}
                  />
                </div>
                <div className="field">
                  <label htmlFor="to">To</label>
                  <input
                    id="to"
                    name="to"
                    type="date"
                    defaultValue={request.to === LATEST ? '' : request.to}
                  />
                </div>
              </div>
              <fieldset className="entry-fieldset">
                <legend>Entry types</legend>
                <div className="filter-options">
                  {ENTRY_KINDS.map((kind) => (
                    <label key={kind} className="small" htmlFor={`kind-${kind}`}>
                      <input
                        id={`kind-${kind}`}
                        type="checkbox"
                        name="kind"
                        value={kind}
                        defaultChecked={selected.has(kind)}
                      />
                      {KIND_LABEL[kind]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="search-filter-actions">
                <button type="submit" className="secondary">
                  Apply filters
                </button>
                {activeFilters > 0 ? (
                  <Link href={searchHref(request, { from: EARLIEST, to: LATEST, kinds: [] })}>
                    Clear filters
                  </Link>
                ) : null}
              </div>
            </div>
          </details>
        </form>

        {request.notice ? (
          <p className="notice" role="status">
            {request.notice}
          </p>
        ) : null}

        {!asked ? (
          <p className="search-help muted small">
            Use quotes for an exact phrase, <code>or</code> for alternatives, or put <code>-</code>{' '}
            before a word to exclude it.
          </p>
        ) : !searchable ? (
          <p className="notice" role="status">
            Those are all very common words. Try a word that would appear in the note itself.
          </p>
        ) : (
          <section className="search-results" aria-labelledby="search-results">
            <div className="search-results-head">
              <div>
                <h2 id="search-results" className="shortcut-target" tabIndex={-1}>
                  Results
                </h2>
                <p className="muted small">{rangeText}</p>
              </div>
              {paginated ? pagination('Search pages') : null}
            </div>
            {hits.length > 0 ? (
              <ol className="search-results-list" role="list" aria-label="Search results">
                {hits.map((hit) => (
                  <li key={`${hit.kind}-${hit.id}`} className="search-result">
                    <Link className="search-result-link" href={hrefOf(hit)} prefetch={false}>
                      <span className="search-result-title">
                        {hit.label}
                        {hit.isVoided ? <span className="badge">Voided</span> : null}
                      </span>
                      <span className="search-result-meta muted small">
                        <time dateTime={hit.businessDate}>{formatDay(hit.businessDate)}</time>
                        {hit.label !== KIND_LABEL[hit.kind] ? (
                          <span>{KIND_LABEL[hit.kind]}</span>
                        ) : null}
                      </span>
                    </Link>
                    {hit.amountCents !== null ? (
                      <span
                        className={
                          hit.isVoided
                            ? 'search-result-amount numeric muted'
                            : 'search-result-amount numeric'
                        }
                      >
                        {formatCents(hit.amountCents, business)}
                      </span>
                    ) : null}
                    {hit.snippet ? (
                      <p className="search-result-snippet">
                        <Snippet text={hit.snippet} />
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : (
              <div className="empty">
                {page > 1 ? (
                  <>
                    No results on this page.{' '}
                    <Link href={pageHref(1)}>Return to the first page</Link>
                  </>
                ) : (
                  'Nothing matched. Try fewer words or widen the dates.'
                )}
              </div>
            )}
            {paginated && hits.length === PAGE_SIZE ? (
              <div className="search-results-foot">
                {pagination('Search pages at end of results')}
              </div>
            ) : null}
          </section>
        )}
      </main>
    </AppShell>
  );
}
