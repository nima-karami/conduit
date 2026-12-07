import type net from 'node:net';
import { LINK_PROTOCOL, PAIRING_WINDOW_MS } from '../../src/contracts/link-protocol';
import type {
  InviteAddress,
  NetworkPairingView,
  PairingViewState,
} from '../../src/contracts/network-state';
import type { LinkTrust } from '../../src/contracts/remote-principal';
import { guestNameError, normalizeGuestName } from '../../src/network/addresses';
import { isTailnetAddress } from '../../src/network/bind-addresses';
import { encodeFrame, FrameDecoder } from '../../src/network/frame-codec';
import { fingerprintWords, newCode, normalizeCode } from '../../src/network/pairing-code';
import {
  type JoinerState,
  joinerStart,
  joinerStep,
  type OpenerState,
  type OwnerKeyPair,
  openerStart,
  openerStep,
  type PairingFailReason,
  type PairingInput,
  type PairingMsg,
  type PairingOutcome,
  type PairingSelf,
  parsePairingMsg,
  shownFingerprint,
} from '../../src/network/pairing-protocol';
import type { AuditSink } from './audit-log';
import type { Identity } from './identity';
import { dialPairing, parseHostPort } from './listener';

// One pairing at a time, driven by the protocol in src/network/pairing-protocol.ts. This file only
// moves bytes and timers; every decision about a message is the protocol's.
// see docs/plans/2026-11-14-conduit-network-machinery.plan.md decisions 3, 5 and 10

export interface PairingService {
  start(trust?: LinkTrust): Promise<{
    pairingId: string;
    code: [string, string, string];
    addresses: string[];
    inviteAddresses: InviteAddress[];
    expiresAt: string;
  }>;
  join(
    code: string,
    endpoints: readonly InviteAddress[],
    expectedTrust?: LinkTrust,
  ): Promise<{ pairingId: string }>;
  confirm(pairingId: string, peerName?: string): void;
  needsListener(): boolean;
  stop(): void;
  decline(pairingId: string): void;
  cancel(pairingId: string): void;
  /** True only while an opener window shows its code and no joiner has connected yet. */
  windowOpen(): boolean;
  onPairingSocket(sock: net.Socket): void;
  view(): NetworkPairingView | null;
  pending(): NetworkPairingView | null;
}

export interface PairingDeps {
  identity(): Identity;
  selfName(): string;
  /** This server's certificate (PEM), sent in pair.id so the peer can pin it as the link's CA. */
  cert(): string;
  /** Starts the link listener if needed; its host:port addresses go in pair.id. */
  linkAddresses(): Promise<string[]>;
  /** Opens the pairing port for a window; its addresses are what the joiner types. */
  openPairingPort(): Promise<string[]>;
  /** The window is used or over: nothing more may connect to pair. Idempotent. */
  closePairingPort(): void;
  /** Re-pairing cannot change the trust on a previously pinned peer. */
  linkRefusal(
    machineId: string,
    serverKey: string,
    trust: LinkTrust,
  ): 'already-linked' | 'trust-conflict' | 'guest-store-unavailable' | null;
  /** Stores the link; false when it can't be stored (another link holds that machine id). */
  onLinked(
    outcome: Extract<PairingOutcome, { kind: 'linked' }>,
    endpoint: InviteAddress | null,
    peerName: string | null,
  ): boolean;
  /**
   * An owner key this server is owed over a link hasn't arrived yet: until it does, this server's
   * owner is undecided, so it may not pair (CON-27 re-review of R1, minor).
   */
  ownerPending(): boolean;
  generateOwnerKey(): OwnerKeyPair;
  audit: AuditSink;
  changed(): void;
  now(): number;
  rand(n: number): Buffer;
  /** Runs fn after ms; returns its cancel. */
  after(fn: () => void, ms: number): () => void;
  newId(): string;
  dialTimeoutMs?: number;
}

// Pairing messages are small and the peer is unauthenticated until the fingerprint is confirmed,
// so it may not make us buffer more than this.
const PAIRING_FRAME_MAX_BYTES = 64 * 1024;
/** A connection to the pairing port must send its first message within this, or it is dropped. */
export const PAIRING_FIRST_FRAME_MS = 10_000;
const LIVE: ReadonlySet<PairingViewState> = new Set([
  'showing-code',
  'connecting',
  'confirm',
  'waiting-peer',
]);
const isLive = (s: PairingViewState): boolean => LIVE.has(s);

// A window that simply expires is not audited: nobody connected, so nothing happened to record.
const FAIL_STATE: Record<PairingFailReason | 'declined' | 'cancelled', PairingViewState> = {
  'wrong-code': 'wrong-code',
  'bad-commit': 'mismatch',
  'different-owner': 'different-owner',
  'trust-conflict': 'trust-conflict',
  'already-linked': 'already-linked',
  'guest-store-unavailable': 'guest-store-unavailable',
  'wrong-trust': 'wrong-trust',
  declined: 'declined',
  expired: 'expired',
  used: 'used',
  incompatible: 'incompatible',
  cancelled: 'cancelled',
  protocol: 'failed',
};

type Proto = { role: 'opener'; s: OpenerState } | { role: 'joiner'; s: JoinerState };

interface Bound {
  sock: net.Socket;
  proto: Proto;
  decoder: FrameDecoder;
  /** Cancels the first-frame deadline once the peer has sent a whole message. */
  cancelFirstFrame?: () => void;
}

interface Pairing {
  view: NetworkPairingView;
  /** Normalized 'w1 w2 w3'; the opener's window code, or the joiner's typed code. */
  code: string;
  addresses: string[];
  endpoint: InviteAddress | null;
  localPeerName: string | null;
  /** Set once a socket is attached; null while the joiner is still dialing or the window is open. */
  bound: Bound | null;
  stopExpiry: (() => void) | null;
}

const exportPair = (pair: NonNullable<Identity['ownerKey']>): OwnerKeyPair => ({
  publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
});

export function createPairingService(deps: PairingDeps): PairingService {
  let current: Pairing | null = null;
  // Bumped by every start/join so a call overtaken while it awaits the listener gives up.
  let seq = 0;
  let openSeq = 0;
  let opening = false;
  const dialTimeoutMs = deps.dialTimeoutMs ?? 10_000;

  const expiresAt = (): string => new Date(deps.now() + PAIRING_WINDOW_MS).toISOString();

  const publish = (p: Pairing, patch: Partial<NetworkPairingView>): void => {
    p.view = { ...p.view, ...patch };
    // One attempt per window: once a joiner connects, or the window ends, the port shuts.
    if (p.view.role === 'opener' && p.view.state !== 'showing-code') deps.closePairingPort();
    deps.changed();
  };

  const stopTimer = (p: Pairing): void => {
    p.stopExpiry?.();
    p.stopExpiry = null;
  };

  const terminate = (p: Pairing, state: PairingViewState): void => {
    stopTimer(p);
    publish(p, { state, code: null });
  };

  const schedule = (p: Pairing): void => {
    p.stopExpiry = deps.after(() => onExpire(p), PAIRING_WINDOW_MS);
  };

  const selfFor = (addresses: string[]): PairingSelf => {
    const id = deps.identity();
    return {
      serverKeyRaw: id.serverKeyRaw,
      machineId: id.machineId,
      selfName: deps.selfName(),
      addresses,
      ownerKey: id.ownerKey === null ? null : exportPair(id.ownerKey),
      protocol: { major: LINK_PROTOCOL.major, minor: LINK_PROTOCOL.minor },
      cert: deps.cert(),
    };
  };

  const send = (b: Bound, out: PairingMsg[]): void => {
    for (const m of out) b.sock.write(encodeFrame(m));
  };

  const peerOf = (b: Bound): string | null => b.proto.s.peerId?.machineId ?? null;

  function attach(p: Pairing, sock: net.Socket, proto: Proto): Bound {
    const b: Bound = { sock, proto, decoder: new FrameDecoder(PAIRING_FRAME_MAX_BYTES) };
    p.bound = b;
    sock.on('data', (chunk: Buffer) => onData(p, b, chunk));
    // A socket error is followed by close; the first one ends the pairing, the second is a no-op.
    sock.on('close', () => lost(p, b));
    sock.on('error', () => lost(p, b));
    sock.resume();
    return b;
  }

  function conclude(
    p: Pairing,
    b: Bound,
    outcome: PairingOutcome,
    out: PairingMsg[],
    remote = false,
  ): void {
    send(b, out);
    stopTimer(p);
    if (outcome.kind === 'linked' && !deps.onLinked(outcome, p.endpoint, p.localPeerName)) {
      publish(p, { state: 'failed', code: null });
      deps.audit.record({
        kind: 'pairing.failed',
        peer: outcome.peer.machineId,
        detail: { reason: 'machine-id-taken' },
      });
    } else if (outcome.kind === 'linked') {
      publish(p, {
        state: 'done',
        code: null,
        fingerprint: outcome.fingerprint,
        peerName: p.localPeerName ?? outcome.peer.selfName,
        peerMachineId: outcome.peer.machineId,
      });
      deps.audit.record({
        kind: 'pairing.linked',
        peer: outcome.peer.machineId,
        detail: { fingerprint: outcome.fingerprint, trust: outcome.trust },
      });
    } else {
      let state = FAIL_STATE[outcome.reason];
      if (remote && state === 'already-linked') state = 'peer-already-linked';
      else if (remote && state === 'guest-store-unavailable')
        state = 'peer-guest-store-unavailable';
      else if (remote && state === 'wrong-trust') state = 'trust-conflict';
      publish(p, { state, code: null, peerName: b.proto.s.peerId?.selfName ?? p.view.peerName });
      deps.audit.record({
        kind: 'pairing.failed',
        peer: peerOf(b),
        detail: { reason: outcome.reason },
      });
    }
    b.sock.end();
  }

  function step(p: Pairing, b: Bound, input: PairingInput): void {
    const r =
      b.proto.role === 'opener' ? openerStep(b.proto.s, input) : joinerStep(b.proto.s, input);
    if (r.done) {
      conclude(p, b, r.done, r.out, input.kind === 'msg' && input.msg.t === 'pair.fail');
      return;
    }
    send(b, r.out);
    refresh(p, b);
  }

  /** The fingerprint is shown once the protocol has verified the reveal; until then we wait. */
  function refresh(p: Pairing, b: Bound): void {
    if (p.view.state !== 'connecting') return;
    const fp = shownFingerprint(b.proto.s);
    if (fp === null) return;
    const { peerId: peer, peerKeyRaw, trust } = b.proto.s;
    const reason =
      peer && peerKeyRaw
        ? deps.linkRefusal(peer.machineId, peerKeyRaw.toString('base64'), trust)
        : null;
    if (reason) {
      conclude(p, b, { kind: 'failed', reason }, [{ t: 'pair.fail', reason }]);
      return;
    }
    publish(p, {
      state: 'confirm',
      trust,
      fingerprint: fp,
      fingerprintWords: fingerprintWords(fp),
      peerName: peer?.selfName ?? null,
      peerMachineId: peer?.machineId ?? null,
    });
  }

  function onData(p: Pairing, b: Bound, chunk: Buffer): void {
    if (!isLive(p.view.state)) return;
    const { frames, error } = b.decoder.push(chunk);
    if (frames.length > 0) {
      b.cancelFirstFrame?.();
      b.cancelFirstFrame = undefined;
    }
    for (const raw of frames) {
      if (!isLive(p.view.state)) return;
      const msg = parsePairingMsg(raw);
      if (msg === null) {
        conclude(p, b, { kind: 'failed', reason: 'protocol' }, [
          { t: 'pair.fail', reason: 'protocol' },
        ]);
        return;
      }
      step(p, b, { kind: 'msg', msg });
    }
    if (error !== null && isLive(p.view.state)) {
      conclude(p, b, { kind: 'failed', reason: 'protocol' }, [
        { t: 'pair.fail', reason: 'protocol' },
      ]);
    }
  }

  /** The socket went away before the protocol finished: nothing about the peer is trusted. */
  function lost(p: Pairing, b: Bound): void {
    if (!isLive(p.view.state)) return;
    stopTimer(p);
    publish(p, { state: 'failed', code: null });
    deps.audit.record({ kind: 'pairing.failed', peer: peerOf(b), detail: { reason: 'closed' } });
    b.sock.destroy();
  }

  function onExpire(p: Pairing): void {
    p.stopExpiry = null;
    if (!isLive(p.view.state)) return;
    if (p.bound === null) {
      terminate(p, 'expired');
      return;
    }
    step(p, p.bound, { kind: 'expire' });
  }

  function cancelPairing(p: Pairing): void {
    if (p.bound === null) {
      terminate(p, 'cancelled');
      return;
    }
    step(p, p.bound, { kind: 'cancel' });
  }

  function cancelCurrent(): void {
    if (current !== null && isLive(current.view.state)) cancelPairing(current);
  }

  /** The window that can take a joiner right now, or null. */
  function openWindow(): Pairing | null {
    const p = current;
    return p !== null && p.view.role === 'opener' && p.view.state === 'showing-code' ? p : null;
  }

  function live(pairingId: string): Pairing | null {
    const p = current;
    return p !== null && p.view.pairingId === pairingId && isLive(p.view.state) ? p : null;
  }

  function pendingInvite(): Pairing | null {
    const p = current;
    return p?.view.role === 'opener' && p.view.trust === 'guest' && isLive(p.view.state) ? p : null;
  }

  const begin = (opensListener: boolean, trust: LinkTrust): number => {
    if (pendingInvite()) throw new Error('You have an invite waiting. Cancel it to join this one.');
    if (trust === 'own' && deps.ownerPending()) throw new Error('owner_pending');
    opening = opensListener;
    const mine = ++seq;
    cancelCurrent();
    return mine;
  };

  const prepare = async <T>(mine: number, open: () => Promise<T>): Promise<T> => {
    try {
      const result = await open();
      if (mine !== seq) throw new Error('superseded');
      return result;
    } catch (err) {
      if (mine === seq) {
        opening = false;
        deps.changed();
      }
      throw err;
    }
  };

  async function dialJoin(
    p: Pairing,
    endpoints: readonly InviteAddress[],
    expectedTrust: LinkTrust,
  ) {
    let conn: net.Socket | null = null;
    for (const endpoint of endpoints) {
      if (!isLive(p.view.state)) break;
      try {
        conn = await dialPairing(endpoint.pairingAddress, dialTimeoutMs);
      } catch {
        // Only transport failures permit trying the next address.
        continue;
      }
      p.endpoint = endpoint;
      break;
    }
    if (conn === null) {
      if (isLive(p.view.state)) terminate(p, 'unreachable');
      return;
    }
    if (!isLive(p.view.state)) {
      conn.destroy();
      return;
    }
    try {
      const started = joinerStart(
        { self: selfFor(p.addresses), rand: deps.rand },
        p.code,
        expectedTrust,
      );
      const b = attach(p, conn, { role: 'joiner', s: started.state });
      send(b, started.out);
    } catch (error) {
      conn.destroy();
      throw error;
    }
  }

  return {
    async start(trust = 'own') {
      const view = pendingInvite()?.view;
      if (trust === 'guest' && view?.code && view.expiresAt && view.inviteAddresses) {
        return {
          pairingId: view.pairingId,
          code: view.code,
          addresses: view.inviteAddresses.map(({ pairingAddress }) => pairingAddress),
          inviteAddresses: view.inviteAddresses,
          expiresAt: view.expiresAt,
        };
      }
      const mine = begin(true, trust);
      const opener = ++openSeq;
      const code = newCode(deps.rand);
      const { addresses, shown, inviteAddresses } = await prepare(mine, async () => {
        const addresses = await deps.linkAddresses();
        if (mine !== seq) throw new Error('superseded');
        const shown = await deps.openPairingPort();
        // If a join or stop overtook this call, close only the port this opener owns.
        if (mine !== seq && opener === openSeq) deps.closePairingPort();
        const inviteAddresses = shown.flatMap((pairingAddress) => {
          const host = parseHostPort(pairingAddress)?.host;
          const linkAddress = addresses.find((address) => parseHostPort(address)?.host === host);
          return linkAddress === undefined ? [] : [{ linkAddress, pairingAddress }];
        });
        const priority = (address: InviteAddress): number => {
          const host = parseHostPort(address.linkAddress)?.host ?? '';
          if (isTailnetAddress(host)) return 0;
          return host.startsWith('127.') || host === '::1' ? 2 : 1;
        };
        inviteAddresses.sort((a, b) => priority(a) - priority(b));
        if (trust === 'guest' && inviteAddresses.length === 0) {
          deps.closePairingPort();
          throw new Error('no address can serve both pairing and the link');
        }
        return { addresses, shown, inviteAddresses };
      });
      const pairingId = deps.newId();
      const expires = expiresAt();
      const p: Pairing = {
        view: {
          pairingId,
          role: 'opener',
          trust,
          state: 'showing-code',
          code,
          inviteAddresses,
          expiresAt: expires,
          fingerprint: null,
          peerName: null,
          peerMachineId: null,
        },
        code: code.join(' '),
        addresses,
        endpoint: null,
        localPeerName: null,
        bound: null,
        stopExpiry: null,
      };
      // The promise resolution above can itself be overtaken before this continuation runs.
      if (mine !== seq) throw new Error('superseded');
      current = p;
      opening = false;
      schedule(p);
      deps.changed();
      return { pairingId, code, addresses: shown, inviteAddresses, expiresAt: expires };
    },

    async join(codeInput, endpoints, expectedTrust = 'own') {
      const code = normalizeCode(codeInput);
      if (code === null) throw new Error('bad_code');
      begin(false, expectedTrust);
      // Joiners learn trust from the inviter. Binding before that would open a guest listener.
      const pairingId = deps.newId();
      const p: Pairing = {
        view: {
          pairingId,
          role: 'joiner',
          trust: null,
          state: 'connecting',
          code: null,
          expiresAt: expiresAt(),
          fingerprint: null,
          peerName: null,
          peerMachineId: null,
        },
        code,
        addresses: [],
        endpoint: null,
        localPeerName: null,
        bound: null,
        stopExpiry: null,
      };
      current = p;
      opening = false;
      schedule(p);
      deps.changed();

      void dialJoin(p, endpoints, expectedTrust).catch((error: unknown) => {
        if (!isLive(p.view.state)) return;
        p.bound?.sock.destroy();
        terminate(p, 'failed');
        deps.audit.record({
          kind: 'pairing.failed',
          peer: null,
          detail: {
            reason: error instanceof Error ? error.message : String(error),
          },
        });
      });
      return { pairingId };
    },

    confirm(pairingId, peerName) {
      const p = live(pairingId);
      if (p === null || p.bound === null || p.view.state !== 'confirm') return;
      if (p.view.trust === 'guest') {
        const name = peerName ?? '';
        const error = guestNameError(name);
        if (error) throw new Error(error);
        p.localPeerName = normalizeGuestName(name);
      }
      step(p, p.bound, { kind: 'confirm' });
      if (isLive(p.view.state)) publish(p, { state: 'waiting-peer' });
    },

    decline(pairingId) {
      const p = live(pairingId);
      if (p === null || p.bound === null) return;
      if (p.view.state !== 'confirm' && p.view.state !== 'waiting-peer') return;
      step(p, p.bound, { kind: 'decline' });
    },

    cancel(pairingId) {
      const p = live(pairingId);
      if (p !== null) cancelPairing(p);
    },

    needsListener: () => opening || (current?.view.role === 'opener' && isLive(current.view.state)),
    stop() {
      seq++;
      opening = false;
      cancelCurrent();
      deps.closePairingPort();
    },

    windowOpen: () => openWindow() !== null,

    onPairingSocket(sock) {
      const p = openWindow();
      if (p === null) {
        // The refused socket has no pairing state to update, so its error has no consequence.
        sock.on('error', () => undefined);
        sock.end(encodeFrame({ t: 'pair.fail', reason: 'used' }));
        return;
      }
      const started = openerStart({
        self: selfFor(p.addresses),
        rand: deps.rand,
        code: p.code,
        trust: p.view.trust ?? 'own',
        generateOwnerKey: deps.generateOwnerKey,
      });
      const b = attach(p, sock, { role: 'opener', s: started });
      // A silent connection would hold the one-attempt window open until it expires.
      b.cancelFirstFrame = deps.after(() => sock.destroy(), PAIRING_FIRST_FRAME_MS);
      publish(p, { state: 'connecting' });
    },

    pending() {
      const p = pendingInvite();
      return p ? { ...p.view } : null;
    },

    view() {
      return current === null ? null : { ...current.view };
    },
  };
}
