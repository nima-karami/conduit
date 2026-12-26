import { type RefObject, useLayoutEffect, useState } from 'react';
import { focusIsAwaited } from '../editor/focus-targets';
import { focusOpened, isMouseClick } from '../shell/dashboard-pointer-focus';

/** What had the focus when a layer opened: a dialog opened from another one outlives it. */
const openers = new WeakMap<Element, Element | null>();
let byMouse = false;
let isEnterDown = false;
/** What waits for Enter to come up: the press that closed a layer would press what gets the focus. */
let whenUp: (() => void) | null = null;

function enterUp(): void {
  isEnterDown = false;
  const give = whenUp;
  whenUp = null;
  give?.();
}

if (typeof window !== 'undefined') {
  window.addEventListener('click', (click) => (byMouse = isMouseClick(click)), true);
  window.addEventListener(
    'keydown',
    ({ key }) => {
      byMouse = false;
      if (key === 'Enter') isEnterDown = true;
    },
    true,
  );
  window.addEventListener('keyup', ({ key }) => key === 'Enter' && enterUp(), true);
  // A key let go in another window or a web page is never reported here.
  window.addEventListener('blur', enterUp);
}

function stillThere(opener: Element | null): HTMLElement | null {
  let at = opener;
  while (at && !at.isConnected) {
    let layer: Element | null = at;
    while (layer && !openers.has(layer)) layer = layer.parentElement;
    at = layer && (openers.get(layer) ?? null);
  }
  return at instanceof HTMLElement && at !== document.body ? at : null;
}

/**
 * Gives the focus back to what had it before the layer opened, when the layer goes and nothing else
 * has taken it or is about to. `handedOn` is true once what the layer started is to have it.
 */
export function useReturnedFocus(
  layer: RefObject<HTMLElement | null>,
  handedOn?: RefObject<boolean>,
): void {
  // Read during render, not in an effect: a child's autoFocus runs before any effect of ours.
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const element = layer.current;
    if (!element) return;
    openers.set(element, opener);
    return () => {
      if (handedOn?.current || !element.contains(document.activeElement)) return;
      // Once the layer is out of the page, and whoever closed it has had its say.
      const give = () => {
        const { activeElement } = document;
        const isFree = !activeElement || activeElement === document.body;
        if (isFree && !focusIsAwaited()) focusOpened(stillThere(opener), byMouse);
      };
      queueMicrotask(() => {
        if (isEnterDown) whenUp = give;
        else give();
      });
    };
  }, [layer, opener, handedOn]);
}
