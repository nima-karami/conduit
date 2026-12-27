import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { useFocusTrap } from '../overlays/use-focus-trap';
import '../new-session/new-session.css';
import './name-dialog.css';

const NAME_CHARS = 80;
const NAME_STR = { name: 'Name', cancel: 'Cancel' } as const;

/** Asks for a name, and stays open with the reason when it couldn't be saved. */
export function NameDialog({
  title,
  action,
  initial,
  onSave,
  onSaved,
  onClose,
  children,
}: {
  title: string;
  action: string;
  initial: string;
  /** Resolves to what went wrong, or null once it is done, which closes the dialog. */
  onSave: (name: string) => Promise<string | null>;
  /** Not called for a dialog the person closed meanwhile. */
  onSaved?: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const frame = useRef<HTMLFormElement>(null);
  const titleId = useId();
  const { restoreFocus } = useFocusTrap(frame);
  const ready = name.trim() !== '' && !busy;
  const close = () => {
    restoreFocus();
    onClose();
  };
  const save = async () => {
    if (!ready || running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const problem = await onSave(name.trim());
    running.current = false;
    if (!shown.current) return;
    if (problem === null) {
      close();
      onSaved?.();
      return;
    }
    setBusy(false);
    setError(problem);
  };
  return (
    <ModalLayer pops onDismiss={close}>
      <form
        ref={frame}
        className="modal ns"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="ns__head">
          <span id={titleId} className="modal__title">
            {title}
          </span>
        </div>
        <div className="ns__body">
          <label className="ns__section">
            <span className="ns__label">{NAME_STR.name}</span>
            <input
              autoFocus
              className="ns-input name-dialog__name"
              value={name}
              maxLength={NAME_CHARS}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {children}
        </div>
        {error && (
          <div className="ns__error" role="alert">
            {error}
          </div>
        )}
        <div className="modal__foot">
          <div className="name-dialog__actions">
            <button type="button" className="btn" onClick={close}>
              {NAME_STR.cancel}
            </button>
            <button type="submit" className="btn btn--primary" disabled={!ready}>
              {action}
            </button>
          </div>
        </div>
      </form>
    </ModalLayer>
  );
}
