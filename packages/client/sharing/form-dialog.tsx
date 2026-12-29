import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { SHARING_STR } from './sharing-strings';
import '../new-session/new-session.css';
import './sharing.css';
import { IconWorking } from '../loading/loading';

/** Puts the focus back where it was before a dialog that asks in several steps, each a layer of its own. */
export function useCloseTo(onClose: () => void): () => void {
  const [opener] = useState(() => document.activeElement);
  return useCallback(() => {
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    onClose();
  }, [opener, onClose]);
}

/** The frame of the dialogs that ask for something and stay open until the Cloud has taken it. */
export function FormDialog({
  title,
  action,
  danger,
  ready,
  busy,
  error,
  start,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  action: string;
  danger?: boolean;
  ready: boolean;
  busy: boolean;
  error: string | null;
  /** At the start of the foot. */
  start?: ReactNode;
  onSubmit(): void;
  /** Restores the focus; see `useCloseTo`. */
  onClose(): void;
  children: ReactNode;
}) {
  const frame = useRef<HTMLFormElement>(null);
  const titleId = useId();
  useFocusTrap(frame);
  return (
    <ModalLayer pops onDismiss={busy ? undefined : onClose}>
      <form
        ref={frame}
        className="modal ns sharing"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) onSubmit();
        }}
      >
        <div className="ns__head">
          <span id={titleId} className="modal__title">
            {title}
          </span>
        </div>
        <div className="ns__body">{children}</div>
        <p className="ns__error sharing__error" role="alert">
          {error}
        </p>
        <div className="modal__foot">
          <span className="sharing__start">{start}</span>
          <div className="sharing__actions">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              {SHARING_STR.cancel}
            </button>
            <button
              type="submit"
              className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`}
              disabled={!ready || busy}
              aria-busy={busy || undefined}
            >
              {busy && <IconWorking size={14} />}
              {action}
            </button>
          </div>
        </div>
      </form>
    </ModalLayer>
  );
}
