import { useId, useRef, useState } from 'react';
import type { McpUiState } from '../../src/conduit-mcp/ui-types';
import { GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import type { NetworkLinkView } from '../../src/contracts/network-state';
import type { Session } from '../../src/types';
import { canShareGuestLink, guestLinkStatus } from '../guest-links-view-model';
import { guestNetworkCall } from '../network-store';
import { useFocusTrap } from '../use-focus-trap';
import { ConfirmDialog } from './confirm-dialog';
import { ModalLayer } from './modal-layer';

export interface GuestShareTarget {
  link: NetworkLinkView;
  session: Session;
  pull: boolean;
}

export function guestShareTarget(
  link: NetworkLinkView,
  session: Session,
  state?: McpUiState | null,
): GuestShareTarget {
  const badge = state?.sessions[session.id];
  return { link, session, pull: !badge || badge.gate === 'pull-only' };
}

export function GuestShareDialog({
  target,
  onClose,
}: {
  target: GuestShareTarget;
  onClose: () => void;
}) {
  const { link, session, pull } = target;
  const existing =
    link.trust === 'guest'
      ? link.shares.find((share) => share.sessionId === session.id)
      : undefined;
  const [label, setLabel] = useState(existing?.label ?? session.name);
  const [tasks, setTasks] = useState(existing?.tasks ?? true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialog);
  const id = useId();
  const close = () => {
    restoreFocus();
    onClose();
  };

  return (
    <ModalLayer
      onDismiss={() => {
        if (!pending) close();
      }}
    >
      <div
        ref={dialog}
        className="modal machine-dialog guest-dialog"
        role="dialog"
        aria-modal
        aria-labelledby={id}
      >
        <div className="modal__head">
          <span id={id} className="modal__title modal__title--compact">
            Share with <bdi>{link.name}</bdi>
          </span>
        </div>
        <form
          className="modal__body guest-dialog__body"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending || !label.trim()) return;
            setPending(true);
            setError('');
            const reply = await guestNetworkCall({
              method: 'shares.add',
              params: { linkId: link.linkId, sessionId: session.id, label: label.trim(), tasks },
            });
            setPending(false);
            if (reply.ok) close();
            else setError(reply.message);
          }}
        >
          <label htmlFor={`${id}-label`}>Session label</label>
          <input
            id={`${id}-label`}
            className="modal__input"
            autoFocus
            required
            value={label}
            maxLength={GUEST_LABEL_MAX}
            onChange={(event) => setLabel(event.target.value)}
          />
          <label className="guest-dialog__check">
            <input
              type="checkbox"
              checked={tasks}
              onChange={(event) => setTasks(event.target.checked)}
            />
            <span>
              <bdi>{link.name}</bdi> may give this session tasks
            </span>
          </label>
          {pull && (
            <p role="status">
              This session has notices off. Its agent must check for new messages.
            </p>
          )}
          <p>
            Choose a session whose folders contain only files this guest should receive. The agent
            can still paste text it can read into a message.
          </p>
          {error && (
            <p role="alert" className="modal__error">
              {error}
            </p>
          )}
          <div className="modal__actions">
            <button type="button" className="btn" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={pending || !label.trim()}>
              Share
            </button>
          </div>
        </form>
      </div>
    </ModalLayer>
  );
}

export function GuestLinkSettings({
  link,
  sessions,
  mcp,
  onRemoved,
}: {
  link: NetworkLinkView;
  sessions: readonly Session[];
  mcp: McpUiState | null;
  onRemoved: () => void;
}) {
  const [sessionId, setSessionId] = useState('');
  const [target, setTarget] = useState<GuestShareTarget | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const linkId = link.linkId;
  const shares = link.trust === 'guest' ? link.shares : [];
  const chosen = sessions.find((item) => item.id === sessionId);
  const canShare = canShareGuestLink(link);

  const remove = async (sessionId?: string) => {
    setPending(true);
    setError('');
    const result = await guestNetworkCall(
      sessionId
        ? { method: 'shares.remove', params: { linkId, sessionId } }
        : { method: 'link.remove', params: { linkId } },
    );
    setPending(false);
    if (!result.ok) setError(result.message);
    else if (!sessionId) onRemoved();
  };

  return (
    <div className="guest-settings">
      <h3>
        <bdi>{link.name}</bdi> · guest
      </h3>
      <p role="status">{guestLinkStatus(link)}</p>
      <h4>Shared sessions</h4>
      {shares.length === 0 ? (
        <p>No sessions shared.</p>
      ) : (
        <ul className="guest-settings__shares">
          {shares.map((share) => (
            <li key={share.sessionId}>
              <span>
                <bdi>{share.label}</bdi> · {share.tasks ? 'Tasks allowed' : 'Information only'}
              </span>
              <button
                type="button"
                className="btn btn--sm"
                disabled={pending}
                aria-label={`Remove share ${share.label}`}
                onClick={() => void remove(share.sessionId)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {canShare && sessions.length > 0 && (
        <div className="policycli__bar">
          <select
            className="modal__input"
            aria-label="Session to share"
            value={sessionId}
            onChange={(event) => setSessionId(event.target.value)}
          >
            <option value="">Select a session</option>
            {sessions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--sm"
            disabled={!chosen || pending}
            onClick={() => {
              if (chosen) setTarget(guestShareTarget(link, chosen, mcp));
            }}
          >
            Share session…
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="modal__error">
          {error}
        </p>
      )}
      <div>
        <button
          type="button"
          className="btn btn--danger btn--sm"
          disabled={pending}
          onClick={() => setConfirmRemove(true)}
        >
          Remove <bdi>{link.name}</bdi>
        </button>
      </div>
      {target && <GuestShareDialog target={target} onClose={() => setTarget(null)} />}
      {confirmRemove && (
        <ConfirmDialog
          state={{
            title: `Remove ${link.name}?`,
            message: 'This removes the guest link and every session shared with this guest.',
            confirmLabel: `Remove ${link.name}`,
            focusCancel: true,
            danger: true,
            onConfirm: () => void remove(),
          }}
          onClose={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}
