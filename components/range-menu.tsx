'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The folding part of the range picker: a `<details>`, so it opens without
 * JavaScript, that also closes the way a menu is expected to. Escape closes
 * it and hands focus back to its button; so does a click anywhere else, and
 * choosing a range or applying dates, since the page that follows is this
 * same element with another range in it.
 */
export function RangeMenu({
  summary,
  shown,
  children,
}: {
  summary: ReactNode;
  /** The range shown. When it changes, the choice was made: the menu closes. */
  shown: string;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [shown]);

  useEffect(() => {
    const details = menu.current;
    if (!details) return;
    const onPointer = (event: PointerEvent) => {
      if (details.open && !details.contains(event.target as Node)) details.open = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !details.open) return;
      details.open = false;
      details.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <details
      ref={menu}
      className="range-menu"
      onClick={(event) => {
        // The range already shown leads to the page already open, which
        // changes nothing above; close on the click itself.
        if ((event.target as HTMLElement).closest('a[href]') && menu.current) {
          menu.current.open = false;
        }
      }}
    >
      {summary}
      {children}
    </details>
  );
}
