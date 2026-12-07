import { useEffect, useId, useRef, useState } from 'react';
import { guestNameError, MAX_NAME_CHARS } from '../../src/network/addresses';
import { formatGuestInvite, parseGuestInvite } from '../../src/network/guest-invite';
import {
  canRetryGuestJoin,
  inviteForwardingPorts,
  pairingDialogStage,
  pairingName,
  pairingStatus,
} from '../guest-links-view-model';
import { guestNetworkCall, useNetworkState } from '../network-store';
import { useFocusTrap } from '../use-focus-trap';
import { ModalLayer } from './modal-layer';

export function GuestPairingDialog({
  mode,
  onClose,
  onLinked,
}: {
  mode: 'invite' | 'join';
  onClose: () => void;
  onLinked: (machineId: string | null) => void;
}) {
  const network = useNetworkState();
  const [pairingId, setPairingId] = useState('');
  const [observedId, setObservedId] = useState<string>();
  const view = network?.pairing;
  const pairing = view?.pairingId === pairingId ? view : null;
  const pendingInvite = mode === 'join' ? network?.pendingInvite : null;
  const [blocked, setBlocked] = useState(false);
  const [cancelledInviteId, setCancelledInviteId] = useState<string>();
  const inviteWaiting = blocked || (pendingInvite && pendingInvite.pairingId !== cancelledInviteId);
  const [paste, setPaste] = useState('');
  const parsed = parseGuestInvite(paste);
  const [editedPeerName, setEditedPeerName] = useState<string | null>(null);
  const { labelName, value: peerName } = pairingName(pairing?.peerName, editedPeerName);
  const [busy, setBusy] = useState(mode === 'invite');
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const focus = useFocusTrap(dialog);
  const id = useId();
  const stage = pairingDialogStage(pairingId, view?.pairingId, view?.state, observedId);
  const retryJoin = canRetryGuestJoin(mode, stage);
  const joinForm = mode === 'join' && (!pairingId || retryJoin);
  const forwardPorts = inviteForwardingPorts(pairing?.inviteAddresses ?? []);
  const confirming = stage === 'confirm';
  const nameError = confirming ? guestNameError(peerName) : null;
  const active =
    stage === 'showing-code' || stage === 'connecting' || confirming || stage === 'waiting-peer';
  const remaining = pairing?.expiresAt
    ? Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000))
    : null;

  useEffect(() => {
    if (pairing) setObservedId(pairing.pairingId);
  }, [pairing]);

  useEffect(() => {
    if (mode !== 'invite') return;
    dialog.current?.focus();
    void guestNetworkCall({ method: 'pairing.start', params: { trust: 'guest' } }).then(
      (result) => {
        if (result.ok) setPairingId(result.pairingId ?? '');
        else setError(result.message);
        setBusy(false);
      },
    );
  }, [mode]);

  useEffect(() => {
    if (stage !== 'showing-code') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [stage]);

  useEffect(() => {
    if (confirming) nameInput.current?.focus();
  }, [confirming]);

  useEffect(() => {
    if (stage === 'done') doneButton.current?.focus();
  }, [stage]);

  const close = () => {
    focus.restoreFocus();
    if (stage === 'done') onLinked(pairing?.peerMachineId ?? null);
    else onClose();
  };
  const cancel = async () => {
    if (busy) return;
    if (!active) {
      close();
      return;
    }
    setBusy(true);
    const result = await guestNetworkCall({ method: 'pairing.cancel', params: { pairingId } });
    setBusy(false);
    if (!result.ok) setError(result.message);
    else close();
  };

  const cancelPendingInvite = async () => {
    if (busy || !pendingInvite) return;
    setBusy(true);
    setError('');
    const result = await guestNetworkCall({
      method: 'pairing.cancel',
      params: { pairingId: pendingInvite.pairingId },
    });
    if (result.ok) {
      setCancelledInviteId(pendingInvite.pairingId);
      setBlocked(false);
    } else setError(result.message);
    setBusy(false);
  };

  const join = async () => {
    if (inviteWaiting) return;
    if (!parsed) {
      setError('That doesn’t look like a Conduit invite. Paste the whole message.');
      return;
    }
    setBusy(true);
    setError('');
    setEditedPeerName(null);
    const result = await guestNetworkCall({
      method: 'pairing.join',
      params: { ...parsed, expectedTrust: 'guest' },
    });
    if (result.ok) setPairingId(result.pairingId ?? '');
    else if (result.reason === 'invite_pending') setBlocked(true);
    else setError(result.message);
    setBusy(false);
  };

  const confirmPeer = async (accept: boolean) => {
    if (busy) return;
    setBusy(true);
    setError('');
    const result = await guestNetworkCall(
      accept
        ? { method: 'pairing.confirm', params: { pairingId, peerName: peerName.trim() } }
        : { method: 'pairing.decline', params: { pairingId } },
    );
    if (!result.ok) setError(result.message);
    setBusy(false);
  };

  return (
    <ModalLayer
      onDismiss={() => {
        if (mode === 'invite' || !active) close();
        else void cancel();
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal machine-dialog guest-dialog"
        role="dialog"
        aria-modal
        aria-labelledby={id}
      >
        <div className="modal__head">
          <span id={id} className="modal__title modal__title--compact">
            {mode === 'invite' ? 'Invite someone' : 'Join an invite'}
          </span>
        </div>
        <form
          className="modal__body guest-dialog__body"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (confirming && pairing?.trust === 'guest' && pairing.fingerprintWords && !nameError)
              void confirmPeer(true);
            else if (joinForm) void join();
            else if (!active) close();
          }}
        >
          <ol className="guest-dialog__steps" aria-label="Invite steps">
            {['Send the invite', 'Compare words', 'Choose access'].map((step, index) => (
              <li
                key={step}
                aria-current={
                  (stage === 'done' ? 2 : confirming || stage === 'waiting-peer' ? 1 : 0) === index
                    ? 'step'
                    : undefined
                }
              >
                {index + 1} · {step}
              </li>
            ))}
          </ol>
          {joinForm && (
            <>
              <label htmlFor={`${id}-paste`}>Paste the invite they sent you</label>
              <textarea
                id={`${id}-paste`}
                className="modal__input"
                autoFocus
                spellCheck={false}
                rows={5}
                value={paste}
                onChange={(e) => {
                  setPaste(e.target.value);
                  setError('');
                }}
              />
              <p>
                {parsed
                  ? `Found ${parsed.addresses[0]?.linkAddress} and the words “${parsed.code}”.`
                  : 'One message holds the address and the three words.'}
              </p>
            </>
          )}
          {stage === 'showing-code' &&
            pairing?.code &&
            (() => {
              const addresses = pairing.inviteAddresses ?? [];
              const invite = formatGuestInvite(addresses, pairing.code);
              return (
                <>
                  <pre className="guest-dialog__code">
                    {invite.split('\n').slice(0, 3).join('\n')}
                  </pre>
                  <div>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(invite);
                          setCopied(true);
                        } catch {
                          setError('Could not copy the invite.');
                        }
                      }}
                    >
                      {copied ? 'Copied' : 'Copy invite'}
                    </button>
                  </div>
                  <p>
                    Works once.{' '}
                    {remaining !== null && remaining > 60
                      ? `Expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}. `
                      : 'Less than a minute left. '}
                    You both need the same network or Tailscale.
                  </p>
                  <details>
                    <summary>Trouble connecting?</summary>
                    <ul aria-label="Invite addresses">
                      {addresses.map(({ linkAddress }) => (
                        <li key={linkAddress}>
                          <code>{linkAddress}</code>
                        </li>
                      ))}
                    </ul>
                    <p>
                      {forwardPorts &&
                        `Across the internet, forward ports ${forwardPorts} to this machine. `}
                      Windows may show a firewall prompt. Public IPv6 is unsupported.
                    </p>
                  </details>
                </>
              );
            })()}
          {(confirming || stage === 'waiting-peer') && pairing?.trust === 'guest' && (
            <>
              <p>
                {mode === 'join' ? (
                  <>
                    <bdi>{pairing.peerName}</bdi> invited you as a guest.
                  </>
                ) : (
                  <>
                    Inviting <bdi>{pairing.peerName}</bdi> as a guest.
                  </>
                )}
              </p>
              <p>Read these to each other. They must be the same on both screens.</p>
              <div className="guest-dialog__code">
                <code>{pairing.fingerprintWords?.[0]}</code>
                <code>{pairing.fingerprintWords?.[1]}</code>
                <code>{pairing.fingerprintWords?.[2]}</code>
              </div>
              {confirming && (
                <>
                  <label htmlFor={`${id}-name`}>
                    Name for <bdi>{labelName}</bdi>
                  </label>
                  <input
                    ref={nameInput}
                    maxLength={MAX_NAME_CHARS}
                    id={`${id}-name`}
                    className="modal__input"
                    aria-invalid={!!nameError}
                    aria-describedby={nameError ? `${id}-name-error` : undefined}
                    value={peerName}
                    onChange={(e) => setEditedPeerName(e.target.value)}
                    required
                  />
                  {nameError && (
                    <p id={`${id}-name-error`} className="modal__error" role="alert">
                      {nameError}
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {confirming && pairing?.trust !== 'guest' && (
            <p role="alert">This isn’t a guest invite. Ask for a guest invite.</p>
          )}
          {inviteWaiting && (
            <p className="modal__error" role="alert">
              {pairingStatus('invite-pending')}
            </p>
          )}
          {error && (
            <p className="modal__error" role="alert">
              {error}
            </p>
          )}
          {stage === 'expired' ? (
            <p role="alert">{pairingStatus('expired')}</p>
          ) : (
            <p role="status">
              {stage
                ? pairingStatus(stage, pairing?.peerName)
                : busy
                  ? mode === 'invite'
                    ? 'Starting invite…'
                    : 'Connecting…'
                  : ''}
            </p>
          )}
          <div className="modal__actions">
            {inviteWaiting && (
              <button
                type="button"
                className="btn"
                disabled={busy || !pendingInvite}
                onClick={() => void cancelPendingInvite()}
              >
                Cancel invite
              </button>
            )}
            {mode === 'invite' && active && !confirming && (
              <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>
                Cancel invite
              </button>
            )}
            {confirming ? (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void confirmPeer(false)}
                >
                  Decline
                </button>
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={
                    busy || pairing?.trust !== 'guest' || !pairing.fingerprintWords || !!nameError
                  }
                >
                  Confirm
                </button>
              </>
            ) : (
              <>
                <button
                  ref={doneButton}
                  type="button"
                  className={mode === 'invite' && active ? 'btn btn--primary' : 'btn'}
                  disabled={busy}
                  onClick={() => {
                    if (mode === 'invite' || !active) close();
                    else void cancel();
                  }}
                >
                  {stage === 'done'
                    ? 'Done'
                    : mode === 'invite' && active
                      ? 'Close, keep waiting'
                      : active || !pairingId
                        ? 'Cancel'
                        : 'Close'}
                </button>
                {joinForm && (
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={busy || !!inviteWaiting}
                  >
                    {retryJoin || error ? 'Retry' : 'Join'}
                  </button>
                )}
              </>
            )}
          </div>
        </form>
      </div>
    </ModalLayer>
  );
}
