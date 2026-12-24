'use client';

import { useImperativeHandle, useLayoutEffect, useRef, type ComponentProps } from 'react';

/**
 * A list, and a tick box, whose choice React holds and a form reset cannot
 * change behind its back.
 *
 * React keeps a text box's default in step with its `value`, so a form that is
 * reset puts back what React already holds. It does not do this for a list or
 * a tick box. After a reset (React's own, once a form's `action` answers, or
 * the form hooks' after a save) a list went to its first choice and a tick box
 * to how it was first drawn, while React still held what was chosen. The page
 * showed and sent one thing and the component believed another: a merge
 * refused once was then confirmed into a name nobody chose, and a corrected
 * expenses file was checked as daily revenue.
 *
 * These mark the choice held as the field's own default each time they are
 * drawn, so a reset changes nothing. A form that should start afresh after a
 * save clears its state in `onReset`, as before. Use them for every controlled
 * list and tick box; tests/unit/controlled-fields.test.ts fails on a bare one.
 */
export function ControlledSelect({
  ref,
  ...props
}: Omit<ComponentProps<'select'>, 'defaultValue' | 'multiple'> & { value: string }) {
  const own = useRef<HTMLSelectElement>(null);
  useImperativeHandle(ref, () => own.current!, []);
  // After every draw: the choices can change as well as the one chosen.
  useLayoutEffect(() => {
    if (own.current) keepChosen(own.current);
  });
  return <select {...props} ref={own} />;
}

/** Makes the option chosen now the one a reset goes back to. */
function keepChosen(select: HTMLSelectElement): void {
  const chosen = select.selectedIndex;
  for (const option of select.options) option.defaultSelected = option.index === chosen;
  // Marking a default can move the choice in a list nobody has touched yet.
  if (select.selectedIndex !== chosen) select.selectedIndex = chosen;
}

export function ControlledCheckbox({
  ...props
}: Omit<ComponentProps<'input'>, 'defaultChecked' | 'type' | 'ref'> & { checked: boolean }) {
  const own = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (own.current) own.current.defaultChecked = props.checked;
  }, [props.checked]);
  return <input {...props} type="checkbox" ref={own} />;
}
