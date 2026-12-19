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
  waiting = 0,
}: {
  label: string;
  /**
   * How many things on the pages inside wait for someone, shown on the folded
   * line so a count on one of its links is not hidden by the fold.
   */
  waiting?: number;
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
    const list = current?.closest('.nav');
    if (!current || !rail || !list || getComputedStyle(rail).position !== 'fixed') return;
    // The list alone is scrolled, to put the link in its middle. Not
    // scrollIntoView, which also scrolls the rail itself, whose overflow is
    // hidden, and could leave the link a fraction of a pixel out of view.
    const centre = () => {
      const box = list.getBoundingClientRect();
      const link = current.getBoundingClientRect();
      list.scrollTop += link.top - box.top - (box.height - link.height) / 2;
    };
    centre();
    // Again once the fonts are in: the menu's mono labels and the Today card
    // change height when they arrive.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) centre();
    });
    return () => {
      live = false;
    };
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
        {/* Only what needs action is counted in the menu, so the fold no
            longer shows how many pages it holds. */}
        {waiting > 0 && !open ? (
          <span className="nav-count" title={`${waiting} waiting`}>
            {waiting > 99 ? '99+' : waiting}
            <span className="visually-hidden"> waiting</span>
          </span>
        ) : null}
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
