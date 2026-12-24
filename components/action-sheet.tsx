'use client';

import { useId, useRef } from 'react';

export interface SheetChoice {
  label: string;
  /** What choosing it does, in a few words. */
  hint: string;
  /** A page, or `#anchor` of a FinancialAction, which opens its dialog. */
  href: string;
  /** A file rather than a page. */
  download?: boolean;
}

/**
 * The less common ways to do what the button beside it does, on a phone.
 *
 * A desk has room for every button of a section. On a phone three of them
 * filled the row and none read as the main one, so the main one keeps its
 * button and the others are a tap away in a sheet at the thumb. The dialogs
 * stay where they are on the page: one written inside a closed sheet could
 * not be shown.
 */
export function ActionSheet({
  label,
  title,
  choices,
}: {
  /** What the button is called for a screen reader; it shows only its mark. */
  label: string;
  title: string;
  choices: readonly SheetChoice[];
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="sheet-trigger"
        aria-haspopup="dialog"
        aria-label={label}
        onClick={() => sheet.current?.showModal()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 10 5 5 5-5" />
        </svg>
      </button>
      <dialog
        ref={sheet}
        className="action-sheet"
        aria-labelledby={id}
        onClick={(event) => {
          // The sheet's own box is filled by its contents, so a click that
          // lands on the dialog itself is on the backdrop.
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="action-sheet-body">
          <h2 id={id}>{title}</h2>
          <ul>
            {choices.map((choice) => (
              <li key={choice.href}>
                {/* Closed first, so focus comes back here after the dialog
                    the choice opens is closed in its turn. */}
                <a
                  href={choice.href}
                  download={choice.download}
                  onClickCapture={() => sheet.current?.close()}
                >
                  <strong>{choice.label}</strong>
                  <span>{choice.hint}</span>
                </a>
              </li>
            ))}
          </ul>
          <button type="button" className="secondary" onClick={() => sheet.current?.close()}>
            Cancel
          </button>
        </div>
      </dialog>
    </>
  );
}
