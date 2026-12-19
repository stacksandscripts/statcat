import { describe, expect, it } from 'vitest';
import {
  EARLIEST,
  LATEST,
  MAX_QUERY_LENGTH,
  resolveSearchRequest,
  searchHref,
} from '@/lib/search/params';

/**
 * Turning a URL into a search.
 *
 * These arrive in a query string people edit and bookmark, so the rules that
 * matter are the ones about what happens when the values are wrong.
 */

describe('resolveSearchRequest', () => {
  it('searches the whole history when no dates are given', () => {
    // The default that matters: reports look at the last thirty days, but the
    // reason to search at all is usually an entry older than that. A
    // thirty-day default would answer "nothing found" to the question this
    // screen exists to answer.
    const request = resolveSearchRequest({ q: 'awning' });
    expect(request).toEqual({ query: 'awning', from: EARLIEST, to: LATEST, kinds: [] });
  });

  it('keeps dates that are real', () => {
    const request = resolveSearchRequest({ q: 'premises', from: '2026-01-01', to: '2026-03-31' });
    expect(request.from).toBe('2026-01-01');
    expect(request.to).toBe('2026-03-31');
    expect(request.notice).toBeUndefined();
  });

  it('ignores dates that are not', () => {
    // Including ones that look plausible: there is no 31st of February, and
    // accepting it would silently shift the range.
    const request = resolveSearchRequest({ q: 'premises', from: '2026-02-31', to: 'yesterday' });
    expect(request.from).toBe(EARLIEST);
    expect(request.to).toBe(LATEST);
  });

  it('swaps a reversed range and says so', () => {
    // Running it as given would return nothing, which reads as "the entry does
    // not exist" rather than "you typed the dates backwards".
    const request = resolveSearchRequest({ q: 'premises', from: '2026-06-01', to: '2026-01-01' });
    expect(request.from).toBe('2026-01-01');
    expect(request.to).toBe('2026-06-01');
    expect(request.notice).toMatch(/wrong way round/i);
  });

  it('trims the query and caps its length', () => {
    expect(resolveSearchRequest({ q: '  awning  ' }).query).toBe('awning');
    const long = 'a'.repeat(MAX_QUERY_LENGTH + 50);
    expect(resolveSearchRequest({ q: long }).query).toHaveLength(MAX_QUERY_LENGTH);
  });

  it('treats an absent query as no search rather than an empty one', () => {
    expect(resolveSearchRequest({}).query).toBe('');
  });

  it('accepts one kind or several', () => {
    expect(resolveSearchRequest({ q: 'x', kind: 'expense' }).kinds).toEqual(['expense']);
    expect(resolveSearchRequest({ q: 'x', kind: ['expense', 'credit'] }).kinds).toEqual([
      'expense',
      'credit',
    ]);
  });

  it('drops a kind it does not recognise instead of refusing the search', () => {
    // A stale bookmark should still search, just without the filter it named.
    expect(resolveSearchRequest({ q: 'x', kind: ['expense', 'wholesale'] }).kinds).toEqual([
      'expense',
    ]);
    expect(resolveSearchRequest({ q: 'x', kind: 'nonsense' }).kinds).toEqual([]);
  });

  it('means every kind when none is chosen', () => {
    // Empty is the unfiltered case, not the "nothing" case; the query layer
    // expands it to all kinds.
    expect(resolveSearchRequest({ q: 'x' }).kinds).toEqual([]);
  });
});

describe('searchHref', () => {
  it('leaves defaults out of the link', () => {
    const request = resolveSearchRequest({ q: 'awning' });
    expect(searchHref(request)).toBe('/search?q=awning');
  });

  it('carries the filters that were actually set', () => {
    const request = resolveSearchRequest({
      q: 'paid in full',
      from: '2026-01-01',
      kind: ['credit', 'payment'],
    });
    const href = searchHref(request);
    expect(href).toContain('q=paid%20in%20full');
    expect(href).toContain('from=2026-01-01');
    expect(href).toContain('kind=credit');
    expect(href).toContain('kind=payment');
    expect(href).not.toContain('to=');
  });

  it('composes rather than replaces, so one filter does not drop the others', () => {
    const request = resolveSearchRequest({ q: 'premises', from: '2026-01-01' });
    expect(searchHref(request, { kinds: ['expense'] })).toBe(
      '/search?q=premises&from=2026-01-01&kind=expense',
    );
  });

  it('is /search when nothing is set', () => {
    expect(searchHref(resolveSearchRequest({}))).toBe('/search');
  });
});
