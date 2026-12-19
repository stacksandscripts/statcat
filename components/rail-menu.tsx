'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';

/**
 * The navigation and the account, behind a Menu button on a phone or tablet.
 *
 * Laid out in full, eleven links and the account took the top third of a
 * phone's first screen on every page, above the form someone came to fill in.
 * Below 60rem they now wait behind one button in the header; on a wide screen
 * the button is not drawn and they sit in the rail as before (globals.css).
 *
 * It closes once a link in it has brought its page, not on the tap: until then
 * the tapped link shows that its page is on its way (NavLink). A link to the
 * page already open closes it at once. Escape closes it too, and hands focus
 * back to the button: from anywhere on the page, since focus stays on the
 * button after it is pressed and Escape used to be heard only inside the menu.
 */
export function RailMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const [shownFor, setShownFor] = useState(pathname);

  // A new page has arrived: close. Done while rendering, as React suggests for
  // state that follows a changed value, rather than in an effect.
  if (pathname !== shownFor) {
    setShownFor(pathname);
    setOpen(false);
  }

  function onClick(event: MouseEvent<HTMLDivElement>) {
    const link = (event.target as HTMLElement).closest('a');
    if (link && link.pathname === window.location.pathname) setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A dialog open over the page answers its own Escape.
      if (document.querySelector('dialog[open]')) return;
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="rail-toggle"
        aria-expanded={open}
        aria-controls="rail-menu"
        onClick={() => setOpen((was) => !was)}
      >
        <span className="rail-toggle-icon" aria-hidden="true" />
        {/* Drawn on a tablet; on a phone the header gives its room to the
            shop beside the name, and the three lines say Menu on their own. */}
        <span className="rail-toggle-label">Menu</span>
      </button>
      <div
        id="rail-menu"
        className="rail-menu"
        data-open={open ? 'true' : undefined}
        onClick={onClick}
      >
        {children}
      </div>
    </>
  );
}
