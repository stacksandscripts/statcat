import { isCapped, RowsMore } from '@/components/data-table';
import Link from 'next/link';
import { formatDay } from '@/lib/reporting/days';
import { getBusinessSettings } from '@/lib/settings/business';
import { shopTime } from '@/lib/reporting/today';
import { isValidDate } from '@/lib/reporting/range';
import { AppShell } from '@/components/app-shell';
import { requireCapability } from '@/lib/auth/current';
import { can } from '@/lib/auth/authorize';
import { listCorrections } from '@/lib/corrections/log';
import { ENTRY_KINDS, KIND_TABLE, isEntryKind } from '@/lib/corrections/kinds';
import { TABLE_LABEL } from '@/lib/corrections/log-format';
import { currentShop } from '@/lib/shops/current';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Corrections' };

const PAGE_SIZE = 25;
const MAX_QUERY_LENGTH = 160;

type CorrectionsParams = Record<string, string | string[] | undefined>;

function readDate(value: CorrectionsParams[string]) {
  return typeof value === 'string' && isValidDate(value) ? value : null;
}

export default async function CorrectionsPage({
  searchParams,
}: {
  searchParams: Promise<CorrectionsParams>;
}) {
  const user = await requireCapability('revenue:read', '/corrections');
  const shop = await currentShop();
  const business = await getBusinessSettings();
  const params = await searchParams;
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, MAX_QUERY_LENGTH) : '';
  let from = readDate(params.from);
  let to = readDate(params.to);
  const reversedDates = from !== null && to !== null && from > to;
  if (reversedDates) [from, to] = [to, from];
  const kind = isEntryKind(params.kind) ? params.kind : null;
  const activeFilters = Number(Boolean(from || to)) + Number(Boolean(kind));
  const requestedPage = typeof params.page === 'string' ? Number(params.page) : 1;
  const page =
    Number.isSafeInteger(requestedPage) &&
    requestedPage > 0 &&
    requestedPage <= Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)
      ? requestedPage
      : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const matches = await listCorrections(
    shop.id,
    PAGE_SIZE + 1,
    { seesPay: can(user, 'pay:read') },
    { query, from, to, kind, offset },
  );
  const entries = matches.slice(0, PAGE_SIZE);
  const hasNext = matches.length > PAGE_SIZE;
  const paginated = entries.length > 0 && (page > 1 || hasNext);
  const rangeText = paginated
    ? `Showing ${(offset + 1).toLocaleString()}–${(offset + entries.length).toLocaleString()}`
    : `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
  const urlParams = new URLSearchParams();
  if (query) urlParams.set('q', query);
  const clearFilters = urlParams.size ? `/corrections?${urlParams}` : '/corrections';
  if (from) urlParams.set('from', from);
  if (to) urlParams.set('to', to);
  if (kind) urlParams.set('kind', kind);

  function pageHref(pageNumber: number) {
    const next = new URLSearchParams(urlParams);
    if (pageNumber > 1) next.set('page', String(pageNumber));
    return `/corrections${next.size ? `?${next}` : ''}#correction-results`;
  }

  function pagination(label: string) {
    return (
      <nav className="search-pages" aria-label={label}>
        {page > 1 ? (
          <Link href={pageHref(page - 1)} prefetch={false} className="button secondary">
            Previous page
          </Link>
        ) : null}
        <span className="muted small">Page {page.toLocaleString()}</span>
        {hasNext ? (
          <Link href={pageHref(page + 1)} prefetch={false} className="button secondary">
            Next page
          </Link>
        ) : null}
      </nav>
    );
  }

  return (
    <AppShell user={user}>
      <main className="page search-page corrections-page">
        <header className="page-head">
          <div>
            <p className="page-eyebrow">Analysis</p>
            <h1>Corrections</h1>
            <p>Corrections and voids at {shop.name}, newest first.</p>
          </div>
        </header>

        <form
          method="get"
          action="/corrections"
          className="search-form"
          aria-label="Search corrections"
          // Built afresh when the filters change: a select keeps the choice it
          // was first drawn with, so Clear filters left the old one showing.
          key={`${query ?? ''}|${from ?? ''}|${to ?? ''}|${kind ?? ''}`}
        >
          <div className="search-bar">
            <div className="field">
              <label htmlFor="corrections-query" className="visually-hidden">
                Reason or person
              </label>
              <input
                id="corrections-query"
                name="q"
                type="search"
                maxLength={MAX_QUERY_LENGTH}
                defaultValue={query}
                placeholder="Search by reason or who made the change"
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
              <div className="correction-filters">
                <fieldset className="entry-fieldset">
                  <legend>Date of change</legend>
                  <div className="search-dates">
                    <div className="field">
                      <label htmlFor="corrections-from">From</label>
                      <input
                        id="corrections-from"
                        name="from"
                        type="date"
                        defaultValue={from ?? ''}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="corrections-to">To</label>
                      <input id="corrections-to" name="to" type="date" defaultValue={to ?? ''} />
                    </div>
                  </div>
                </fieldset>
                <div className="field">
                  <label htmlFor="corrections-kind">Entry type</label>
                  <select id="corrections-kind" name="kind" defaultValue={kind ?? ''}>
                    <option value="">All entry types</option>
                    {ENTRY_KINDS.map((value) => (
                      <option key={value} value={value}>
                        {TABLE_LABEL[KIND_TABLE[value]]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="search-filter-actions">
                <button type="submit" className="secondary">
                  Apply filters
                </button>
                {activeFilters > 0 ? <Link href={clearFilters}>Clear filters</Link> : null}
              </div>
            </div>
          </details>
        </form>

        {reversedDates ? (
          <p className="notice" role="status">
            The start and end dates were swapped.
          </p>
        ) : null}

        <section className="search-results" aria-labelledby="correction-results">
          <div className="search-results-head">
            <div>
              <h2 id="correction-results" className="shortcut-target" tabIndex={-1}>
                Audit log
              </h2>
              <p className="muted small">{rangeText}</p>
            </div>
            {paginated ? pagination('Correction pages') : null}
          </div>
          {entries.length > 0 ? (
            <ol
              className={
                isCapped(entries.length)
                  ? 'search-results-list correction-log capped'
                  : 'search-results-list correction-log'
              }
              role="list"
              aria-label="Correction entries"
            >
              {entries.map((entry) => (
                <li key={entry.id} className="correction-card">
                  <header>
                    <h3>
                      <span className={entry.kind === 'voided' ? 'badge is-critical' : 'badge'}>
                        {entry.kind === 'voided' ? 'Voided' : 'Corrected'}
                      </span>
                      {` · ${entry.what}`}
                      {entry.businessDate ? (
                        <>
                          {' · '}
                          <Link href={`/days/${entry.businessDate}`}>
                            <time dateTime={entry.businessDate}>
                              {formatDay(entry.businessDate)}
                            </time>
                          </Link>
                        </>
                      ) : null}
                    </h3>
                    <p className="correction-meta muted small">
                      <time dateTime={entry.occurredAt.toISOString()}>
                        {shopTime(entry.occurredAt, business.timezone)}
                      </time>
                      <span>
                        {entry.actorName
                          ? `by ${entry.actorName}`
                          : 'Changed outside the dashboard'}
                      </span>
                    </p>
                  </header>
                  {entry.reason ? (
                    <p className="correction-reason">
                      <span className="muted small">Reason</span> {entry.reason}
                    </p>
                  ) : null}
                  {entry.changes.length > 0 ? (
                    <table className="correction-diff" aria-label="Changed values">
                      <colgroup>
                        <col className="correction-field-col" />
                        <col />
                        <col className="correction-arrow-col" />
                        <col />
                      </colgroup>
                      <thead>
                        <tr>
                          <th scope="col">Field</th>
                          <th scope="col">Before</th>
                          <td aria-hidden="true" />
                          <th scope="col">After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entry.changes.map((change, index) => (
                          <tr key={index}>
                            <th scope="row">{change.label}</th>
                            <td className="correction-before">{change.before}</td>
                            <td className="correction-arrow" aria-hidden="true">
                              {' → '}
                            </td>
                            <td className="correction-after">{change.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <div className="empty">
              {page > 1 ? (
                <>
                  No entries on this page. <Link href={pageHref(1)}>Return to the first page</Link>
                </>
              ) : query || activeFilters > 0 ? (
                'No corrections match this search. Try another reason or widen the dates.'
              ) : (
                `Nothing has been corrected or voided at ${shop.name}.`
              )}
            </div>
          )}
          {isCapped(entries.length) ? <RowsMore count={entries.length} noun="changes" /> : null}
          {paginated && entries.length === PAGE_SIZE ? (
            <div className="search-results-foot">
              {pagination('Correction pages at end of log')}
            </div>
          ) : null}
        </section>
      </main>
    </AppShell>
  );
}
