import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from '../motion/allowed';

/** A value that changes in its field comes in as the list goes back into it. */
export function useValueFade<T extends HTMLElement>(value: string): RefObject<T | null> {
  const ref = useRef<T>(null);
  const shown = useRef(value);
  useLayoutEffect(() => {
    if (shown.current === value) return;
    shown.current = value;
    if (!motionAllowed()) return;
    ref.current?.animate?.([{ opacity: 0.1 }, { opacity: 1 }], {
      duration: 240,
      delay: 90,
      fill: 'backwards',
    });
  }, [value]);
  return ref;
}
