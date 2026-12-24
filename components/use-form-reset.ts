'use client';

import { useEffect, useEffectEvent, type RefObject } from 'react';

/**
 * Runs `clear` when the form around `anchor` is reset, for fields shared by
 * several forms that keep a choice of their own in state. A component that
 * draws the form itself clears its state in the form's `onReset` instead.
 */
export function useFormReset(anchor: RefObject<HTMLElement | null>, clear: () => void): void {
  const onReset = useEffectEvent(clear);
  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return;
    const listener = () => onReset();
    form.addEventListener('reset', listener);
    return () => form.removeEventListener('reset', listener);
  }, [anchor]);
}
