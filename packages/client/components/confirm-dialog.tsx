import { useEffect, useId, useRef } from 'react';
import { IconClose } from '../icons';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { ModalLayer } from './modal-layer';
import { NamedPath } from './named-path';
import { SpaceViewers, type Viewers } from './space-viewers';

export interface ConfirmState {
  title: string;
  message: string;
  /** The files the action touches, under the message, each after what happens to it. */
  files?: readonly { lead?: string | undefined; path: string }[];
  /** What the question is about, under the message, when it is more than one thing. */
  items?: readonly { id: string; text: string; detail?: React.ReactNode }[];
  /** Who would newly see something, under the message. */
  viewers?: Viewers;
  confirmLabel?: string;
  danger?: boolean | 'outline';
  onConfirm: () => void;
  /** Optional second action rendered as a middle button between Cancel and the
   * primary Confirm button. When absent the dialog is 2-way (unchanged). */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /**
   * When true, the Cancel button receives autoFocus instead of the primary
   * Confirm button — making Cancel the safe keyboard default (Enter = cancel).
   * Used for destructive confirms where an accidental Enter must not proceed
   * (e.g. the quit-guard dialog, W2).
   */
  focusCancel?: boolean;
  /** Omit the Cancel button; pair with `showClose` + `focusClose` when the X is enough. */
  hideCancel?: boolean;
  /** Top-right close control; Escape and click resolve via `onCancel` like Cancel. */
  showClose?: boolean;
  /** When true, the close button receives autoFocus instead of Cancel or Confirm. */
  focusClose?: boolean;
  /** Runs on Cancel, Esc and backdrop, never on the primary or secondary action. An opener that
   * awaits an answer must set it (see dirty-quit-guard plan, ConfirmDialog invariant B1a). */
  onCancel?: () => void;
  onShown?: () => void;
}

export function ConfirmDialog({
  state,
  moot = false,
  placement,
  onClose,
}: {
  state: ConfirmState;
  /** The reason to ask is gone: it goes on as if confirmed. */
  moot?: boolean;
  placement?: 'settings';
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialogRef);
  const titleId = useId();
  const messageId = useId();
  const onShownRef = useRef(state.onShown);

  // Shown means painted: a frame after mount runs before the paint, the second one after it.
  useEffect(() => {
    let outer = 0;
    let inner = 0;
    outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => onShownRef.current?.());
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);

  const cancel = () => {
    state.onCancel?.();
    restoreFocus();
    onClose();
  };

  const proceed = () => {
    restoreFocus();
    state.onConfirm();
    onClose();
  };
  const proceedRef = useRef(proceed);
  proceedRef.current = proceed;
  useEffect(() => {
    if (moot) proceedRef.current();
  }, [moot]);

  const showCancel = !state.hideCancel;
  const focusClose = !!state.focusClose;
  const focusCancel = !!state.focusCancel && showCancel;
  const focusPrimary = !focusCancel && !focusClose;

  return (
    <ModalLayer pops onDismiss={cancel} data-placement={placement}>
      <div
        ref={dialogRef}
        className="confirm"
        onClick={(e) => e.stopPropagation()}
        role="alertdialog"
        aria-modal
        aria-labelledby={titleId}
        aria-describedby={messageId}
      >
        <div className="confirm__head">
          <span id={titleId} className="confirm__title">
            {state.title}
          </span>
          {state.showClose && (
            <button
              type="button"
              className="iconbtn"
              aria-label="Close"
              autoFocus={focusClose}
              data-modal-default={focusClose || undefined}
              onClick={cancel}
            >
              <IconClose size={15} />
            </button>
          )}
        </div>
        <div id={messageId}>
          {state.message && <p className="confirm__msg">{state.message}</p>}
          {state.files && (
            <ul className="confirm__paths">
              {state.files.map(({ lead, path }) => (
                <li key={`${lead}${path}`}>
                  {lead}
                  <NamedPath path={path} />
                </li>
              ))}
            </ul>
          )}
          {state.items && (
            <ul className="confirm__paths">
              {state.items.map(({ id, text, detail }) => (
                <li key={id}>
                  <span>{text}</span>
                  {detail}
                </li>
              ))}
            </ul>
          )}
          {state.viewers && <SpaceViewers {...state.viewers} />}
        </div>
        <div className="confirm__actions">
          {showCancel && (
            <button
              type="button"
              className="btn"
              autoFocus={focusCancel}
              data-modal-default={focusCancel || undefined}
              onClick={cancel}
            >
              Cancel
            </button>
          )}
          {state.secondaryLabel && state.onSecondary && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                state.onSecondary?.();
                onClose();
              }}
            >
              {state.secondaryLabel}
            </button>
          )}
          <button
            type="button"
            className={`btn ${state.danger ? 'btn--danger' : 'btn--primary'}`}
            data-danger-outline={state.danger === 'outline' || undefined}
            autoFocus={focusPrimary}
            data-modal-default={focusPrimary || undefined}
            onClick={proceed}
          >
            {state.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </ModalLayer>
  );
}
