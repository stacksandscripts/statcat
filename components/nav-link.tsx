'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';

/** Each link's icon: 24-unit outline paths, stroked in the link's own colour. */
export const NAV_ICONS: Record<string, string> = {
  '/': 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  '/days': 'M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1Z M8 3v4 M16 3v4 M4 10h16 M12 13v4 M10 15h4',
  '/deliveries': 'm3 7 9-4 9 4v10l-9 4-9-4V7Z m0 0 9 4 9-4 M12 11v10 M7.5 5l9 4',
  // Weighed stock: a scale's pan on its stand.
  '/stock':
    'M12 4v15 M7 19h10 M4 8h16 M4 8l-2.5 6a2.5 2.5 0 0 0 5 0L4 8 M20 8l-2.5 6a2.5 2.5 0 0 0 5 0L20 8',
  '/deferred': 'M3 5h18v14H3z M3 9h18 M7 14h3 M15 14h2',
  // A sheet with a turned corner and its lines: an invoice.
  '/invoices': 'M6 3h9l4 4v14H6z M15 3v4h4 M9 11h7 M9 15h7 M9 7h3',
  // A bill with a pin through it: something to pay.
  '/bills': 'M7 4h10v17l-2.5-1.5L12 21l-2.5-1.5L7 21V4Z M10 8h4 M10 12h4 M12 1v3',
  // A coin handed out, to come back.
  '/loans': 'M9 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z M9 9.5v5 M15 12h6 m-2.5-2.5L21 12l-2.5 2.5',
  '/search': 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z m5 12 6 6',
  '/corrections': 'M4 20h4L19 9l-4-4L4 16v4Z M13 7l4 4',
  '/backups': 'M4 7h16v14H4z M3 3h18v4H3z M9 11h6',
  '/users':
    'M9 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M3 21v-5a6 6 0 0 1 12 0v5 M16 3a3 3 0 0 1 0 6 M18 11a5 5 0 0 1 3 5v5',
  '/reference': 'M4 5h2 M10 5h10 M4 12h2 M10 12h10 M4 19h2 M10 19h10',
  '/reports': 'M4 3v17h17 M8 15v-4 M13 15V7 M18 15V4',
  // A line rising off its base: what is left once costs are paid.
  '/profit': 'M4 20h16 M6 16l4-4 3 3 5-6 M15 9h3v3',
  '/expenses': 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Z M9 7h6 M9 11h6 M9 15h3',
  '/money-in': 'M4 13v6h16v-6 M12 3v11 M8 10l4 4 4-4',
  // A person and a coin: what each is paid.
  '/pay':
    'M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M3 20v-3a6 6 0 0 1 9-5.2 M17 12a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M17 14.5v3',
  // A bank's front: its pediment, its columns and its step.
  '/bank': 'M3 9.5 12 4l9 5.5 M4 9.5h16 M6 12v6 M10 12v6 M14 12v6 M18 12v6 M3.5 20.5h17',
  // A shopfront: its awning, its window and its door.
  '/shops':
    'M4 11v9h16v-9 M3 4h18l1 4.5a2.5 2.5 0 0 1-5 .5 2.5 2.5 0 0 1-5 0 2.5 2.5 0 0 1-5 0 2.5 2.5 0 0 1-5-.5L3 4Z M10 20v-5h4v5',
  // Three sliders: the business's settings.
  '/settings': 'M4 7h9 M17 7h3 M15 5v4 M4 12h3 M11 12h9 M9 10v4 M4 17h11 M19 17h1 M17 15v4',
  // A key: the keys an AI assistant reads the books with.
  '/ai':
    'M15 3.5a5.5 5.5 0 1 1-5.2 7.3L3.5 17.1V20.5h3.4v-2h2v-2h2l1.6-1.6A5.5 5.5 0 0 1 15 3.5Z M16.5 7.5h.01',
  // A file going into a tray: entries brought in from a CSV file.
  '/import': 'M12 3v11 M7.5 9.5 12 14l4.5-4.5 M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5',
  '/periods': 'M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1Z M8 3v4 M16 3v4 M4 10h16 M8 14h3 M8 17h6',
};

/**
 * A thin line under a link while the page it opens is on its way. Pages are
 * read from the database on every visit, and over Tailscale to a small board a
 * tap with nothing to show for it got a second tap. Always drawn and faded in
 * after a moment, so a quick page does not flash it or shift the layout.
 */
function Pending() {
  const { pending } = useLinkStatus();
  return (
    <span className="nav-pending" data-pending={pending ? 'true' : undefined} aria-hidden="true" />
  );
}

/**
 * A navigation link that knows whether it is the current page.
 *
 * Marked with aria-current rather than a class alone, so the state is announced
 * and not only seen.
 */
export function NavLink({
  href,
  children,
  count,
}: {
  href: string;
  children: React.ReactNode;
  /**
   * What is waiting on the page, when something is: drawn as a number at the
   * link's end and read out as the link's description, so the link keeps its
   * name ("Bills") and a screen reader still hears "3 due or late".
   */
  count?: { readonly n: number; readonly says: string } | null | undefined;
}) {
  const pathname = usePathname();
  const dayShortcut = href.startsWith('/days/');
  const active =
    href === '/'
      ? pathname === '/' || pathname.startsWith('/days/')
      : !dayShortcut && pathname.startsWith(href);

  const shown = count && count.n > 0 ? count : null;
  const describedBy = shown ? `nav-count-${href.replace(/[^a-z]/g, '') || 'home'}` : undefined;

  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      aria-describedby={describedBy}
      data-count={shown ? 'true' : undefined}
    >
      <svg
        className="nav-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={NAV_ICONS[dayShortcut ? '/days' : href]} />
      </svg>
      {children}
      {shown ? (
        <>
          <span className="nav-count" aria-hidden="true">
            {shown.n > 99 ? '99+' : shown.n}
          </span>
          <span id={describedBy} hidden>
            {shown.says}
          </span>
        </>
      ) : null}
      <Pending />
    </Link>
  );
}
