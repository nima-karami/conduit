import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { post } from '../bridge';
import { IconClose } from '../icons';
import {
  dismissToast,
  getToastsSnapshot,
  subscribeToasts,
  type Toast,
} from '../overlays/toast-store';
import { UpdateCard } from '../release-notes/update-card';
import { CHROME_STR } from '../shell/chrome-strings';
import { useWorkbenchChromeState } from '../shell/workbench-chrome-state';
import { inPaint, useToastSurface } from './surface-origin';

function InstalledUpdateToast({
  version,
  open,
  dismiss,
}: {
  version: string;
  open(): void;
  dismiss(): void;
}) {
  const [announced, setAnnounced] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setAnnounced(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (announced) post({ type: 'releaseNotesShown', version });
  }, [announced, version]);
  const ref = useToastSurface<HTMLDivElement>('installed-update');
  return (
    <div ref={ref} className="toast toast--info" data-post-update-toast>
      <span className="toast__msg" role="status" aria-live="polite" aria-atomic="true">
        {announced ? CHROME_STR.update.updated(version) : ''}
      </span>
      <button
        type="button"
        className="toast__action"
        onClick={() => {
          open();
          dismiss();
        }}
      >
        {CHROME_STR.update.whatsNew}
      </button>
      <button
        type="button"
        className="toast__close"
        aria-label={CHROME_STR.update.dismiss}
        onClick={dismiss}
      >
        <IconClose size={12} />
      </button>
    </div>
  );
}

function Message({ toast: t }: { toast: Toast }) {
  const ref = useToastSurface<HTMLDivElement>(t.id, { removal: t.removal });
  return (
    <div
      ref={ref}
      className={`toast toast--${t.variant}`}
      style={t.removal && inPaint(t.removal.paint)}
      role={t.announcement ? undefined : t.variant === 'error' ? 'alert' : 'status'}
    >
      <span className="toast__msg" aria-hidden={t.announcement ? true : undefined}>
        {t.message}
        {t.code && (
          <>
            {' '}
            <code className="toast__code">{t.code}</code>
          </>
        )}
      </span>
      {t.announcement && (
        <span className="sr-only" role="status">
          {t.announcement}
        </span>
      )}
      {t.action && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            t.action?.run();
            dismissToast(t.id);
          }}
        >
          {t.action.label}
        </button>
      )}
      <button
        type="button"
        className="toast__close"
        aria-label={t.close?.label ?? 'Dismiss'}
        onClick={() => {
          t.close?.run();
          dismissToast(t.id);
        }}
      >
        <IconClose size={12} />
      </button>
    </div>
  );
}

/**
 * The window's one floating stack (K2; sidebar-agent-tree spec §7 floating updates). Portals to
 * document.body so it floats above everything and never shifts layout. The approval card docks
 * here (`children`) on top, transient toasts below it, and the persistent update item
 * last, nearest the anchor. The outlet stays mounted even when empty: a live region that exists
 * before its message arrives is the one assistive tech reliably announces.
 */
export function ToastStack({ children, last }: { children?: ReactNode; last?: ReactNode }) {
  const toasts = useSyncExternalStore(subscribeToasts, getToastsSnapshot, getToastsSnapshot);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="toasts" role="region" aria-label="Notifications" data-toast-stack>
      {children}
      {toasts.map((t) => (
        <Message key={t.id} toast={t} />
      ))}
      {last}
    </div>,
    document.body,
  );
}

export function Toasts({ children }: { children?: ReactNode }) {
  const { update } = useWorkbenchChromeState();
  return (
    <ToastStack
      last={
        <>
          {update.installedToast && (
            <InstalledUpdateToast key={update.installedToast.version} {...update.installedToast} />
          )}
          {update.status && (
            <UpdateCard
              key="update"
              status={update.status}
              dismissed={update.dismissed}
              onDismiss={update.dismiss}
              onWhatsNew={update.openNotes}
              hidden={update.notesOpen}
            />
          )}
        </>
      }
    >
      {children}
    </ToastStack>
  );
}
