import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type tls from 'node:tls';
import {
  type Capabilities,
  type Capability,
  GUEST_FRAME_BUDGET_BYTES,
  GUEST_FRAME_WINDOW_MS,
  HELLO_NONCE_BYTES,
  type HelloFrame,
  helloPlatform,
  LINK_FEATURES,
  LINK_PING_MS,
  LINK_PROTOCOL,
  type LinkFeature,
  type LinkFrame,
  type LinkState,
  MUTUAL_LINK_MIN_MINOR,
  OWN_DEFAULT_CAPABILITIES,
  SPACE_SYNC_MIN_MINOR,
} from '../../src/contracts/link-protocol';
import type { GuestSessionDirectoryRow, NetworkLinkView } from '../../src/contracts/network-state';
import type {
  AddSshPeerResult,
  SshDial,
  SshDialed,
  SshEndpoint,
  SshFailure,
} from '../../src/contracts/ssh-link';
import { printableName } from '../../src/network/addresses';
import { deriveMachineId } from '../../src/network/identity-file';
import type { MessageEnvelope } from '../../src/network/inbound-ids';
import { admits, frameLane, type LinkChannel, sendChannel } from '../../src/network/link-channel';
import { isController, type LinkRecord, ownLinkCapabilities } from '../../src/network/link-file';
import { dialable, linkPolicy, listens } from '../../src/network/link-policy';
import {
  backoffMs,
  initialLinkState,
  keepConnection,
  type LinkStateMachine,
  linkEvent,
} from '../../src/network/link-state';
import { machinePlatformOf } from '../../src/network/machine-platform';
import { fingerprintWords } from '../../src/network/pairing-code';
import { MAX_NAME_CHARS } from '../../src/network/pairing-protocol';
import type { AuditSink } from './audit-log';
import { createGuestPacer } from './guest-pacing';
import { type Identity, signProof, verifyProof } from './identity';
import {
  type ConnectionError,
  type ConnectionOptions,
  type HelloProof,
  type LinkConnection,
  openConnection,
  type Refused,
} from './link-connection';
import type { LinkStore } from './link-store';
import { dial, type NetLog } from './listener';

// Owns every linked peer's connection and state (plan decisions 6 and 11). A TLS socket is already
// pinned to the stored server key by the listener or by dial; an ssh stream is pinned by its hello
// alone (plan decision 6), because the ssh session is the proof of access. The hello check below
// adds the owner key and machine id, so a peer whose identity changed never gets a frame through.

type OwnLinkView = Omit<Extract<NetworkLinkView, { trust: 'own' }>, 'snapshot'>;
type GuestLinkView = Omit<
  Extract<NetworkLinkView, { trust: 'guest' }>,
  'snapshot' | 'guestDirectory' | 'access'
> & {
  guestDirectory: GuestSessionDirectoryRow[];
};
export type LinkView = OwnLinkView | GuestLinkView;

export interface LinkManagerDeps {
  identity(): Identity;
  selfName(): string;
  /** This server's version, sent in the hello so an ssh controller can record it. */
  appVersion: string;
  tls(): { cert: string; key: string };
  store: LinkStore;
  audit: AuditSink;
  log: NetLog;
  now(): number;
  rand(): number;
  /** Runs fn after ms; returns its cancel. */
  after(fn: () => void, ms: number): () => void;
  /** Every frame that isn't link control: messages, snapshots, views, drive. */
  onFrame(machineId: string, frame: LinkFrame, channel: LinkChannel | null): void;
  onMalformedMessage(machineId: string, envelope: MessageEnvelope): void;
  onMalformedSpaceSync?(machineId: string): void;
  /** Fired on any change a view would show. */
  changed(): void;
  /** The owner private key arrived over this link: verify and store it; false refuses it. */
  onOwnerKey(pair: { publicKey: string; privateKey: string }): boolean;
  /** A live connection was swapped for a new one: frames on the old one may never have landed. */
  reconnected(machineId: string, channel: LinkChannel, cause: 'replacement' | 'fallback'): void;
  connectionReplaced(
    machineId: string,
    channel: LinkChannel,
    cause: 'replacement' | 'fallback',
  ): void;
  /** Opens the ssh child for an ssh peer; the bridge's preamble has already proved access. */
  sshDial: SshDial;
  dialTimeoutMs?: number;
  pingMs?: number;
}

/**
 * Why an ssh peer's claimed identity is refused before any signature or store write. `markId` is the
 * record whose state the refusal moves, and `machine` the record a conflict names.
 */
type ClaimRefusal =
  | { reason: 'bad-hello' }
  | { reason: 'incompatible'; machine: string }
  | { reason: 'identity-changed'; markId: string }
  | { reason: 'identity-conflict'; machine: string };

/** A waiter's answer: up, or why the last dial failed (null for a plain timeout or abort). */
export type WaitUpResult = { up: true } | { up: false; failure: SshFailure | null };

export interface LinkManager {
  start(): void;
  stop(): Promise<void>;
  /** The listener's question for a pinned key: a live link or a recent tombstone, else unknown. */
  knows(peerKeyRaw: Buffer): boolean;
  accept(sock: tls.TLSSocket, peerKeyRaw: Buffer): void;
  /** A controller came in over an ssh stream: its hello pins it, then the link runs as usual. */
  acceptStream(stream: Duplex): void;
  /** Dials an ssh target, pins the peer from its hello, and links it. */
  addSshPeer(ssh: SshEndpoint, expected?: LinkRecord): Promise<AddSshPeerResult>;
  add(record: LinkRecord): void;
  /**
   * Clears `enabled` on a pinned ssh machine and closes its link, so nothing redials it. False for an
   * unknown peer, or one whose record has no machine block to hold the flag (plan decision 1).
   */
  disconnect(machineId: string): boolean;
  /** Sets `enabled` and redials now. False under the same conditions as disconnect. */
  enable(machineId: string): boolean;
  /**
   * Resolves once the link is up, or once a dial has failed (its reason is then in the result), or at
   * ms, on abort, or when the peer is terminal. A failure ends the wait at once: a host key prompt
   * or a refused login does not change while the wait runs.
   */
  waitUp(machineId: string, ms: number, signal: AbortSignal): Promise<WaitUpResult>;
  revoke(machineId: string): boolean;
  /**
   * Drops a machine we no longer keep: its connection closes with no revoked frame (the far side
   * keeps its own record), it never redials, pending calls end, and its record is deleted with no
   * tombstone. False for a machine this manager does not know.
   */
  forget(machineId: string): boolean;
  forgetDialed(machineId: string): boolean;
  /** True for an SSH peer that has dialed us. */
  isSshController(machineId: string): boolean;
  setAlertsMuted(machineId: string, muted: boolean): 'ok' | 'not-found' | 'refused';
  setCapability(
    machineId: string,
    capability: Capability,
    on: boolean,
    expectedToken: string,
  ): 'ok' | 'not-found' | 'conflict' | 'refused';
  setAddresses(machineId: string, addresses: string[]): boolean;
  /** Null when the link isn't up; otherwise whether the socket still has room. */
  send(machineId: string, frame: LinkFrame): boolean | null;
  waitWritable(machineId: string): Promise<void> | undefined;
  guestPace(machineId: string, bytes: number): number;
  views(): LinkView[];
  view(machineId: string): LinkView | null;
  channelState(machineId: string, channel: LinkChannel): LinkState | null;
  messagingView(machineId: string): LinkView | null;
  /** The protocol minor the peer's hello reported; null until its hello has landed. */
  peerMinor(machineId: string, channel?: LinkChannel): number | null;
  spaceSyncMinor(machineId: string): number | null;
  peerHasFeature(machineId: string, feature: LinkFeature, channel?: LinkChannel): boolean;
  onRevoked(listener: (machineId: string, removed: LinkRecord) => void): () => void;
}

interface PeerChannel {
  sm: LinkStateMachine;
  conn: LinkConnection | null;
  dialer: string | null;
  attempt: number;
  peerHello: HelloFrame | null;
}

interface Peer {
  record: LinkRecord;
  channels: Record<LinkChannel, PeerChannel>;
  directionRefusedAt?: number;
  rateLimitAttempts: number;
  outboundBudget?: ReturnType<typeof createGuestPacer>;
  lastGuestDirectory?: string;
  cancelRetry: (() => void) | null;
  dialing: boolean;
  /** An address edit landed during a dial: retry at once when it ends, not after backoff. */
  redial: boolean;
  revokedBy: 'me' | 'peer' | null;
  lastActivity: number | null;
  /** Why the latest dial ended before its hello; cleared when a dial starts, and when the link is up. */
  lastDialFailure: SshFailure | null;
  inboundBudget?: { from: number; bytes: number };
}

const TERMINAL: readonly LinkState[] = ['revoked', 'incompatible', 'identity-changed'];

/** A peer still waiting for the owner key we owe it has none yet; any other mismatch is a change. */
const b64 = (b: Buffer): string => b.toString('base64');
// A tick this many intervals apart means the process slept: timers fire late, so redial now.
const WAKE_GAP_FACTOR = 3;
const sameCapabilities = (x: Capabilities, y: Capabilities): boolean =>
  x.messaging === y.messaging && x.monitor === y.monitor && x.drive === y.drive;

export function createLinkManager(deps: LinkManagerDeps): LinkManager {
  const peers = new Map<string, Peer>();
  const revokedListeners = new Set<(machineId: string, removed: LinkRecord) => void>();
  let stopped = true;
  let cancelTicker: (() => void) | null = null;

  const iso = (t: number) => new Date(t).toISOString();
  const channels: readonly LinkChannel[] = ['dialed', 'accepted'];
  const primary = (p: Peer): PeerChannel =>
    p.channels[p.record.transport === 'ssh' && p.record.ssh === null ? 'accepted' : 'dialed'];
  const isMutual = (p: Peer): boolean => p.record.ssh !== null && isController(p.record);
  const connectionFor = (p: Peer, frame: LinkFrame['t']): LinkConnection | null => {
    if (!isMutual(p)) return terminal(p) ? null : primary(p).conn;
    const selected = sendChannel(frameLane(frame), {
      dialed: !terminal(p, p.channels.dialed) && p.channels.dialed.conn !== null,
      accepted: !terminal(p, p.channels.accepted) && p.channels.accepted.conn !== null,
    });
    return selected === null ? null : p.channels[selected].conn;
  };
  const spaceSyncMinor = (p: Peer): number | null => {
    const selected = connectionFor(p, 'space.sync');
    if (selected === null) return null;
    const channel = channels.find((id) => p.channels[id].conn === selected);
    return channel === undefined ? null : (p.channels[channel].peerHello?.protocol.minor ?? null);
  };
  const freshChannel = (): PeerChannel => ({
    sm: initialLinkState(deps.now()),
    conn: null,
    dialer: null,
    attempt: 0,
    peerHello: null,
  });
  const resetStates = (p: Peer): void => {
    for (const channel of channels) {
      const current = p.channels[channel];
      if (terminal(p, current)) current.sm = initialLinkState(deps.now());
    }
  };
  const closeChannels = (p: Peer, reason: string, notice?: LinkFrame): void => {
    for (const channel of channels) {
      const current = p.channels[channel];
      const conn = current.conn;
      current.conn = null;
      current.dialer = null;
      if (notice) conn?.send(notice);
      conn?.close(reason);
    }
  };
  const event = (p: Peer, e: Parameters<typeof linkEvent>[1], current = primary(p)): void => {
    const before = current.sm.state;
    current.sm = linkEvent(current.sm, e);
    if (current.sm.state !== before) {
      if (current.sm.state === 'down' || before === 'down' || TERMINAL.includes(current.sm.state)) {
        deps.audit.record({
          kind: 'link.state',
          peer: p.record.machineId,
          detail: { from: before, to: current.sm.state },
        });
      }
      deps.changed();
      for (const wake of [...waiters]) wake();
    }
  };

  /** A fresh nonce per connection: the peer's proof is over it, so an old proof cannot be replayed. */
  const ownHello = (capabilities: Capabilities, guest: boolean): HelloFrame & { nonce: string } => {
    const id = deps.identity();
    return {
      t: 'hello',
      protocol: { major: LINK_PROTOCOL.major, minor: LINK_PROTOCOL.minor },
      machineId: id.machineId,
      serverKey: b64(id.serverKeyRaw),
      ownerKey: guest
        ? null
        : (id.ownerKey?.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') ??
          null),
      selfName: deps.selfName(),
      features: [...LINK_FEATURES],
      capabilities: { ...capabilities },
      platform: helloPlatform(process.platform, process.arch),
      version: deps.appVersion,
      nonce: randomBytes(HELLO_NONCE_BYTES).toString('base64'),
    };
  };

  /**
   * The proof an ssh handshake runs with (plan F1). The keys are public, so a hello alone shows
   * nothing; the far end must sign our nonce with the private half of the key its hello names.
   * `beforeProof` runs first, so a claim we would refuse is never answered with a signature.
   */
  const sshProof = (
    ownNonce: string,
    beforeProof: (peer: HelloFrame) => ClaimRefusal | null,
  ): HelloProof<ClaimRefusal> => ({
    beforeProof,
    sign: (peerNonce, peerMachineId) => signProof(deps.identity(), peerNonce, peerMachineId),
    verify: (peer, sig) =>
      verifyProof(peer.serverKey, sig, ownNonce, peer.machineId, deps.identity().machineId),
  });

  /**
   * A refused ssh handshake is audited, not only logged: a peer that fails the proof, or is refused
   * before one is signed, is either broken or an impostor, and the owner needs to be able to see which.
   */
  const auditSshRefusal = (refused: Refused<ClaimRefusal>): void => {
    if (refused.error === 'incompatible' || refused.error === 'bad-proof') {
      deps.audit.record({
        kind: 'link.refused',
        peer: refused.peerHello?.machineId ?? null,
        detail: { transport: 'ssh', reason: refused.error },
      });
      return;
    }
    if (refused.error === 'refused') {
      deps.audit.record({
        kind: 'link.refused',
        peer: refused.peerHello.machineId,
        detail: { transport: 'ssh', reason: refused.refusal.reason },
      });
    }
  };

  /**
   * An ssh peer's hello is the only place its os and version come from for a machine we did not
   * install: without this an added machine has no block, so it cannot be connected or disconnected.
   */
  const recordPlatform = (record: LinkRecord, hello: HelloFrame): void => {
    if (record.transport !== 'ssh' || record.ssh === null) return;
    if (hello.platform === undefined || hello.version === undefined) return;
    const { os, arch } = hello.platform;
    const platform = machinePlatformOf(os, arch);
    if (platform === null) {
      deps.log.warn('link: ssh peer platform not recorded', {
        peer: record.machineId,
        os,
        arch,
      });
      return;
    }
    const live = deps.store.get(record.machineId)?.machine ?? null;
    // Every attach runs this, so an unchanged hello must not rewrite links.json each time.
    if (
      live !== null &&
      live.os === platform.os &&
      live.arch === platform.arch &&
      live.version === hello.version
    )
      return;
    deps.store.setMachine(
      record.machineId,
      live === null
        ? {
            os: platform.os,
            arch: platform.arch,
            version: hello.version,
            mode: 'full',
            agents: [],
            enabled: true,
            survivesLogout: null,
          }
        : { ...live, os: platform.os, arch: platform.arch, version: hello.version },
    );
  };

  const peerOf = (machineId: string) => peers.get(machineId) ?? null;
  const ensurePeer = (record: LinkRecord): Peer => {
    const existing = peers.get(record.machineId);
    if (existing) {
      existing.record = record;
      return existing;
    }
    const p: Peer = {
      record,
      channels: { dialed: freshChannel(), accepted: freshChannel() },
      rateLimitAttempts: 0,
      outboundBudget: record.trust === 'guest' ? createGuestPacer() : undefined,
      cancelRetry: null,
      dialing: false,
      redial: false,
      revokedBy: null,
      lastActivity: null,
      lastDialFailure: null,
    };
    peers.set(record.machineId, p);
    return p;
  };

  const capabilitiesFor = (record: LinkRecord, channel: LinkChannel): Capabilities => {
    const capabilities = ownLinkCapabilities(record);
    return record.transport === 'ssh' && channel === 'dialed'
      ? { ...capabilities, drive: false }
      : capabilities;
  };

  const terminal = (p: Peer, current = primary(p)) => TERMINAL.includes(current.sm.state);
  const retired = (p: Peer) => {
    const { state } = primary(p).sm;
    return state === 'revoked' || state === 'identity-changed';
  };
  /** Read from the store, not the peer: the machine block is written after the peer is pinned. */
  const enabledInStore = (machineId: string): boolean =>
    deps.store.get(machineId)?.machine?.enabled !== false;
  const waiters = new Set<() => void>();

  const scheduleDial = (p: Peer, immediately: boolean): void => {
    if (stopped || terminal(p) || primary(p).conn || p.dialing || !dialable(p.record)) return;
    if (!enabledInStore(p.record.machineId)) return;
    p.cancelRetry?.();
    const delay = immediately ? 0 : backoffMs(primary(p).attempt, deps.rand);
    p.cancelRetry = deps.after(() => {
      p.cancelRetry = null;
      void dialPeer(p);
    }, delay);
  };

  const dialPeer = async (p: Peer): Promise<void> => {
    if (stopped || terminal(p) || primary(p).conn || p.dialing || !dialable(p.record)) return;
    if (!enabledInStore(p.record.machineId)) return;
    p.dialing = true;
    p.lastDialFailure = null;
    event(p, { kind: 'dial', at: deps.now() });
    const ssh = p.record.ssh;
    if (p.record.transport === 'ssh' && ssh !== null) {
      const dialed = deps.sshDial(ssh);
      p.dialing = false;
      await adopt(p, dialed.stream, deps.identity().machineId, dialed);
      return;
    }
    const expect = Buffer.from(p.record.serverKey, 'base64');
    let sock: tls.TLSSocket | null = null;
    for (const address of p.record.addresses) {
      try {
        sock = (
          await dial({
            address,
            ...deps.tls(),
            peerCert: p.record.cert,
            peerMachineId: p.record.machineId,
            expectKeyRaw: expect,
            timeoutMs: deps.dialTimeoutMs ?? 5_000,
          })
        ).sock;
        break;
      } catch (err) {
        deps.log.debug('link: dial failed', {
          peer: p.record.machineId,
          address,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    p.dialing = false;
    const redial = p.redial;
    p.redial = false;
    if (sock === null) {
      if (!terminal(p) && !primary(p).conn) event(p, { kind: 'closed', at: deps.now() });
      primary(p).attempt = redial ? 0 : primary(p).attempt + 1;
      scheduleDial(p, redial);
      return;
    }
    await adopt(p, sock, deps.identity().machineId);
  };

  const pendingGuestHandshakes = new Map<string, Duplex>();

  const cancelGuestHandshake = (machineId: string): void => {
    const pending = pendingGuestHandshakes.get(machineId);
    pendingGuestHandshakes.delete(machineId);
    pending?.destroy();
  };

  const openPinned = async <R>(
    sock: Duplex,
    machineId: string,
    guest: boolean,
    opts: ConnectionOptions<R>,
  ): Promise<LinkConnection | Refused<R> | null> => {
    if (!guest) return openConnection(sock, opts);
    if (stopped || pendingGuestHandshakes.has(machineId)) {
      sock.destroy();
      return null;
    }
    pendingGuestHandshakes.set(machineId, sock);
    try {
      const opened = await openConnection(sock, {
        ...opts,
        guest: true,
      });
      return pendingGuestHandshakes.get(machineId) === sock ? opened : null;
    } finally {
      if (pendingGuestHandshakes.get(machineId) === sock) pendingGuestHandshakes.delete(machineId);
    }
  };

  const guestFrameBudget =
    (p: Peer) =>
    (size: number): boolean => {
      const at = performance.now();
      let window = p.inboundBudget;
      if (!window || at - window.from >= GUEST_FRAME_WINDOW_MS) {
        window = { from: at, bytes: 0 };
        p.inboundBudget = window;
      }
      if (window.bytes + size > GUEST_FRAME_BUDGET_BYTES) {
        deps.log.warn('Guest frame budget exceeded', {
          peer: p.record.machineId,
          peerName: p.record.name,
        });
        return false;
      }
      window.bytes += size;
      return true;
    };

  /** Hello exchange for a known peer's fresh stream, then the same attach a TLS socket gets. */
  const adopt = async (
    p: Peer,
    sock: Duplex,
    dialer: string,
    dialed?: SshDialed,
  ): Promise<void> => {
    if (stopped || terminal(p)) {
      sock.destroy();
      return;
    }
    const endpoint = p.record.ssh;
    const sentCapabilities = capabilitiesFor(p.record, 'dialed');
    const guest = p.record.trust === 'guest';
    const ourHello = ownHello(sentCapabilities, guest);
    // Only an ssh dial (the one that passes `dialed`) proves its key here; TLS proves it in its handshake.
    const opened = await openPinned(sock, p.record.machineId, guest, {
      hello: ourHello,
      admitBytes: guest ? guestFrameBudget(p) : undefined,
      onSent: p.outboundBudget?.record,
      now: deps.now,
      log: deps.log,
      pingMs: deps.pingMs,
      // A redial answers only for the record it dials: another machine or key is refused unsigned.
      proof:
        dialed === undefined
          ? undefined
          : sshProof(ourHello.nonce, (peer) => claimRefusal(peer, endpoint, p.record)),
    });
    if (opened === null) return;
    if (dialed !== undefined && p.record.ssh === null) {
      if (!('error' in opened)) opened.close('forgotten');
      return;
    }
    if ('error' in opened) {
      auditSshRefusal(opened);
      if (opened.error === 'refused') markRefused(opened.refusal);
      // The ssh child's exit says why it never got to a hello (host key, auth, bridge refusal).
      // It is kept on the peer before the state moves, so a waiter sees the reason with the down.
      if (dialed !== undefined) {
        const failure = await dialed.failure();
        p.lastDialFailure = failure;
        deps.log.debug('link: ssh stream ended before hello', {
          peer: p.record.machineId,
          failure,
        });
      }
      failed(p, opened.error === 'refused' ? opened.refusal.reason : opened.error);
      return;
    }
    attach(p, opened, sentCapabilities, dialer);
  };

  /**
   * Why an ssh peer's claimed identity may not be proven to or pinned, or null. It is the one place
   * the pre-sign check (before a signature) and pinSshPeer (before a store write) both ask. The
   * machine id is the hash of the key it arrives with, as pairing checks it over TLS: the store and
   * the outbox key by machine id, so an unbound id would let one peer take another's record. A hello
   * naming this machine is a loop back to ourselves. `ssh` is the target we dial, or null for a peer
   * that dialed us; `expected` is the record a redial is for, which a hello must match exactly.
   */
  const claimRefusal = (
    hello: HelloFrame,
    ssh: SshEndpoint | null,
    expected: LinkRecord | null,
  ): ClaimRefusal | null => {
    const raw = Buffer.from(hello.serverKey, 'base64');
    if (raw.length !== 32 || raw.toString('base64') !== hello.serverKey) {
      deps.log.warn('link: ssh hello refused', { peer: hello.machineId, reason: 'malformed key' });
      return { reason: 'bad-hello' };
    }
    if (hello.machineId !== deriveMachineId(raw)) {
      deps.log.warn('link: ssh hello refused', {
        peer: hello.machineId,
        reason: 'forged machine id',
      });
      return { reason: 'bad-hello' };
    }
    if (hello.machineId === deps.identity().machineId) {
      deps.log.warn('link: ssh self-link refused', { peer: hello.machineId });
      return { reason: 'bad-hello' };
    }
    if (
      expected !== null &&
      (expected.machineId !== hello.machineId || expected.serverKey !== hello.serverKey)
    )
      return { reason: 'identity-changed', markId: expected.machineId };
    // A known target that answers with another machine id is a reinstall or an impostor. The old
    // pin stays until the owner acts (spec 6); a second record for the same target is never made.
    if (ssh !== null) {
      const elsewhere = deps.store
        .links()
        .find(
          (l) =>
            l.transport === 'ssh' &&
            l.ssh?.target === ssh.target &&
            l.machineId !== hello.machineId,
        );
      if (elsewhere !== undefined)
        return { reason: 'identity-changed', markId: elsewhere.machineId };
    }
    // The conflict names the record it collides with: the hint tells the agent to connect that one.
    const pinned = deps.store.byServerKey(hello.serverKey);
    if (pinned !== null && 'tombstone' in pinned && pinned.tombstone.trust === 'guest')
      return { reason: 'bad-hello' };
    const live = deps.store.get(hello.machineId);
    if (live !== null) {
      if (live.transport !== 'ssh') return { reason: 'identity-conflict', machine: live.name };
      if (live.serverKey !== hello.serverKey)
        return { reason: 'identity-changed', markId: hello.machineId };
      if (ssh !== null && live.ssh !== null && live.ssh.target !== ssh.target)
        return { reason: 'identity-conflict', machine: live.name };
      const bothDirections = ssh === null ? live.ssh !== null : isController(live);
      if (bothDirections && hello.protocol.minor < MUTUAL_LINK_MIN_MINOR)
        return { reason: 'incompatible', machine: ssh?.target ?? live.name };
      return null;
    }
    if (deps.store.conflicts(hello.machineId, hello.serverKey))
      return { reason: 'identity-changed', markId: hello.machineId };
    return null;
  };

  /**
   * The peer's record for a sound ssh hello, or why it can't be pinned. A dial reaches only the host
   * the record was pinned for (spec 4.2.5), and the same target may move its node, mainJs or userData.
   */
  const pinSshPeer = (
    hello: HelloFrame,
    ssh: SshEndpoint | null,
  ): { record: LinkRecord } | ClaimRefusal => {
    const refused = claimRefusal(hello, ssh, null);
    if (refused !== null) return refused;
    const live = deps.store.get(hello.machineId);
    if (live !== null) {
      if (ssh === null) return { record: live };
      if (JSON.stringify(live.ssh) === JSON.stringify(ssh)) return { record: live };
      const name = live.ssh === null ? ssh.target : live.name;
      const patch = isController(live) ? { ssh, name, controller: true as const } : { ssh, name };
      return { record: deps.store.update(live.machineId, patch) ?? live };
    }
    // An ssh record we dial is named by the target the owner gave, not by the peer's own text (spec 4.1).
    const name =
      ssh !== null
        ? ssh.target
        : printableName(hello.selfName, MAX_NAME_CHARS)
          ? hello.selfName
          : hello.machineId;
    return {
      record: deps.store.addSsh({
        machineId: hello.machineId,
        serverKey: hello.serverKey,
        // Owner keys are never compared on ssh links, so a server without one still links.
        ownerKey: hello.ownerKey,
        name,
        ssh,
      }),
    };
  };

  const markIdentityChanged = (machineId: string): void => {
    const live = deps.store.get(machineId);
    if (live !== null) {
      const p = ensurePeer(live);
      for (const channel of channels)
        event(p, { kind: 'identity-changed', at: deps.now() }, p.channels[channel]);
      closeChannels(p, 'identity-changed');
    }
  };

  /** Only an identity-changed verdict moves a record's state; the others just end the handshake. */
  const markRefused = (refusal: ClaimRefusal): void => {
    if (refusal.reason === 'identity-changed') markIdentityChanged(refusal.markId);
  };

  const refusalError = (
    refusal: ClaimRefusal,
  ): Extract<AddSshPeerResult, { ok: false }>['error'] =>
    refusal.reason === 'identity-conflict'
      ? { code: 'identity-conflict', machine: refusal.machine }
      : refusal.reason === 'incompatible'
        ? { code: 'incompatible', machine: refusal.machine }
        : { code: refusal.reason };

  /**
   * Identity check, duplicate resolution and up, for a connection whose hello has arrived. TLS
   * peers also check their owner key; ssh peers carry no owner semantics (plan decision 5).
   */
  const attach = (
    p: Peer,
    opened: LinkConnection,
    sentCapabilities: Capabilities,
    dialer: string,
  ): void => {
    const hello = opened.peerHello;
    const direction: LinkChannel =
      p.record.transport === 'ssh' && dialer === hello.machineId ? 'accepted' : 'dialed';
    const current = p.channels[direction];
    // The handshake takes time: a revoke or stop that landed meanwhile must win over this socket,
    // or a revoked link would keep a live connection the peer still believes in.
    if (stopped || retired(p) || terminal(p, current)) {
      if (primary(p).sm.state === 'revoked') opened.send({ t: 'revoked' });
      opened.close(stopped ? 'shutdown' : (retired(p) ? primary(p) : current).sm.state);
      return;
    }
    // A disconnect that landed during this peer's hello must win over its stream, as a revoke does.
    if (!enabledInStore(p.record.machineId)) {
      opened.close('disconnect');
      return;
    }
    const policy = linkPolicy(p.record);
    if (!policy.matchesIdentity(p.record, hello)) {
      if (p.record.trust === 'guest') opened.send({ t: 'bye', reason: 'identity-changed' });
      opened.close('identity-changed');
      event(p, { kind: 'identity-changed', at: deps.now() });
      return;
    }
    const previousEither = connectionFor(p, 'msg');
    if (direction === 'dialed') recordPlatform(p.record, hello);
    let replaced = false;
    if (current.conn) {
      // Same dialer: that machine only opens a new stream once its side of the old one is gone, so the
      // old one is stale and the new one stays (review CON-39 T1, B3). Different dialers keep the rule.
      const keep =
        current.dialer === dialer
          ? 'b'
          : keepConnection({ dialerMachineId: current.dialer ?? '' }, { dialerMachineId: dialer });
      if (keep === 'a') {
        opened.send({ t: 'bye', reason: 'duplicate' });
        opened.close('duplicate');
        return;
      }
      const old = current.conn;
      current.conn = null;
      old.send({ t: 'bye', reason: 'duplicate' });
      old.close('duplicate');
      replaced = true;
    }
    if (direction === 'dialed' || p.record.ssh === null) {
      p.cancelRetry?.();
      p.cancelRetry = null;
    }
    current.conn = opened;
    current.dialer = dialer;
    current.attempt = 0;
    p.lastGuestDirectory = undefined;
    if (direction === 'dialed') p.lastDialFailure = null;
    current.peerHello = { ...hello, capabilities: policy.advertised(hello.capabilities) };
    p.lastActivity = deps.now();
    // Pairing's name limit applies to a hello name too; one number, owned by pairing. A dialed ssh
    // record keeps its target as its name (spec 4.1): only the peer's own name would rename it.
    const dialedSsh = p.record.transport === 'ssh' && p.record.ssh !== null;
    if (
      !dialedSsh &&
      p.record.trust !== 'guest' &&
      printableName(hello.selfName, MAX_NAME_CHARS) &&
      hello.selfName !== p.record.name
    ) {
      p.record = deps.store.update(p.record.machineId, { name: hello.selfName }) ?? p.record;
    }
    const moved = previousEither !== null && previousEither !== connectionFor(p, 'msg');
    if (replaced || moved)
      deps.connectionReplaced(p.record.machineId, direction, replaced ? 'replacement' : 'fallback');
    event(p, { kind: 'up', at: deps.now() }, current);
    opened.start({
      onFrame: (f) => onFrame(p, direction, opened, f),
      onClose: (why) => onClose(p, current, opened, why),
      onMalformedSpaceSync: () => {
        if (current.conn === opened && !retired(p) && !terminal(p, current))
          deps.onMalformedSpaceSync?.(p.record.machineId);
      },
      onMalformedMessage: (envelope) => {
        if (current.conn === opened && !retired(p) && !terminal(p, current))
          deps.onMalformedMessage(p.record.machineId, envelope);
      },
    });
    // A change made during the handshake missed this hello, and any connection it went out on.
    const currentCapabilities = capabilitiesFor(p.record, direction);
    if (!sameCapabilities(sentCapabilities, currentCapabilities))
      opened.send({ t: 'caps', capabilities: { ...currentCapabilities } });
    if (p.record.trust === 'own' && p.record.ownerTransfer === 'send') sendOwnerKey(p, opened);
    if (replaced || moved)
      deps.reconnected(p.record.machineId, direction, replaced ? 'replacement' : 'fallback');
    deps.changed();
  };

  /** The controller's hello pins it: the bridge's preamble already proved this stream is ssh. */
  const acceptSsh = async (stream: Duplex): Promise<void> => {
    if (stopped) {
      stream.destroy();
      return;
    }
    // An ssh controller already has shell access as this user, so drive adds no power (plan CON-41 decision 3).
    const sent = { ...OWN_DEFAULT_CAPABILITIES, drive: true };
    const ourHello = ownHello(sent, false);
    const opened = await openConnection(stream, {
      hello: ourHello,
      now: deps.now,
      log: deps.log,
      pingMs: deps.pingMs,
      proof: sshProof(ourHello.nonce, (peer) => claimRefusal(peer, null, null)),
    });
    if ('error' in opened) {
      auditSshRefusal(opened);
      if (opened.error === 'refused') markRefused(opened.refusal);
      return;
    }
    // Stopped during the hello: nothing is pinned, so nothing is stored for a link that won't run.
    if (stopped) {
      opened.close('shutdown');
      return;
    }
    const hello = opened.peerHello;
    // A revoked peer that dials us only hears that it was revoked, as over TLS (tombstones by key).
    const tomb = deps.store.byServerKey(hello.serverKey);
    if (tomb !== null && 'tombstone' in tomb) {
      opened.send({ t: 'revoked' });
      opened.close('revoked');
      return;
    }
    const pinned = pinSshPeer(hello, null);
    if (!('record' in pinned)) {
      markRefused(pinned);
      opened.close(pinned.reason);
      return;
    }
    const record = pinned.record;
    const granted =
      record.trust === 'own' && (record.controller !== true || !record.capabilities.drive)
        ? (deps.store.update(record.machineId, {
            controller: true,
            capabilities: { ...record.capabilities, drive: true },
          }) ?? record)
        : record;
    attach(ensurePeer(granted), opened, sent, hello.machineId);
  };

  /** One ssh dial at a time per target: concurrent callers share its result. */
  const adding = new Map<string, Promise<AddSshPeerResult>>();

  const dialSshPeer = async (
    ssh: SshEndpoint,
    expected?: LinkRecord,
  ): Promise<AddSshPeerResult> => {
    const previous = deps.store.links().find((record) => record.ssh?.target === ssh.target);
    const eligible = () => {
      if (expected === undefined) return true;
      const current = deps.store.get(expected.machineId);
      return (
        current !== null &&
        current.machine?.enabled === true &&
        current.ssh?.target === ssh.target &&
        JSON.stringify(current.ssh) === JSON.stringify(expected.ssh)
      );
    };
    if (!eligible()) return { ok: false, error: { code: 'ssh_failed', detail: 'not_adopted' } };
    const dialed = deps.sshDial(ssh);
    const sent = { ...OWN_DEFAULT_CAPABILITIES };
    const ourHello = ownHello(sent, false);
    const opened = await openConnection(dialed.stream, {
      hello: ourHello,
      now: deps.now,
      log: deps.log,
      pingMs: deps.pingMs,
      proof: sshProof(ourHello.nonce, (peer) => claimRefusal(peer, ssh, expected ?? null)),
    });
    if ('error' in opened) {
      auditSshRefusal(opened);
      if (opened.error === 'refused') {
        markRefused(opened.refusal);
        return { ok: false, error: refusalError(opened.refusal) };
      }
      if (opened.error === 'closed')
        return {
          ok: false,
          error: (await dialed.failure()) ?? { code: 'ssh_failed', detail: 'closed' },
        };
      return { ok: false, error: { code: opened.error } };
    }
    // Stopped during the hello: no record is pinned for a link that will not run.
    if (stopped) {
      opened.close('shutdown');
      return { ok: false, error: { code: 'ssh_failed', detail: 'not_adopted' } };
    }
    const hello = opened.peerHello;
    if (!eligible() || (previous && deps.store.get(previous.machineId)?.ssh == null)) {
      opened.close('forgotten');
      return { ok: false, error: { code: 'ssh_failed', detail: 'not_adopted' } };
    }
    const pinned = pinSshPeer(hello, ssh);
    if (!('record' in pinned)) {
      markRefused(pinned);
      opened.close(pinned.reason);
      return { ok: false, error: refusalError(pinned) };
    }
    // An explicit add is the owner asking for this machine, so a disabled one comes back on before its
    // link attaches; attach refuses a disabled peer (its disconnect check), and the add must not lose.
    const meta = pinned.record.machine;
    const enabledRecord =
      meta !== null && !meta.enabled
        ? (deps.store.setMachine(hello.machineId, { ...meta, enabled: true }) ?? pinned.record)
        : pinned.record;
    const p = ensurePeer(enabledRecord);
    // An explicit add re-adds a peer that was revoked or refused, as add() does for TLS.
    p.revokedBy = null;
    if (terminal(p)) resetStates(p);
    // A duplicate keeps the live connection, which then answers for this target too.
    attach(p, opened, sent, deps.identity().machineId);
    return { ok: true, machineId: hello.machineId };
  };

  const sendOwnerKey = (p: Peer, conn: LinkConnection): void => {
    const owner = deps.identity().ownerKey;
    if (owner === null) {
      deps.log.warn('link: no owner key to hand over', { peer: p.record.machineId });
      return;
    }
    conn.send({
      t: 'owner',
      publicKey: owner.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      privateKey: owner.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    });
  };

  const settleOwner = (
    p: Peer,
    conn: LinkConnection,
    f: { publicKey: string; privateKey: string },
  ) => {
    // Only the key both people confirmed at pairing, and only from the side expected to send it.
    if (p.record.ownerTransfer !== 'receive' || f.publicKey !== p.record.ownerKey) {
      deps.log.warn('link: unexpected owner key refused', { peer: p.record.machineId });
      return;
    }
    if (!deps.onOwnerKey(f)) return;
    p.record = deps.store.update(p.record.machineId, { ownerTransfer: null }) ?? p.record;
    conn.send({ t: 'owner.ack' });
  };

  const failed = (p: Peer, error: ConnectionError | ClaimRefusal['reason']): void => {
    if (error === 'incompatible') {
      event(p, { kind: 'incompatible', at: deps.now() });
      return;
    }
    if (!primary(p).conn) {
      event(p, { kind: 'closed', at: deps.now() });
      primary(p).attempt += 1;
      scheduleDial(p, false);
    }
  };

  const onFrame = (p: Peer, direction: LinkChannel, conn: LinkConnection, f: LinkFrame): void => {
    // Frames from a connection that lost a duplicate race, or arrive after revoke, are dropped.
    const current = p.channels[direction];
    if (current.conn !== conn || retired(p) || terminal(p, current)) return;
    if (f.t !== 'config.req' && isMutual(p) && !admits(frameLane(f.t), direction)) {
      const now = deps.now();
      if (p.directionRefusedAt === undefined || now - p.directionRefusedAt >= 60_000) {
        p.directionRefusedAt = now;
        deps.audit.record({
          kind: 'link.refused',
          peer: p.record.machineId,
          detail: { transport: 'ssh', reason: 'direction' },
        });
      }
      return;
    }
    if (f.t === 'caps' && !linkPolicy(p.record).admits(f.t)) return;
    p.lastActivity = deps.now();
    if (current.sm.state === 'degraded') event(p, { kind: 'frame', at: deps.now() }, current);
    if ((f.t === 'owner' || f.t === 'owner.ack') && p.record.transport === 'ssh') {
      // Owner keys never cross an ssh link: the ssh peer has no owner semantics (plan §4.2.7).
      deps.log.warn('link: owner frame refused on ssh link', { peer: p.record.machineId });
      return;
    }
    switch (f.t) {
      case 'caps':
        if (current.peerHello) {
          const capabilities = linkPolicy(p.record).advertised(f.capabilities);
          current.peerHello = { ...current.peerHello, capabilities };
        }
        deps.changed();
        return;
      case 'revoked':
        revokedByPeer(p);
        return;
      case 'bye':
        if (f.reason === 'revoked') revokedByPeer(p);
        else {
          if (p.record.trust === 'guest' && f.reason === 'identity-changed')
            event(p, { kind: 'identity-changed', at: deps.now() });
          conn.close(f.reason);
        }
        return;
      case 'hello':
        return;
      case 'owner':
        if (p.record.trust === 'own') settleOwner(p, conn, f);
        return;
      case 'owner.ack':
        if (p.record.trust === 'own' && p.record.ownerTransfer === 'send')
          p.record = deps.store.update(p.record.machineId, { ownerTransfer: null }) ?? p.record;
        return;
      default:
        // Their receivers audit these trust and version refusals.
        if (
          f.t !== 'space.sync' &&
          f.t !== 'agent.req' &&
          f.t !== 'config.req' &&
          !linkPolicy(p.record).admits(f.t)
        )
          return;
        deps.onFrame(p.record.machineId, f, p.record.transport === 'ssh' ? direction : null);
    }
  };

  const onClose = (p: Peer, current: PeerChannel, conn: LinkConnection, why: string): void => {
    if (current.conn !== conn) return;
    const previousEither = connectionFor(p, 'msg');
    current.conn = null;
    current.dialer = null;
    if (retired(p) || terminal(p, current)) return;
    const moved = previousEither === conn && connectionFor(p, 'msg') !== null;
    if (moved) deps.connectionReplaced(p.record.machineId, 'dialed', 'fallback');
    event(p, { kind: 'closed', at: deps.now() }, current);
    if (moved) deps.reconnected(p.record.machineId, 'dialed', 'fallback');
    if (current !== primary(p)) return;
    if (p.record.trust === 'guest' && why === 'rate_limited') {
      primary(p).attempt = p.rateLimitAttempts;
      p.rateLimitAttempts += 1;
    } else {
      p.rateLimitAttempts = 0;
    }
    scheduleDial(p, false);
  };

  const revokedByPeer = (p: Peer): void => {
    p.revokedBy = 'peer';
    finishRevoke(p);
  };

  const finishRevoke = (p: Peer): void => {
    cancelGuestHandshake(p.record.machineId);
    p.cancelRetry?.();
    p.cancelRetry = null;
    closeChannels(p, 'revoked');
    const removed = deps.store.get(p.record.machineId) ?? p.record;
    deps.store.revoke(p.record.machineId, deps.now());
    for (const channel of channels)
      event(p, { kind: 'revoked', at: deps.now() }, p.channels[channel]);
    deps.audit.record({
      kind: 'link.revoked',
      peer: p.record.machineId,
      detail: { by: p.revokedBy ?? 'me' },
    });
    for (const l of revokedListeners) l(p.record.machineId, removed);
  };

  const tick = (): void => {
    for (const p of peers.values()) {
      if (retired(p)) continue;
      for (const channel of channels) {
        const current = p.channels[channel];
        if (current.conn)
          event(p, { kind: 'silence', at: deps.now(), silentMs: current.conn.silentMs() }, current);
      }
    }
  };

  // Every down ssh peer, enabled ones only, dials now: its backoff was counting time the machine slept.
  const wake = (): void => {
    for (const p of peers.values()) {
      if (p.record.transport === 'ssh' && primary(p).sm.state === 'down') scheduleDial(p, true);
    }
  };

  const tokenNonce = randomBytes(16).toString('hex');
  const stateVersions = new WeakMap<LinkStateMachine, number>();
  let nextStateVersion = 0;
  const editToken = (p: Peer) => {
    let version = stateVersions.get(primary(p).sm);
    if (version === undefined) {
      version = ++nextStateVersion;
      stateVersions.set(primary(p).sm, version);
    }
    return `${tokenNonce}:${deps.store.revision(p.record.machineId)}:${version}`;
  };
  const viewOf = (p: Peer, current = primary(p)): LinkView => {
    p.record = deps.store.get(p.record.machineId) ?? p.record;
    const peerHello = current.peerHello;
    const peerFeatures = peerHello?.features ?? null;
    const view = {
      machineId: p.record.machineId,
      editToken: editToken(p),
      name: p.record.name,
      linkId: p.record.linkId,
      transport: p.record.transport,
      state: current.sm.state,
      since: iso(current.sm.since),
      revokedBy: p.revokedBy,
      addresses: [...p.record.addresses],
      capabilities: { ...ownLinkCapabilities(p.record) },
      peerCapabilities: peerHello ? { ...peerHello.capabilities } : null,
      unsupported:
        peerFeatures === null ? [] : LINK_FEATURES.filter((f) => !peerFeatures.includes(f)),
      fingerprint: p.record.fingerprint,
      lastActivity: p.lastActivity === null ? null : iso(p.lastActivity),
    };
    return p.record.trust === 'guest'
      ? {
          ...view,
          trust: 'guest',
          guestDirectory: p.record.guestDirectory,
          fingerprintWords: fingerprintWords(p.record.fingerprint),
        }
      : {
          ...view,
          trust: 'own',
          ...(peerHello && {
            protocolMinor: Math.min(peerHello.protocol.minor, LINK_PROTOCOL.minor),
          }),
          ...(p.record.alertsMuted ? { alertsMuted: true as const } : {}),
        };
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      for (const record of deps.store.links()) {
        const capabilities = ownLinkCapabilities(record);
        let restored = record;
        if (capabilities !== record.capabilities) {
          try {
            restored = deps.store.update(record.machineId, { capabilities }) ?? record;
            if (restored !== record) {
              deps.audit.record({
                kind: 'link.capability',
                peer: record.machineId,
                peerName: record.name,
                detail: { reason: 'always-on', messaging: true, monitor: true },
              });
            }
          } catch {
            deps.log.warn('Could not save required link capabilities', {
              machineId: record.machineId,
            });
          }
        }
        scheduleDial(ensurePeer(restored), true);
      }
      const every = deps.pingMs ?? LINK_PING_MS;
      let lastTickAt = deps.now();
      const loop = (): void => {
        const at = deps.now();
        if (at - lastTickAt > WAKE_GAP_FACTOR * every) wake();
        lastTickAt = at;
        tick();
        cancelTicker = deps.after(loop, every);
      };
      cancelTicker = deps.after(loop, every);
    },
    async stop() {
      stopped = true;
      for (const machineId of pendingGuestHandshakes.keys()) cancelGuestHandshake(machineId);
      cancelTicker?.();
      cancelTicker = null;
      for (const p of peers.values()) {
        p.cancelRetry?.();
        p.cancelRetry = null;
        closeChannels(p, 'shutdown', { t: 'bye', reason: 'shutdown' });
      }
    },
    knows(peerKeyRaw) {
      return deps.store.byServerKey(b64(peerKeyRaw)) !== null;
    },
    acceptStream(stream) {
      void acceptSsh(stream);
    },
    addSshPeer(ssh, expected) {
      const key = JSON.stringify([
        ssh.target,
        ssh.node,
        ssh.mainJs,
        ssh.userData,
        expected?.machineId,
        expected?.ssh,
      ]);
      const running = adding.get(key);
      if (running) return running;
      const run = dialSshPeer(ssh, expected).finally(() => adding.delete(key));
      adding.set(key, run);
      return run;
    },
    accept(sock, peerKeyRaw) {
      const found = deps.store.byServerKey(b64(peerKeyRaw));
      if (found === null) {
        sock.destroy();
        return;
      }
      if ('tombstone' in found) {
        // A revoked peer only ever learns that it was revoked; no other frame is read or sent.
        const { machineId, serverKey, linkId, revokedAt } = found.tombstone;
        void openPinned(sock, machineId, found.tombstone.trust === 'guest', {
          hello: ownHello(
            { messaging: false, monitor: false, drive: false },
            found.tombstone.trust === 'guest',
          ),
          now: deps.now,
          log: deps.log,
        }).then((c) => {
          if (c === null || 'error' in c) return;
          const current = deps.store.byServerKey(serverKey);
          if (
            current === null ||
            !('tombstone' in current) ||
            current.tombstone.machineId !== machineId ||
            current.tombstone.linkId !== linkId ||
            current.tombstone.revokedAt !== revokedAt
          ) {
            c.close('obsolete-tombstone');
            return;
          }
          c.send({ t: 'revoked' });
          c.close('revoked');
          deps.log.debug('link: told a revoked peer', { peer: machineId });
        });
        return;
      }
      if (!listens(found)) {
        sock.destroy();
        return;
      }
      void adopt(ensurePeer(found), sock, found.machineId);
    },
    add(record) {
      deps.store.put(record);
      if (record.trust === 'guest') cancelGuestHandshake(record.machineId);
      const p = ensurePeer(record);
      p.revokedBy = null;
      if (terminal(p)) resetStates(p);
      deps.changed();
      scheduleDial(p, true);
    },
    disconnect(machineId) {
      const meta = deps.store.get(machineId)?.machine ?? null;
      if (meta === null) return false;
      const next = deps.store.setMachine(machineId, { ...meta, enabled: false });
      if (next === null) return false;
      const p = ensurePeer(next);
      p.cancelRetry?.();
      p.cancelRetry = null;
      closeChannels(p, 'disconnect');
      for (const channel of channels)
        event(p, { kind: 'closed', at: deps.now() }, p.channels[channel]);
      deps.changed();
      return true;
    },
    enable(machineId) {
      const meta = deps.store.get(machineId)?.machine ?? null;
      if (meta === null) return false;
      const next = deps.store.setMachine(machineId, { ...meta, enabled: true });
      if (next === null) return false;
      const p = ensurePeer(next);
      primary(p).attempt = 0;
      // A failure from an earlier attempt is not this wait's answer.
      p.lastDialFailure = null;
      scheduleDial(p, true);
      deps.changed();
      return true;
    },
    waitUp(machineId, ms, signal) {
      const outcome = (): WaitUpResult | null => {
        const p = peerOf(machineId);
        // Forgotten: nothing is dialing and nothing will be, so the wait ends with no failure to report.
        if (p === null)
          return deps.store.get(machineId) === null ? { up: false, failure: null } : null;
        if (primary(p).sm.state === 'up') return { up: true };
        if (terminal(p) || p.lastDialFailure !== null) {
          return { up: false, failure: p.lastDialFailure };
        }
        return null;
      };
      const now = outcome();
      if (now !== null) return Promise.resolve(now);
      if (signal.aborted) return Promise.resolve({ up: false, failure: null });
      return new Promise<WaitUpResult>((resolve) => {
        let cancelTimer: (() => void) | null = null;
        const settleWith = (result: WaitUpResult) => {
          waiters.delete(check);
          signal.removeEventListener('abort', onAbort);
          cancelTimer?.();
          resolve(result);
        };
        const onAbort = () => settleWith({ up: false, failure: null });
        const check = () => {
          const result = outcome();
          if (result !== null) settleWith(result);
        };
        waiters.add(check);
        signal.addEventListener('abort', onAbort, { once: true });
        cancelTimer = deps.after(() => settleWith({ up: false, failure: null }), ms);
      });
    },
    isSshController(machineId) {
      const record = deps.store.get(machineId);
      return record !== null && isController(record);
    },
    forgetDialed(machineId) {
      const record = deps.store.get(machineId);
      if (!record || record.ssh === null || !isController(record)) return false;
      const updated = deps.store.update(machineId, { ssh: null, machine: null });
      if (!updated) return false;
      const p = ensurePeer(updated);
      p.cancelRetry?.();
      p.cancelRetry = null;
      const current = p.channels.dialed;
      const conn = current.conn;
      p.channels.dialed = freshChannel();
      conn?.close('forgotten');
      if (conn && p.channels.accepted.conn) {
        deps.connectionReplaced(machineId, 'dialed', 'fallback');
        deps.reconnected(machineId, 'dialed', 'fallback');
      }
      deps.changed();
      for (const wake of [...waiters]) wake();
      return true;
    },
    forget(machineId) {
      const p = peerOf(machineId);
      if (p) {
        p.cancelRetry?.();
        p.cancelRetry = null;
        // Terminal before it leaves the map, so a dial already in flight cannot attach to a peer nobody holds.
        primary(p).sm = { state: 'revoked', since: deps.now() };
        closeChannels(p, 'forgotten');
        peers.delete(machineId);
      }
      const removed = deps.store.remove(machineId);
      if (p === null && !removed) return false;
      // The change path is what ends this machine's pending calls: it is no longer in views().
      deps.changed();
      for (const wake of [...waiters]) wake();
      return true;
    },
    revoke(machineId) {
      const p = peerOf(machineId);
      if (!p || primary(p).sm.state === 'revoked') return false;
      p.revokedBy = 'me';
      closeChannels(p, 'revoked', { t: 'revoked' });
      finishRevoke(p);
      return true;
    },
    setAlertsMuted(machineId, muted) {
      const p = peerOf(machineId);
      const record = deps.store.get(machineId);
      if (!p || terminal(p) || !record) return 'not-found';
      if (record.trust !== 'own' || record.transport !== 'ssh' || record.ssh === null)
        return 'refused';
      const updated = deps.store.update(machineId, { alertsMuted: muted });
      if (!updated) return 'not-found';
      p.record = updated;
      deps.changed();
      return 'ok';
    },
    setCapability(machineId, capability, on, expectedToken) {
      const p = peerOf(machineId);
      if (!p || retired(p) || deps.store.revision(machineId) === null) return 'not-found';
      const accepted = p.channels.accepted;
      if (terminal(p) && (!accepted.conn || terminal(p, accepted))) return 'not-found';
      if (editToken(p) !== expectedToken) return 'conflict';
      p.record = deps.store.get(machineId) ?? p.record;
      if (p.record.trust === 'guest' || (!on && capability !== 'drive')) return 'refused';
      const capabilities = { ...ownLinkCapabilities(p.record), [capability]: on };
      p.record = deps.store.update(machineId, { capabilities }) ?? p.record;
      for (const channel of channels) {
        p.channels[channel].conn?.send({
          t: 'caps',
          capabilities: capabilitiesFor(p.record, channel),
        });
      }
      deps.audit.record({ kind: 'link.capability', peer: machineId, detail: { capability, on } });
      deps.changed();
      return 'ok';
    },
    setAddresses(machineId, addresses) {
      const p = peerOf(machineId);
      if (!p || terminal(p)) return false;
      p.record = deps.store.update(machineId, { addresses }) ?? p.record;
      deps.changed();
      if (!primary(p).conn) {
        primary(p).attempt = 0;
        if (p.dialing) p.redial = true;
        else scheduleDial(p, true);
      }
      return true;
    },
    send(machineId, frame) {
      const p = peerOf(machineId);
      if (!p || retired(p) || !linkPolicy(p.record).admits(frame.t)) return null;
      const conn = connectionFor(p, frame.t);
      if (!conn) return null;
      if (
        frame.t === 'space.sync' &&
        (p.record.transport !== 'ssh' || (spaceSyncMinor(p) ?? 0) < SPACE_SYNC_MIN_MINOR)
      )
        return null;
      if (frame.t !== 'guest.directory') return conn.send(frame);
      const directory = JSON.stringify(frame.sessions);
      if (directory === p.lastGuestDirectory) return true;
      const accepted = conn.send(frame);
      if (primary(p).conn === conn) p.lastGuestDirectory = directory;
      return accepted;
    },
    guestPace: (machineId, bytes) => peerOf(machineId)?.outboundBudget?.delay(bytes) ?? 0,
    waitWritable(machineId) {
      const p = peerOf(machineId);
      return p ? connectionFor(p, 'msg')?.waitWritable() : undefined;
    },
    views: () => [...peers.values()].map((p) => viewOf(p)),
    messagingView(machineId) {
      const p = peerOf(machineId);
      if (!p) return null;
      const conn = connectionFor(p, 'msg');
      const accepted = p.channels.accepted;
      return viewOf(p, conn !== null && conn === accepted.conn ? accepted : primary(p));
    },
    spaceSyncMinor(machineId) {
      const p = peerOf(machineId);
      return p ? spaceSyncMinor(p) : null;
    },
    peerMinor(machineId, channel) {
      const p = peerOf(machineId);
      if (!p) return null;
      const current = channel === undefined ? primary(p) : p.channels[channel];
      return current.peerHello?.protocol.minor ?? null;
    },
    channelState(machineId, channel) {
      return peerOf(machineId)?.channels[channel].sm.state ?? null;
    },
    peerHasFeature(machineId, feature, channel) {
      const p = peerOf(machineId);
      if (!p) return false;
      const current = channel === undefined ? primary(p) : p.channels[channel];
      return (
        current.sm.state === 'up' &&
        p.record.trust === 'own' &&
        current.conn !== null &&
        current.peerHello?.features.includes(feature) === true
      );
    },
    view: (machineId) => {
      const p = peerOf(machineId);
      return p ? viewOf(p) : null;
    },
    onRevoked(listener) {
      revokedListeners.add(listener);
      return () => revokedListeners.delete(listener);
    },
  };
}
