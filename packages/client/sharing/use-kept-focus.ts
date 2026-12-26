import { type RefObject, useLayoutEffect, useRef } from 'react';

const STOPS = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]';

/**
 * Removing a row removes the button that did it, and the browser then drops the keyboard at the top of the
 * page. This hands it to what took that button's place in `within`, or to `within` itself, which has to be
 * focusable for when nothing is left.
 */
export function useKeptFocus(within: RefObject<HTMLElement | null>) {
  const last = useRef<{ el: HTMLElement; at: number } | null>(null);
  useLayoutEffect(() => {
    const box = within.current;
    if (!box) return;
    const note = ({ target }: FocusEvent) => {
      const stops = [...box.querySelectorAll<HTMLElement>(STOPS)];
      const el = target as HTMLElement;
      last.current = { el, at: stops.indexOf(el) };
    };
    // Moving on by hand leaves nothing to restore.
    const leave = ({ relatedTarget }: FocusEvent) => {
      if (relatedTarget instanceof Node && !box.contains(relatedTarget)) last.current = null;
    };
    box.addEventListener('focusin', note);
    box.addEventListener('focusout', leave);
    return () => {
      box.removeEventListener('focusin', note);
      box.removeEventListener('focusout', leave);
    };
  }, [within]);
  useLayoutEffect(() => {
    const box = within.current;
    const lost = last.current;
    if (!box || !lost || lost.el.isConnected) return;
    last.current = null;
    if (document.activeElement !== document.body) return;
    const stops = box.querySelectorAll<HTMLElement>(STOPS);
    (stops[Math.min(Math.max(lost.at, 0), stops.length - 1)] ?? box).focus();
  });
}
