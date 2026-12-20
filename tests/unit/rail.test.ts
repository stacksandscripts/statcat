import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/reports' }));
vi.mock('next/link', async (actual) => ({
  ...(await actual<typeof import('next/link')>()),
  useLinkStatus: () => ({ pending: false }),
}));

const { NavLink } = await import('@/components/nav-link');
const { RailDay } = await import('@/components/rail-day');

/**
 * The menu's counts and its card for yesterday (the side-menu redesign, 2026-12-19).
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

describe("the menu's card", () => {
  const glance = {
    day: '2026-12-18',
    weekBefore: '2026-12-11',
    takingsCents: 148250,
    weekBeforeCents: 126400,
    tillChecked: false,
  };
  const card = (over: Partial<typeof glance> = {}) =>
    renderToStaticMarkup(createElement(RailDay, { glance: { ...glance, ...over }, format: USD }));

  it('shows yesterday: its takings and the same weekday the week before, with the change', () => {
    const html = card();
    expect(html).toContain('Yesterday');
    expect(html).toContain('Fri 18 Dec');
    expect(html).toContain('$1,482.50');
    expect(html).toContain('$1,264.00 the Fri before');
    expect(html).toContain('17% up against the Fri before');
    expect(html).toContain('href="/days/2026-12-18"');
  });

  it('says plainly when nothing was recorded, with no change to compare', () => {
    const html = card({ takingsCents: 0, weekBeforeCents: 0 });
    expect(html).toContain('Nothing recorded');
    expect(html).toContain('Nothing taken the Fri before');
    expect(html).not.toContain('class="delta');
  });

  it("goes to that day's till check, and asks for it only once there are takings", () => {
    expect(card()).toContain('href="/days/2026-12-18#till-check"');
    // Takings in and no check: it is due.
    expect(card()).toContain('data-till="due"');
    expect(card()).toContain('Till not checked');
    // Nothing recorded: there, and quiet.
    expect(card({ takingsCents: 0 })).toContain('data-till="idle"');
    const done = card({ tillChecked: true });
    expect(done).toContain('data-till="checked"');
    expect(done).toContain('Till checked');
  });
});
