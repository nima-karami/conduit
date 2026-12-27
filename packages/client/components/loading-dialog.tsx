import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { getOverlays } from '../overlays/overlay-store';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { EmptyState } from './empty-state';
import { ModalLayer } from './modal-layer';
import './loading-dialog.css';
import { LogoWaiting } from '../loading/loading';

export const LOAD_STR = {
  loading: 'Loading',
  failed: "This couldn't be loaded.",
  retry: 'Try again',
  close: 'Close',
};

export interface FocusHolder {
  /** Its entry on the overlay stack. */
  readonly overlay: number;
  /**
   * The focus goes back to where it was, for the dialog that comes to find it there. Returns what had it
   * instead, when another dialog was opened since.
   */
  release(): HTMLElement | null;
}

/** Stands in for a dialog that isn't here yet, so that no key reaches what lies behind it. */
export function LoadingDialog({
  failed,
  onRetry,
  onClose,
  ref,
}: {
  failed: boolean;
  onRetry(): void;
  onClose(): void;
  ref?: Ref<FocusHolder>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(box);
  const [release] = useState(() => () => {
    if (box.current?.contains(document.activeElement)) restoreFocus();
  });
  useImperativeHandle(ref, () => {
    // Just registered by the layer below, whose effects run before this.
    const overlay = getOverlays()[getOverlays().length - 1].id;
    return {
      overlay,
      release() {
        const active = document.activeElement;
        restoreFocus();
        const elsewhere = active !== document.body && !box.current?.contains(active);
        return elsewhere && active instanceof HTMLElement ? active : null;
      },
    };
  }, [restoreFocus]);
  // Before the browser can deliver another key. `failed` replaces the button that had the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useLayoutEffect(() => box.current?.focus(), [failed]);
  useLayoutEffect(() => release, [release]);
  return (
    <ModalLayer
      pops
      onEscape={onClose}
      backdropClass={failed ? undefined : 'loading-dialog__backdrop'}
      // The waiting logo is no panel.
      surface={failed ? undefined : null}
    >
      <div
        ref={box}
        className={failed ? 'confirm loading-dialog' : 'loading-dialog'}
        role="dialog"
        aria-modal
        aria-label={failed ? LOAD_STR.failed : LOAD_STR.loading}
        aria-busy={!failed}
        tabIndex={-1}
      >
        {!failed && <LogoWaiting label={LOAD_STR.loading} />}
        {failed && (
          <EmptyState
            role="alert"
            title={LOAD_STR.failed}
            action={
              <div className="loading-dialog__actions">
                <button type="button" className="btn btn--sm" onClick={() => onClose()}>
                  {LOAD_STR.close}
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--primary"
                  onClick={() => onRetry()}
                >
                  {LOAD_STR.retry}
                </button>
              </div>
            }
          />
        )}
      </div>
    </ModalLayer>
  );
}
