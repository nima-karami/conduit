import { useEffect, useId, useRef, useState } from 'react';
import { guestNameError, MAX_NAME_CHARS } from '../../src/network/addresses';
import {
  canRetryGuestJoin,
  inviteEndpoints,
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
  const pairing = network?.pairing?.pairingId === pairingId ? network.pairing : null;
  const [address, setAddress] = useState('');
  const [words, setWords] = useState('');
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
  const stage = pairingDialogStage(pairingId, network?.pairing?.pairingId, network?.pairing?.state);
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

  const close = async () => {
    if (busy) return;
    if (active) {
      setBusy(true);
      const result = await guestNetworkCall({ method: 'pairing.cancel', params: { pairingId } });
      setBusy(false);
      if (!result.ok) {
        setError(result.message);
        return;
      }
    }
    focus.restoreFocus();
    if (stage === 'done') onLinked(pairing?.peerMachineId ?? null);
    else onClose();
  };

  const join = async () => {
    const endpoints = inviteEndpoints(address);
    if (!endpoints) {
      setError('Enter the invite address with its port, such as 192.168.1.10:47391.');
      return;
    }
    const code = words.trim().split(/\s+/);
    if (code.length !== 3) {
      setError('Enter all three invite words.');
      return;
    }
    setBusy(true);
    setError('');
    setEditedPeerName(null);
    const result = await guestNetworkCall({
      method: 'pairing.join',
      params: { ...endpoints, code: code.join(' '), expectedTrust: 'guest' },
    });
    if (result.ok) setPairingId(result.pairingId ?? '');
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
    <ModalLayer onDismiss={() => void close()}>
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
            else if (!active) void close();
          }}
        >
          {joinForm && (
            <>
              <label htmlFor={`${id}-address`}>Invite address</label>
              <input
                id={`${id}-address`}
                className="modal__input"
                autoFocus
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                required
              />
              <label htmlFor={`${id}-words`}>Three invite words</label>
              <input
                id={`${id}-words`}
                className="modal__input"
                autoComplete="off"
                spellCheck={false}
                value={words}
                onChange={(e) => setWords(e.target.value)}
                required
              />
            </>
          )}
          {stage === 'showing-code' && pairing?.code && (
            <>
              <p>Give your guest these three words and an address.</p>
              <div className="guest-dialog__code">
                <code>{pairing.code.join(' ')}</code>
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(pairing.code?.join(' ') ?? '');
                      setCopied(true);
                    } catch {
                      setError('Could not copy the invite words.');
                    }
                  }}
                >
                  {copied ? 'Copied' : 'Copy words'}
                </button>
              </div>
              <p role="timer">
                {remaining === null
                  ? ''
                  : `Expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`}
              </p>
              {remaining !== null && remaining > 0 && remaining <= 60 && (
                <p role="status">Less than a minute left.</p>
              )}
              <ul aria-label="Invite addresses">
                {pairing.inviteAddresses?.map(({ linkAddress }) => (
                  <li key={linkAddress}>
                    <code>{linkAddress}</code>
                  </li>
                ))}
              </ul>
              <p>
                Use the same network or connect through Tailscale. Tailscale node sharing works.
              </p>
              <p>
                {forwardPorts &&
                  `Across the internet, forward ports ${forwardPorts} to this machine. `}
                Windows may show a firewall prompt. Public IPv6 is unsupported.
              </p>
            </>
          )}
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
              <p>Compare these fingerprint words with the other person before confirming.</p>
              <div className="guest-dialog__code">
                <code>{pairing.fingerprintWords?.join(' ')}</code>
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
                  className="btn"
                  disabled={busy}
                  onClick={() => void close()}
                >
                  {stage === 'done' ? 'Done' : active || !pairingId ? 'Cancel' : 'Close'}
                </button>
                {joinForm && (
                  <button type="submit" className="btn btn--primary" disabled={busy}>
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
