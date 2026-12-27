import { useId, useRef, useSyncExternalStore } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { useFocusTrap } from '../overlays/use-focus-trap';

let reached = false;
const listeners = new Set<() => void>();

/** The browser gives this tab no connection while the others hold them all. */
export function tooManyTabs(): void {
  reached = true;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function TooManyTabs({ again }: { again(): void }) {
  return useSyncExternalStore(subscribe, () => reached) ? <Dialog again={again} /> : null;
}

/** It can't be dismissed: nothing behind it works in this tab. */
function Dialog({ again }: { again(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const title = useId();
  useFocusTrap(ref);
  return (
    <ModalLayer pops>
      <div ref={ref} className="confirm" role="alertdialog" aria-modal aria-labelledby={title}>
        <div className="confirm__head">
          <span id={title} className="confirm__title">
            Too many tabs are open
          </span>
        </div>
        <div className="confirm__actions">
          <button type="button" className="btn btn--primary" autoFocus onClick={again}>
            Try again
          </button>
        </div>
      </div>
    </ModalLayer>
  );
}
