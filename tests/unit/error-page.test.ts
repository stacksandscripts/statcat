import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PageError from '@/app/error';

/**
 * The page shown when something unexpected fails. It replaces the framework's
 * bare default, and must not repeat the server's message, which can name
 * tables or values; the reference is enough to find it in the log.
 */
const render = (error: unknown) =>
  renderToStaticMarkup(createElement(PageError, { error, retry: () => {} }));

describe('the error page', () => {
  const failure = Object.assign(new Error('relation "secret_table" does not exist'), {
    digest: 'ref-12345',
  });
  const html = render(failure);

  it('offers to try again and a way back', () => {
    expect(html).toContain('Try again');
    expect(html).toContain('Back to the dashboard');
  });

  it('gives the reference and not the message', () => {
    expect(html).toContain('ref-12345');
    expect(html).not.toContain('secret_table');
  });

  it('copes with something thrown that is not an Error', () => {
    expect(render('oops')).toContain('Something went wrong');
  });
});
