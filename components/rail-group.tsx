'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A section of the menu that stays folded until it is wanted. The admin pages
 * are visited rarely, and listed in full they pushed the menu past the bottom
 * of the screen. Folded, the section is one line; it opens itself whenever
 * the page being read is one of its own.
 */
export function RailGroup({
  label,
  hrefs,
  children,
}: {
  label: string;
  /** The pages inside, so the section knows when one of them is open. */
  hrefs: readonly string[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const inside = hrefs.some((href) => pathname.startsWith(href));
  const [open, setOpen] = useState(inside);
  const [wasInside, setWasInside] = useState(inside);
  if (inside !== wasInside) {
    setWasInside(inside);
    if (inside) setOpen(true);
  }

  // On a short screen the open section runs past the bottom of the menu. The
  // page being read is brought into view, so its place in the menu is never
  // somewhere the reader has to scroll to find.
  const links = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!inside || !open) return;
    const current = links.current?.querySelector('[aria-current="page"]');
    const rail = current?.closest('.rail');
    // Only where the menu is a fixed column that scrolls by itself; on a
    // phone it is part of the page, and moving it would move the page.
    if (current && rail && getComputedStyle(rail).position === 'fixed') {
      current.scrollIntoView({ block: 'nearest' });
    }
  }, [inside, open, pathname]);

  return (
    <details className="rail-group" open={open}>
      {/* The click is handled here rather than left to the element, so the
          state and the attribute cannot disagree; Enter and Space on a
          summary arrive as a click too. */}
      <summary
        className="rail-section"
        onClick={(event) => {
          event.preventDefault();
          setOpen((was) => !was);
        }}
      >
        {label}
        <span className="rail-group-count">{hrefs.length}</span>
        <svg className="rail-group-chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="rail-group-links" ref={links}>
        {children}
      </div>
    </details>
  );
}
