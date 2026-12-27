import { type ReactNode, useId, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { useFocusTrap } from '../overlays/use-focus-trap';
import type { PasskeyError, PasskeyResult } from '../shell/passkey';
import { ACCOUNT_STR as STR } from './account-strings';
import { problem } from './entry-page';

export interface AccountQuestion {
  title: string;
  body?: ReactNode;
  cancel?: string;
  confirm?: {
    label: string;
    icon?: ReactNode;
    danger?: boolean;
    run(): Promise<PasskeyResult<unknown>>;
    own?: Partial<Record<PasskeyError, string>>;
  };
}

/** Unlike `ConfirmDialog` it stays open until the Cloud has answered, and says why when it refused. */
export function AccountDialog({
  question: { title, body, cancel = STR.cancel, confirm },
  onClose,
}: {
  question: AccountQuestion;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialog);
  const titleId = useId();
  const bodyId = useId();
  const [busy, setBusy] = useState(false);
  const danger = confirm?.danger ?? false;
  const [error, setError] = useState<string | null>(null);

  function close() {
    restoreFocus();
    onClose();
  }
  async function run() {
    if (!confirm || busy) return;
    setBusy(true);
    setError(null);
    const done = await confirm.run();
    if (done.ok) return close();
    setBusy(false);
    setError(problem(done.error, confirm.own));
  }
  return (
    <ModalLayer pops onDismiss={busy ? undefined : close}>
      <div
        ref={dialog}
        className="confirm"
        role="alertdialog"
        aria-modal
        aria-labelledby={titleId}
        aria-describedby={body ? bodyId : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm__head">
          <span id={titleId} className="confirm__title">
            {title}
          </span>
        </div>
        <div id={bodyId} className="confirm__msg">
          {body}
        </div>
        <p className="account__error" role="alert">
          {error}
        </p>
        <div className="confirm__actions">
          <button
            type="button"
            className="btn"
            autoFocus={!confirm || danger}
            disabled={busy}
            onClick={close}
          >
            {cancel}
          </button>
          {confirm && (
            <button
              type="button"
              className={`btn account__with-icon ${danger ? 'btn--danger' : 'btn--primary'}`}
              autoFocus={!danger}
              disabled={busy}
              onClick={() => void run()}
            >
              {confirm.icon}
              {confirm.label}
            </button>
          )}
        </div>
      </div>
    </ModalLayer>
  );
}
