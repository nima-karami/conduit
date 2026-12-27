import type { NetworkResult } from '@conduit/protocol/network/result';
import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import { ArrowRight as IconArrowRight } from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ModalLayer } from '../components/modal-layer';
import { IconClose } from '../icons';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { SIGN_IN_STR as STR } from './sign-in-strings';
import './desktop-sign-in.css';

/** What this needs of `desktopAccount` in `bridge.ts`. */
export interface DesktopAccount {
  status(): DesktopStatus | null;
  subscribe(listener: () => void): () => void;
  start(): Promise<NetworkResult<unknown>>;
  cancel(): Promise<NetworkResult<unknown>>;
  code(code: string): Promise<NetworkResult<unknown>>;
}

export function DesktopSignIn({
  account,
  onCancelled,
  autoStart = false,
}: {
  account: DesktopAccount;
  onCancelled?: () => void;
  autoStart?: boolean;
}) {
  const status = useSyncExternalStore(account.subscribe, account.status);
  const [refused, setRefused] = useState<string | null>(null);
  const starting = useRef(false);
  const tell = useCallback(async (work: Promise<NetworkResult<unknown>>) => {
    setRefused(null);
    const done = await work;
    if (!done.ok) setRefused(STR.problem(done.error));
    return done.ok;
  }, []);
  useEffect(() => {
    if (!autoStart || !status || starting.current) return;
    starting.current = true;
    if (status.state === 'signed-out') void tell(account.start());
  }, [account, autoStart, status, tell]);

  if (!status || status.state === 'signed-in') return null;

  function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code')).trim();
    if (!code) return;
    setRefused(null);
    void account.code(code).then((done) => {
      if (!done.ok) setRefused(done.error === 'invalid' ? STR.wrongCode : STR.problem(done.error));
    });
  }
  const waiting = status.state === 'waiting';
  const failure = status.state === 'signed-out' && status.failure;
  return (
    <div className="desktop-sign-in">
      <p role="alert">{refused ?? (failure ? STR.problem(failure) : null)}</p>
      {waiting ? (
        <form onSubmit={enter}>
          <input
            name="code"
            aria-label={STR.code}
            title={STR.code}
            placeholder={STR.codeShape}
            autoComplete="off"
            spellCheck={false}
            autoFocus={onCancelled !== undefined}
          />
          <button type="submit" className="iconbtn" aria-label={STR.useCode} title={STR.useCode}>
            <IconArrowRight size={14} />
          </button>
          <button
            type="button"
            className="iconbtn"
            aria-label={STR.cancel}
            title={STR.cancel}
            onClick={() =>
              void tell(account.cancel()).then((cancelled) => {
                if (cancelled) onCancelled?.();
              })
            }
          >
            <IconClose size={14} />
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="btn btn--primary"
          disabled={status.state !== 'signed-out'}
          onClick={() => void tell(account.start())}
        >
          {STR.signIn}
        </button>
      )}
    </div>
  );
}

export function DesktopSignInDialog({
  account,
  onClose,
}: {
  account: DesktopAccount;
  onClose: () => void;
}) {
  const status = useSyncExternalStore(account.subscribe, account.status);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { restoreFocus } = useFocusTrap(ref);
  const close = useCallback(() => {
    restoreFocus();
    onClose();
  }, [onClose, restoreFocus]);
  useEffect(() => {
    if (status?.state === 'signed-in') close();
  }, [status?.state, close]);
  return (
    <ModalLayer pops onDismiss={close}>
      <div ref={ref} className="confirm" role="dialog" aria-modal aria-labelledby={titleId}>
        <div className="confirm__head">
          <span id={titleId} className="confirm__title">
            {STR.signIn}
          </span>
          <button
            type="button"
            className="iconbtn"
            autoFocus
            title={STR.dismiss}
            aria-label={STR.dismiss}
            onClick={close}
          >
            <IconClose size={14} />
          </button>
        </div>
        <DesktopSignIn account={account} onCancelled={close} autoStart />
      </div>
    </ModalLayer>
  );
}
