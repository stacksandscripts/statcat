import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/reports' }));
vi.mock('next/link', async (actual) => ({
  ...(await actual<typeof import('next/link')>()),
  useLinkStatus: () => ({ pending: false }),
}));

const { NavLink } = await import('@/components/nav-link');
const { RailToday } = await import('@/components/rail-today');

/**
 * The menu's counts and its Today card (the side-menu redesign, 2026-12-19).
 * The counts themselves are worked out in tests/integration/rail-summary.test.ts
 * and invoices.test.ts; here, how they are drawn and read out.
 */

type LinkProps = Parameters<typeof NavLink>[0];
const link = (props: Omit<LinkProps, 'children'>, text: string) =>
  createElement(NavLink, props as LinkProps, text);

const USD = { currency: 'USD', locale: 'en-US' } as const;

describe('a count beside a link', () => {
  it('is drawn at the end and read as the description, so the link keeps its name', () => {
    const html = renderToStaticMarkup(
      link(
        {
          href: '/bills',
          count: { n: 3, says: '3 bills late' },
        },
        'Bills',
      ),
    );
    expect(html).toContain('aria-describedby="nav-count-bills"');
    expect(html).toMatch(/<span class="nav-count" aria-hidden="true">3<\/span>/);
    expect(html).toMatch(/<span id="nav-count-bills" hidden="">3 bills late<\/span>/);
  });

  it('is not drawn when nothing waits', () => {
    for (const count of [{ n: 0, says: 'none' }, null, undefined]) {
      const html = renderToStaticMarkup(link({ href: '/bills', count }, 'Bills'));
      expect(html).not.toContain('nav-count');
      expect(html).not.toContain('aria-describedby');
    }
  });

  it('stops at 99+, so a long list never widens the menu', () => {
    const html = renderToStaticMarkup(
      link(
        {
          href: '/ai',
          count: { n: 250, says: '250 drafts' },
        },
        'AI access',
      ),
    );
    expect(html).toContain('>99+</span>');
  });
});

describe('the Today card', () => {
  const glance = {
    today: '2026-12-19',
    lastWeek: '2026-12-12',
    takingsCents: 148250,
    lastWeekCents: 126400,
    tillChecked: false,
  };

  it("names the day, today's takings and the same weekday last week, with the change", () => {
    const html = renderToStaticMarkup(createElement(RailToday, { glance, format: USD }));
    expect(html).toContain('Sat 19 Dec');
    expect(html).toContain('$1,482.50');
    expect(html).toContain('$1,264.00 last Sat');
    expect(html).toContain('17% up against last Sat');
    expect(html).toContain('href="/days/2026-12-19"');
  });

  it('says plainly when nothing is recorded yet, with no change to compare', () => {
    const html = renderToStaticMarkup(
      createElement(RailToday, {
        glance: { ...glance, takingsCents: 0, lastWeekCents: 0 },
        format: USD,
      }),
    );
    expect(html).toContain('Nothing yet');
    expect(html).toContain('Nothing taken last Sat');
    expect(html).not.toContain('class="delta');
  });

  it("goes to today's till check, and says whether it is done", () => {
    const open = renderToStaticMarkup(createElement(RailToday, { glance, format: USD }));
    expect(open).toContain('href="/days/2026-12-19#till-check"');
    expect(open).toContain('Till not checked yet');
    const done = renderToStaticMarkup(
      createElement(RailToday, { glance: { ...glance, tillChecked: true }, format: USD }),
    );
    expect(done).toContain('data-checked="true"');
    expect(done).toContain('Till checked');
  });
});
