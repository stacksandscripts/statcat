'use client';

import { useId, useLayoutEffect, useRef } from 'react';

/** What a field's message can belong to. */
const CONTROLS = 'input:not([type="hidden"]), select, textarea';

/**
 * The control a message under it belongs to: the nearest one before it,
 * looking outwards from the message until the form. Messages sit straight
 * after their field's input (or after its hint), so this is the field the
 * person has to fix.
 */
export function controlBefore(message: Element, name?: string): HTMLElement | null {
  const form = message.closest('form');
  if (name && form) {
    const named = form.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
    if (named && named.matches(CONTROLS)) return named;
  }
  let scope = message.parentElement;
  while (scope) {
    const before = Array.from(scope.querySelectorAll<HTMLElement>(CONTROLS)).filter((control) =>
      Boolean(control.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    if (before.length > 0) return before[before.length - 1]!;
    if (scope === form) return null;
    scope = scope.parentElement;
  }
  return null;
}

/** Adds `token` to a space-separated attribute; returns a function that takes it out again. */
function addToken(element: HTMLElement, attribute: string, token: string): () => void {
  const tokens = (element.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean);
  if (!tokens.includes(token)) element.setAttribute(attribute, [...tokens, token].join(' '));
  return () => {
    const left = (element.getAttribute(attribute) ?? '')
      .split(/\s+/)
      .filter((each) => each && each !== token);
    if (left.length > 0) element.setAttribute(attribute, left.join(' '));
    else element.removeAttribute(attribute);
  };
}

/**
 * A field's own refusal, under its input.
 *
 * It used to be a bare paragraph: red to look at, but nothing tied it to its
 * field, so a screen reader moving back to the amount heard only "Amount".
 * This marks the field invalid and has it described by the message, and the
 * form hooks then move focus to the first invalid field (focus-refusal.ts),
 * where the label, "invalid" and the message are read together.
 *
 * `name` picks the field by its name when the nearest control before the
 * message is not the one it is about.
 */
export function FieldError({
  message,
  name,
}: {
  message?: string | null | undefined;
  name?: string | undefined;
}) {
  const id = useId();
  const own = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const paragraph = own.current;
    if (!message || !paragraph) return;
    const control = controlBefore(paragraph, name);
    if (!control) return;
    // A message under a group of boxes is about the group, not its last box.
    const group = paragraph.closest('fieldset');
    if (
      group &&
      group.contains(control) &&
      control instanceof HTMLInputElement &&
      (control.type === 'checkbox' || control.type === 'radio')
    ) {
      group.setAttribute('data-invalid', '');
      const ungroup = addToken(group, 'aria-describedby', id);
      return () => {
        ungroup();
        group.removeAttribute('data-invalid');
      };
    }
    const wasInvalid = control.getAttribute('aria-invalid');
    control.setAttribute('aria-invalid', 'true');
    const undescribe = addToken(control, 'aria-describedby', id);
    return () => {
      undescribe();
      if (wasInvalid === null) control.removeAttribute('aria-invalid');
      else control.setAttribute('aria-invalid', wasInvalid);
    };
  }, [message, name, id]);

  if (!message) return null;
  return (
    <p className="error" id={id} ref={own} data-field-error="">
      {message}
    </p>
  );
}
