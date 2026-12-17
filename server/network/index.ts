import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchDir } from '../../electron/watch-dir';
import { atomicWriteFileSync } from '../../src/atomic-write';
import type {
  McpNetworkPort,
  NetworkPort,
  RemotePolicySink,
} from '../../src/conduit-mcp/remote-routing';
import type { LibraryServer } from '../../src/contracts/library';
import {
  AGENT_MANAGE_MIN_MINOR,
  type Capabilities,
  CONFIG_MIN_MINOR,
  GUEST_CAPABILITIES,
  LINK_PROTOCOL,
  type LinkState,
  type MonitorSnapshot,
  OWN_DEFAULT_CAPABILITIES,
  type RequestAnswerBody,
  SPACE_SYNC_MIN_MINOR,
} from '../../src/contracts/link-protocol';
import type { ConfigArea } from '../../src/contracts/machine-config';
import type {
  GuestAccessLevel,
  GuestSessionDirectoryRow,
  GuestSessionLevel,
  InviteAddress,
  NetworkState,
} from '../../src/contracts/network-state';
import type { RemotePolicyDoc } from '../../src/contracts/remote-policy';
import type { LinkTrust } from '../../src/contracts/remote-principal';
import type { ServerEventSink } from '../../src/contracts/server-ports';
import type { ServerEvents, ServerSettings } from '../../src/contracts/server-protocol';
import type { AddSshPeerResult, BootstrapResult, SshEndpoint } from '../../src/contracts/ssh-link';
import type { TerminalRuntime } from '../../src/contracts/terminal-runtime';
import type { SizeOwnerState, SizeViewer } from '../../src/contracts/terminal-size';
import { readDir, readFile } from '../../src/file-service';
import { bindableAddresses } from '../../src/network/bind-addresses';
import type { GuestLinkRecord } from '../../src/network/link-file';
import { listens } from '../../src/network/link-policy';
import type { PairingOutcome } from '../../src/network/pairing-protocol';
import { createRemoteDirectory } from '../../src/network/remote-directory';
import { selfSignedCert } from '../../src/network/self-signed-cert';
import { controlDir } from '../../src/network/ssh-argv';
import { parseSshConfigHosts } from '../../src/network/ssh-config-hosts';
import { ensurePrivateSocketDirectory } from '../../src/private-socket-directory';
import type { TermGeometry } from '../../src/protocol';
import type { SpacePort } from '../../src/space-sync';
import {
  createTerminalAttachmentStore,
  terminalAttachmentRoot,
} from '../../src/terminal-attachments';
import type { SessionCommand } from '../../src/types';
import { currentWindowsPty } from '../../src/windows-pty-info';
import {
  removeLinkEndpoint,
  removeServerVersion,
  writeLinkEndpoint,
  writeServerVersion,
} from '../lifecycle/server-secret';
import { RpcFault } from '../transport/pipe';
import { type AgentOpsPort, createAgentServe } from './agent-serve';
import { type AuditSink, openAuditLog, teeAudit } from './audit-log';
import {
  type BootstrapperOptions,
  createAgentProbe,
  createBootstrapper,
  createRuntimeEndpointProbe,
  machineMetaOf,
} from './bootstrap';
import { handleNetworkCall } from './c2';
import { createCalls, isDialedSsh, isInboundSsh } from './calls';
import { createConfigClient } from './config-client';
import { type ConfigServeDeps, createConfigServe } from './config-serve';
import { createDrive, type Drive, type DriveDeps, driveAllowed } from './drive';
import { listFolders, openFolder } from './folder-list';
import { createFsClient } from './fs-client';
import { createFsServe } from './fs-serve';
import { createGitClient } from './git-client';
import { createGitOps, createGitServe } from './git-serve';
import { createGuestAccess, type GuestProjectMoveRefusal } from './guest-access';
import { adoptOwnerKey, type Identity, setOwnerKey } from './identity';
import { createLibraryLink, type LibraryLink } from './library-link';
import { createLinkManager, type LinkManager } from './link-manager';
import { openLinkStore } from './link-store';
import { type LinkListener, listenLinks, listenPairing, type NetLog } from './listener';
import { createMachines, type Machines } from './machines';
import { createMessaging } from './messaging';
import { createMonitorPublisher, type MonitorSource } from './monitor-publisher';
import { createNeedsPerson, createSetupPane } from './needs-person';
import { createPairingPort } from './pairing-port';
import { createPairingService, type PairingService } from './pairing-service';
import { createPolicySync, type PolicyDocSource } from './policy';
import { createRemoteAgents } from './remote-agents';
import { createRemoteAttention } from './remote-attention';
import {
  createRequests,
  type RemoteAnswerResult,
  type RequestMirrorSink,
  type RequestMirrorSource,
  type Requests,
} from './requests';
import { sha256Of } from './sha256';
import { createSnapshotCoalescer } from './snapshot-coalescer';
import { createSpaceSync } from './space-sync';
import { createSshDial, prepareControlDir } from './ssh-dialer';
import { sshExec } from './ssh-exec';
import { listenStdioLink, type StdioLinkEndpoint } from './stdio-link-endpoint';
import { createViewRelay } from './view-relay';

// The one composer for linked machines (plan "Technical decisions" 1): services.ts only builds,
// starts, stops and routes C2 calls here.

type NetworkSettings = Pick<ServerSettings, 'networkBindHost' | 'networkPort' | 'networkSelfName'>;

export interface NetworkDeps {
  /** <userData>/network */
  dir: string;
  /** The server's userData: the ssh control dir lives beside it. */
  userData: string;
  /** The server's own version, recorded in `server-version` after it listens. */
  appVersion: string;
  /** The instance digest: names the ssh control dir's fallback when userData is too long. */
  instance: string;
  /** The stdio link endpoint the ssh bridge connects to; the server's names.linkEndpoint. */
  linkEndpoint: string;
  /** Set when linkEndpoint is a tmpdir fallback: its private dir, created 0700 before the listen. */
  linkSocketDir?: string;
  /** The per-start secret a bridge's preamble must carry; read at each preamble, never per connection. */
  secret: () => string;
  /** e2e only: the leading argv of the ssh stand-in (readE2eSshArgsPrefix). Absent in production. */
  sshArgsPrefix?: string[];
  identity: Identity;
  settings(): NetworkSettings;
  emit(state: NetworkState): void;
  config?: Omit<
    ConfigServeDeps,
    'controller' | 'controllers' | 'send' | 'audit' | 'log' | 'setTimer'
  >;
  emitConfigChanged?(event: ServerEvents['remote.configChanged']): void;
  emitAttention(event: ServerEvents['remote.attention']): void;
  log: NetLog & {
    info(msg: string, data?: Record<string, unknown>): void;
    error(msg: string, data?: Record<string, unknown>): void;
  };
  now?: () => number;
  interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  hostname?: () => string;
  /** This server's sessions, asks and agents as linked peers may see them (monitor push). */
  monitor: MonitorSource;
  spaces?: SpacePort;
  agents?: AgentOpsPort;
  observe: TerminalRuntime['observe'];
  /** The server's side of drive: the human input path, sessions and folders. */
  drive: Pick<
    DriveDeps,
    | 'applyHumanInput'
    | 'reportSize'
    | 'liveSession'
    | 'agentExists'
    | 'isDirectory'
    | 'openSession'
    | 'closeSession'
  >;
  sizeOwner: {
    viewing(sessionId: string, viewer: SizeViewer, initialSize?: TermGeometry): void;
    left(sessionId: string, viewer: SizeViewer): void;
    leftEverywhere(match: (viewer: SizeViewer) => boolean): void;
    ownerOf(sessionId: string): SizeViewer | null;
  };
  emitTo(peer: object, ...event: Parameters<ServerEventSink>): void;
  /** Opens a visible command session (the needs-person pane); resolves with its id. */
  openCommandSession(command: SessionCommand, folder: string): Promise<string>;
  /** This server's own runtime and platform, for pushing it to a remote (bootstrap.ts). */
  bootstrap: NetworkBootstrapDeps;
  /** A session's home and roots on this machine, or null for an unknown session (fs-serve.ts). */
  sessionRoots(sessionId: string): readonly string[] | null;
  /** The user's ssh config text, or null when there is none. Production reads ~/.ssh/config. */
  readSshConfig?: () => string | null;
  /** The request service's two ports (CON-42): B's requests and answer path, and A's mirror store. */
  requestPorts: { b: RequestMirrorSource; a: RequestMirrorSink };
  /** The policy service's two ports (CON-46): B's rules and their push path, and A's copy of a machine's rules. */
  policyPorts: { b: PolicyDocSource; a: () => RemotePolicySink | null };
}

/** ~/.ssh/config as text; a missing file is null, any other read error is the caller's to see. */
// Only a tmpdir fallback has a directory of its own to create; the primary sits in userData.
async function prepareLinkDirectory(dir: string | undefined): Promise<void> {
  if (dir !== undefined) ensurePrivateSocketDirectory(dir, 'link socket directory');
}

function readUserSshConfig(): string | null {
  try {
    return fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export type NetworkBootstrapDeps = Pick<BootstrapperOptions, 'local' | 'runtime' | 'noDownload'>;

export interface NetworkService {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** A C2 call for pairing.* / link.*, or null when the method isn't the network's. */
  handle(method: string, params: unknown, peer?: object): Promise<unknown> | null;
  disconnected(peer: object): void;
  sizeAnnounced(sessionId: string, size: TermGeometry): void;
  sizeOwnerName(owner: SizeViewer): string | null;
  /** Server settings changed: re-bind the listener if its host or port changed. */
  settingsChanged(): Promise<void>;
  configChanged(area: ConfigArea): void;
  configControllers(): { machineId: string; name: string }[];
  state(): NetworkState;
  onRevoked(listener: (machineId: string) => void): () => void;
  /** Dials an ssh target and links it; the C2 link.sshAdd call lands here. */
  addSshPeer(ssh: SshEndpoint): Promise<AddSshPeerResult>;
  /** Installs or attaches the remote, then links it: the C2 link.sshBootstrap call lands here. */
  bootstrap(target: string): Promise<BootstrapResult>;
  /** Every audit event also goes to this sink, set once the MCP side exists. */
  setAuditTap(tap: AuditSink): void;
  /** What the MCP host reads: remote sessions, address resolution, the outbox. */
  port(): NetworkPort;
  /** The MCP host's side, set once it exists (the host is built after the network). */
  setMcp(port: McpNetworkPort): void;
  libraryLink: LibraryLink;
  trustOf(machineId: string): LinkTrust | null;
  setLibrary(server: LibraryServer): void;
  /** Something local a peer may see changed: sessions, asks, unread, presence. */
  localChanged(deletedSpaceId?: string): void;
  monitorChanged(): void;
  projectMoveRefusal(
    sessionId: string | null,
    spaceId: string,
    confirmed: string[],
  ): GuestProjectMoveRefusal | null;
  /** Answers a request of a machine I dialed over ssh (CON-42); never re-sent. */
  answerRemoteRequest(
    machineId: string,
    requestId: string,
    answer: RequestAnswerBody,
  ): Promise<RemoteAnswerResult>;
}

const EMIT_COALESCE_MS = 50;

export function createNetwork(deps: NetworkDeps): NetworkService {
  const now = deps.now ?? Date.now;
  let identity = deps.identity;
  const cert = () =>
    selfSignedCert(
      { publicKey: identity.serverPublicKey, privateKey: identity.serverPrivateKey },
      identity.machineId,
    );
  const tlsPair = {
    cert: cert(),
    key: identity.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const selfName = () => deps.settings().networkSelfName || (deps.hostname ?? os.hostname)();
  const after = (fn: () => void, ms: number) => {
    const h = setTimeout(fn, ms);
    h.unref();
    return () => clearTimeout(h);
  };
  const store = openLinkStore(path.join(deps.dir, 'links.json'), { now, log: deps.log });
  const fileAudit = openAuditLog(path.join(deps.dir, 'audit.jsonl'), {
    now,
    onError: (err) => deps.log.error('network audit write failed', { message: err.message }),
  });
  const tee = teeAudit(fileAudit, (err) =>
    deps.log.error('network audit tap failed', { message: err.message }),
  );
  const audit = tee.sink;

  let emitTimer: (() => void) | null = null;
  let mcp: McpNetworkPort | null = null;
  let library: LibraryServer | null = null;
  const librarySessions = new Map<string, Set<string>>();
  const pruneLibrarySessions = (machine: string, next?: Set<string>): void => {
    for (const sessionId of librarySessions.get(machine) ?? []) {
      if (!next?.has(sessionId)) library?.sessionGone({ machine, sessionId });
    }
    if (next?.size) librarySessions.set(machine, next);
    else librarySessions.delete(machine);
  };
  const portListeners = new Set<() => void>();
  const grantEligibilityListeners = new Set<() => void>();
  const grantEligibilitySeen = new Map<string, boolean>();
  const grantPeerEligible = (id: string): boolean => {
    const view = manager.view(id);
    return (
      store.get(id)?.trust === 'own' &&
      view !== null &&
      view !== undefined &&
      view.state !== 'revoked' &&
      view.state !== 'incompatible' &&
      view.state !== 'identity-changed'
    );
  };
  const directory = createRemoteDirectory(() => identity.machineId);
  /** The last state each link was seen in, to act once on up and down. */
  const seen = new Map<string, { state: LinkState; muted: boolean; monitoring: boolean }>();
  const messageSeen = new Map<string, LinkState>();
  const snapshotGenerations = new Map<string, symbol>();
  const remoteAttention = createRemoteAttention({
    machine(machineId) {
      const record = store.get(machineId);
      if (!record || record.trust !== 'own' || !isDialedSsh(record)) return null;
      return { name: record.name, muted: record.alertsMuted === true };
    },
    emit: deps.emitAttention,
    now,
    away: () => deps.monitor.ownerPresence() === 'away',
    peerMinor: (machineId) => manager.peerMinor(machineId),
  });
  const resetSnapshotConnection = (machineId: string) => {
    snapshotGenerations.set(machineId, Symbol());
    directory.resetSnapshotSequence(machineId);
    remoteAttention.linkChanged(machineId);
  };
  const servedSeen = new Map<string, { channel: 'accepted' | undefined; state: LinkState }>();
  const waitingForSnapshot = new Set<string>();
  /** My capabilities per link as last seen, to push a fresh snapshot when they change. */
  const capsSeen = new Map<string, string>();
  const live = (st: LinkState | undefined) => st === 'up' || st === 'degraded';
  const mutualSsh = (machineId: string) => {
    const record = store.get(machineId);
    return isDialedSsh(record) && isInboundSsh(record);
  };
  const snapshotChannel = (machineId: string) => (mutualSsh(machineId) ? 'accepted' : undefined);
  const viewServingChannel = (machineId: string) =>
    isInboundSsh(store.get(machineId)) ? 'accepted' : undefined;
  const viewServingState = (machineId: string) => {
    const channel = viewServingChannel(machineId);
    return channel
      ? manager.channelState(machineId, channel)
      : (manager.view(machineId)?.state ?? null);
  };
  const capsKey = (c: Capabilities): string => `${c.messaging}/${c.monitor}/${c.drive}`;

  let spaceLinksUp = new Set<string>();
  const spacePeers = () =>
    manager.views().map((view) => ({
      machineId: view.machineId,
      own: view.trust === 'own',
      ssh: view.transport === 'ssh',
      up: live(manager.messagingView(view.machineId)?.state),
      minor: manager.spaceSyncMinor(view.machineId),
    }));
  const refreshSpaceLinks = () => {
    if (!spaceSync) return;
    const previous = spaceLinksUp;
    spaceLinksUp = new Set(
      spacePeers()
        .filter(
          (peer) => peer.own && peer.ssh && peer.up && (peer.minor ?? 0) >= SPACE_SYNC_MIN_MINOR,
        )
        .map((peer) => peer.machineId),
    );
    for (const id of previous) if (!spaceLinksUp.has(id)) spaceSync.forget(id);
    for (const id of spaceLinksUp) if (!previous.has(id)) spaceSync.linkUp(id);
  };

  // Runs on every link change, synchronously, so remote rows and the outbox follow at once;
  // only the C2 broadcast below is coalesced.
  const onLinksChanged = (): void => {
    const views = manager.views();
    refreshSpaceLinks();
    const ids = new Set([...grantEligibilitySeen.keys(), ...views.map((v) => v.machineId)]);
    let eligibilityChanged = false;
    for (const id of ids) {
      const eligible = grantPeerEligible(id);
      if ((grantEligibilitySeen.get(id) ?? false) !== eligible) eligibilityChanged = true;
      if (views.some((view) => view.machineId === id)) grantEligibilitySeen.set(id, eligible);
      else grantEligibilitySeen.delete(id);
    }
    if (eligibilityChanged) for (const listener of grantEligibilityListeners) listener();
    directory.setLinks(
      views.map((v) => manager.messagingView(v.machineId) ?? v),
      selfName(),
    );
    for (const v of views) {
      if (!live(manager.channelState(v.machineId, 'dialed') ?? undefined))
        configClient.linkDown(v.machineId);
      const previous = seen.get(v.machineId);
      const before = previous?.state;
      const muted = v.trust === 'own' && v.alertsMuted === true;
      const monitoring = v.peerCapabilities?.monitor === true;
      seen.set(v.machineId, { state: v.state, muted, monitoring });
      if (muted && !previous?.muted) remoteAttention.muted(v.machineId);
      const messageBefore = messageSeen.get(v.machineId);
      const messageState = manager.messagingView(v.machineId)?.state ?? v.state;
      messageSeen.set(v.machineId, messageState);
      if (v.trust === 'guest' && v.state === 'identity-changed' && before !== v.state) {
        try {
          const link = store.get(v.machineId);
          if (link?.trust === 'guest') guestAccess.suspend(link);
        } catch (error) {
          deps.log.error('guest share suspension could not be recorded', {
            message: String(error),
          });
        }
      }
      if (previous && live(before) && live(v.state) && monitoring !== previous.monitoring) {
        snapshotGenerations.set(v.machineId, Symbol());
        remoteAttention.linkChanged(v.machineId);
      }
      const capsBefore = capsSeen.get(v.machineId);
      const capsNow = capsKey(v.capabilities);
      capsSeen.set(v.machineId, capsNow);
      if (live(v.state) && !live(before)) resetSnapshotConnection(v.machineId);
      else if (!live(v.state) && live(before)) {
        snapshotGenerations.delete(v.machineId);
        remoteAttention.linkChanged(v.machineId);
      }
      if (live(messageState) && !live(messageBefore)) messaging.linkUp(v.machineId);
      else if (!live(messageState) && live(messageBefore)) messaging.linkDown(v.machineId);

      const servedBefore = servedSeen.get(v.machineId);
      const channel = snapshotChannel(v.machineId);
      if (!channel) waitingForSnapshot.delete(v.machineId);
      else if (!live(v.state) && directory.snapshotOf(v.machineId))
        waitingForSnapshot.add(v.machineId);
      const servedNow = channel ? (manager.channelState(v.machineId, channel) ?? 'down') : v.state;
      servedSeen.set(v.machineId, { channel, state: servedNow });
      if (
        live(servedNow) &&
        (servedBefore?.channel !== channel || !live(servedBefore?.state) || capsBefore !== capsNow)
      )
        publisher.pushTo(v.machineId);
      relay.linkChanged(v.machineId);
      drive.linkChanged(v.machineId);
      if (!live(manager.channelState(v.machineId, 'dialed') ?? undefined))
        remoteAgents.linkDown(v.machineId);
      calls.linkChanged(v.machineId);
      libraryLink.linkChanged(
        v.machineId,
        live(manager.channelState(v.machineId, 'accepted') ?? undefined),
      );
      if (!live(manager.channelState(v.machineId, 'accepted') ?? undefined))
        fsServe.linkDown(v.machineId);
      if (!live(viewServingState(v.machineId) ?? undefined)) {
        deps.sizeOwner.leftEverywhere(
          (viewer) => viewer.kind === 'link' && viewer.machineId === v.machineId,
        );
      }
    }
    // A forgotten link has no view left, so the hooks run for the id it had and its maps are cleared.
    const linkedNow = new Set(views.map((v) => v.machineId));
    for (const machineId of [...seen.keys()]) {
      if (linkedNow.has(machineId)) continue;
      const messageBefore = messageSeen.get(machineId);
      pruneLibrarySessions(machineId);
      seen.delete(machineId);
      configClient.linkDown(machineId);
      snapshotGenerations.delete(machineId);
      remoteAttention.forget(machineId);
      capsSeen.delete(machineId);
      servedSeen.delete(machineId);
      waitingForSnapshot.delete(machineId);
      messageSeen.delete(machineId);
      if (live(messageBefore)) messaging.linkDown(machineId);
      relay.linkChanged(machineId);
      deps.sizeOwner.leftEverywhere(
        (viewer) => viewer.kind === 'link' && viewer.machineId === machineId,
      );
      drive.linkChanged(machineId);
      remoteAgents.linkDown(machineId);
      agentServe?.forget(machineId);
      fsServe.linkDown(machineId);
      libraryLink.linkChanged(machineId, false);
    }
    calls.settleAbsent(views.map((v) => v.machineId));
    const dialed = views.filter(
      (view) => view.transport !== 'ssh' || isDialedSsh(store.get(view.machineId)),
    );
    fsClient.linksChanged(dialed);
    gitClient.linksChanged(dialed);
    requests.linksChanged();
    policy.linksChanged();
    for (const l of portListeners) l();
  };

  const changed = (): void => {
    onLinksChanged();
    if (emitTimer) return;
    emitTimer = after(() => {
      emitTimer = null;
      deps.emit(state());
    }, EMIT_COALESCE_MS);
  };

  // A peer's snapshots are applied at most once per window, so a burst costs one recompute.
  const snapshots = createSnapshotCoalescer<{ generation: symbol; snapshot: MonitorSnapshot }>({
    now,
    after,
    apply: (machineId, { generation, snapshot }) => {
      if (generation !== snapshotGenerations.get(machineId)) return;
      const previous = directory.snapshotOf(machineId);
      directory.apply(machineId, snapshot);
      const current = directory.snapshotOf(machineId);
      if (current && current !== previous && isDialedSsh(store.get(machineId))) {
        if (live(manager.view(machineId)?.state)) waitingForSnapshot.delete(machineId);
        if (seen.get(machineId)?.monitoring) remoteAttention.snapshot(machineId, current);
        pruneLibrarySessions(
          machineId,
          new Set(current.sessions.map((session) => session.sessionId)),
        );
      }
      for (const l of portListeners) l();
      changed();
    },
  });

  const GUEST_DIRECTORY_FLUSH_MS = 30_000;
  let cancelGuestDirectoryFlush: (() => void) | undefined;
  const scheduleGuestDirectoryFlush = (): void => {
    cancelGuestDirectoryFlush ??= after(() => {
      cancelGuestDirectoryFlush = undefined;
      if (!store.flushGuestDirectories()) scheduleGuestDirectoryFlush();
    }, GUEST_DIRECTORY_FLUSH_MS);
  };

  const guestDirectories = createSnapshotCoalescer<{
    linkId: string;
    rows: GuestSessionDirectoryRow[];
  }>({
    now,
    after,
    apply(machineId, { linkId, rows }) {
      if (!live(manager.view(machineId)?.state)) return;
      if (store.setGuestDirectory(machineId, linkId, rows)) {
        scheduleGuestDirectoryFlush();
        changed();
      }
    },
  });

  let listener: LinkListener | null = null;
  let stdioLink: StdioLinkEndpoint | null = null;
  let bound: { host: string; port: number } | null = null;
  let listening: Promise<string[]> | null = null;

  const sshControlDir = controlDir({
    platform: process.platform,
    userData: deps.userData,
    tmpdir: os.tmpdir(),
    xdgRuntimeDir: process.env.XDG_RUNTIME_DIR,
    // win32 has no getuid; there the uid only names the tmpdir fallback, and the dialer skips the owner check.
    uid: process.getuid?.() ?? 0,
    instance: deps.instance,
    join: path.join,
  });

  const bootstrapper = createBootstrapper({
    ...deps.bootstrap,
    exec: sshExec,
    ssh: {
      sshPath: process.env.CONDUIT_SSH_PATH || 'ssh',
      sshArgsPrefix: deps.sshArgsPrefix,
      controlDir: sshControlDir,
    },
  });

  const manager: LinkManager = createLinkManager({
    identity: () => identity,
    appVersion: deps.appVersion,
    sshDial: createSshDial({
      sshPath: process.env.CONDUIT_SSH_PATH || 'ssh',
      controlDir: sshControlDir,
      log: deps.log,
      sshArgsPrefix: deps.sshArgsPrefix,
    }),
    selfName,
    tls: () => tlsPair,
    store,
    audit,
    log: deps.log,
    now,
    rand: Math.random,
    after,
    onMalformedSpaceSync: (machineId) => spaceSync?.malformed(machineId),
    onMalformedMessage: (machineId, envelope) => messaging.onMalformedMessage(machineId, envelope),
    onFrame: (machineId, f, channel) => {
      if (f.t === 'config.req') {
        void configServe
          ?.request(machineId, f, channel)
          .catch(() => deps.log.error('configuration response failed'));
      } else if (f.t === 'config.res') {
        if (channel === 'dialed') configClient.result(machineId, f);
      } else if (f.t === 'config.changed') {
        if (channel === 'dialed') configClient.changed(machineId, f);
      } else if (f.t === 'agent.req') {
        void agentServe?.request(
          machineId,
          f,
          channel === 'accepted' &&
            (manager.peerMinor(machineId, channel) ?? 0) >= AGENT_MANAGE_MIN_MINOR,
        );
      } else if (f.t === 'agent.res') {
        if (
          channel === 'dialed' &&
          isDialedSsh(store.get(machineId)) &&
          (manager.peerMinor(machineId, channel) ?? 0) >= AGENT_MANAGE_MIN_MINOR
        )
          remoteAgents.result(machineId, f);
      } else if (f.t === 'space.sync') {
        spaceSync?.frame(
          machineId,
          f,
          channel !== null && (manager.peerMinor(machineId, channel) ?? 0) >= SPACE_SYNC_MIN_MINOR,
        );
      } else if (f.t === 'guest.directory') {
        const link = store.get(machineId);
        if (link?.trust === 'guest')
          guestDirectories.offer(machineId, {
            linkId: link.linkId,
            rows: f.sessions,
          });
      } else if (f.t === 'snapshot' && store.get(machineId)?.trust !== 'guest') {
        const generation = snapshotGenerations.get(machineId);
        if (generation) snapshots.offer(machineId, { generation, snapshot: f.snapshot });
      } else if (f.t === 'msg' || f.t === 'ack' || f.t === 'receipt')
        messaging.onFrame(machineId, f, channel);
      else if (
        f.t === 'drive.input' ||
        f.t === 'drive.resize' ||
        f.t === 'drive.size' ||
        f.t === 'drive.open' ||
        f.t === 'drive.close' ||
        f.t === 'drive.result' ||
        f.t === 'drive.stage' ||
        f.t === 'drive.staged' ||
        f.t === 'drive.discard'
      )
        void drive
          .onFrame(machineId, f, channel)
          .catch((err: unknown) => deps.log.error('drive frame failed', { message: String(err) }));
      else if (f.t === 'call')
        void calls
          .serveCall(machineId, f, channel)
          .catch((err: unknown) => deps.log.error('call failed', { message: String(err) }));
      else if (f.t === 'call.result') calls.onResult(machineId, f);
      else if (f.t === 'library.call') libraryLink.serve(machineId, f, channel);
      else if (f.t === 'library.result') libraryLink.onResult(machineId, f);
      else if (f.t === 'fs.res' || f.t === 'fs.changed') fsClient.onFrame(machineId, f);
      else if (f.t === 'git.res') gitClient.onFrame(machineId, f);
      else if (f.t === 'fs.req' || f.t === 'fs.write' || f.t === 'fs.watch' || f.t === 'fs.unwatch')
        void fsServe
          .onFrame(machineId, f, channel)
          .catch((err: unknown) => deps.log.error('fs frame failed', { message: String(err) }));
      else if (f.t === 'git.req')
        void gitServe
          .onFrame(machineId, f, channel)
          .catch((err: unknown) => deps.log.error('git frame failed', { message: String(err) }));
      else if (
        f.t === 'policy.changed' ||
        f.t === 'policy.push' ||
        f.t === 'policy.pushed' ||
        f.t === 'policy.revoke'
      )
        policy.onFrame(machineId, f, channel);
      else if (f.t === 'request.mirror' || f.t === 'request.answer' || f.t === 'request.answered')
        void requests
          .onFrame(machineId, f, channel)
          .catch((err: unknown) =>
            deps.log.error('request frame failed', { message: String(err) }),
          );
      else if (
        f.t === 'view.open' ||
        f.t === 'view.opened' ||
        f.t === 'view.data' ||
        f.t === 'view.size' ||
        f.t === 'view.owner' ||
        f.t === 'view.end' ||
        f.t === 'view.close'
      )
        void relay
          .onFrame(machineId, f, channel)
          .catch((err: unknown) => deps.log.error('view frame failed', { message: String(err) }));
    },
    changed,
    onOwnerKey: (pair) => onOwnerKey(pair),
    connectionReplaced: (machineId, channel, cause) => {
      if (channel === 'dialed') resetSnapshotConnection(machineId);
      if (cause !== 'replacement') return;
      if (
        spaceLinksUp.has(machineId) &&
        (channel === 'dialed' || !live(manager.channelState(machineId, 'dialed') ?? undefined))
      ) {
        spaceSync?.forget(machineId);
        spaceSync?.linkUp(machineId);
      }
      policy.connectionReplaced(machineId, channel);
      if (mutualSsh(machineId)) {
        relay.connectionReplaced(machineId, channel);
        if (channel === 'accepted') {
          deps.sizeOwner.leftEverywhere(
            (viewer) => viewer.kind === 'link' && viewer.machineId === machineId,
          );
        }
      }
    },
    reconnected: (machineId, channel, cause) => {
      messaging.reconnected(machineId);
      publisher.pushTo(machineId);
      if (channel === 'dialed' && cause === 'replacement') {
        fsClient.reconnected(machineId);
        gitClient.reconnected(machineId);
        configClient.linkDown(machineId);
        remoteAgents.linkDown(machineId);
      }
    },
  });

  // The link is made only after the remote's ensure step has reported its server up.
  const bootstrapAndLink = async (target: string): Promise<BootstrapResult> => {
    const outcome = await bootstrapper(target);
    if (!outcome.ok) return { ok: false, error: outcome.error };
    const linked = await manager.addSshPeer(outcome.ssh);
    if (!linked.ok) return { ok: false, error: linked.error };
    // The pin just made is an ssh record, so the meta always lands; a null here is a store bug.
    if (store.setMachine(linked.machineId, machineMetaOf(outcome.summary)) === null) {
      return { ok: false, error: { code: 'ssh_failed', detail: 'machine record not written' } };
    }
    return { ok: true, machineId: linked.machineId, ssh: outcome.ssh, summary: outcome.summary };
  };

  const paneOptions = {
    sshPath: process.env.CONDUIT_SSH_PATH || 'ssh',
    sshArgsPrefix: deps.sshArgsPrefix,
    controlDir: sshControlDir,
    prepareControlDir: (dir: string) => prepareControlDir(dir, deps.log),
    openCommand: deps.openCommandSession,
    home: os.homedir(),
  };
  const openNeedsPerson = createNeedsPerson(paneOptions);
  const openSetupPane = createSetupPane({
    ...paneOptions,
    machineOf: (machineId) => {
      const record = store.get(machineId);
      if (record === null || record.transport !== 'ssh' || record.ssh === null) return null;
      return {
        target: record.ssh.target,
        os: record.machine?.os ?? null,
        mode: record.machine?.mode ?? null,
      };
    },
  });
  const probeOptions = {
    ssh: {
      sshPath: process.env.CONDUIT_SSH_PATH || 'ssh',
      sshArgsPrefix: deps.sshArgsPrefix,
      controlDir: sshControlDir,
    },
    exec: sshExec,
  };

  const machines: Machines = createMachines({
    manager,
    store,
    bootstrap: bootstrapAndLink,
    directory,
    probe: createAgentProbe(probeOptions),
    refreshRuntime: createRuntimeEndpointProbe(probeOptions),
    changed,
  });

  const sshHosts = (): string[] => {
    const text = (deps.readSshConfig ?? readUserSshConfig)();
    return text === null ? [] : parseSshConfigHosts(text);
  };

  const servedState = (machineId: string) => manager.channelState(machineId, 'accepted');
  const linkInfo = () =>
    manager.views().map((v) => ({
      machineId: v.machineId,
      state: v.state,
      trust: v.trust,
      transport: v.transport,
      capabilities: v.capabilities,
      peerCapabilities: v.peerCapabilities,
      name: v.name,
      linkId: v.linkId,
    }));
  const sizeOwnerName = (owner: SizeViewer) =>
    owner.kind === 'app' ? selfName() : (store.get(owner.machineId)?.name ?? null);
  const relay = createViewRelay({
    mutual: mutualSsh,
    servedState: viewServingState,
    servedMinor: (machineId) => manager.peerMinor(machineId, viewServingChannel(machineId)),
    canDrive: (machineId) => {
      const record = store.get(machineId);
      const view = manager.view(machineId);
      const state = viewServingState(machineId);
      return (
        view !== null &&
        state !== null &&
        (!isDialedSsh(record) || isInboundSsh(record)) &&
        driveAllowed({ ...view, state })
      );
    },
    viewing: (sessionId, viewer, size) =>
      deps.sizeOwner.viewing(sessionId, { kind: 'link', ...viewer }, size),
    left: (sessionId, viewer) => deps.sizeOwner.left(sessionId, { kind: 'link', ...viewer }),
    ownerFor(sessionId, viewer): SizeOwnerState {
      const owner = deps.sizeOwner.ownerOf(sessionId);
      if (!owner) return { owner: 'none', name: null };
      if (
        owner.kind === 'link' &&
        owner.machineId === viewer.machineId &&
        owner.viewId === viewer.viewId
      )
        return { owner: 'you', name: null };
      return { owner: 'other', name: sizeOwnerName(owner) };
    },
    links: linkInfo,
    sessions: deps.monitor.sessions,
    observe: deps.observe,
    windowsPty: () => currentWindowsPty() ?? null,
    send: (machineId, frame) => manager.send(machineId, frame),
    emitTo: deps.emitTo,
    now,
    newId: () => `v_${randomBytes(16).toString('hex')}`,
    log: (message) => deps.log.warn(message),
  });
  const terminalAttachments = createTerminalAttachmentStore(
    terminalAttachmentRoot(deps.userData, true),
    () => deps.log.warn('remote terminal attachment cleanup failed'),
  );
  const drive: Drive = createDrive({
    ...deps.drive,
    peerMinor: (machineId) => manager.peerMinor(machineId),
    attachmentMinor: (machineId, direction) => {
      const record = store.get(machineId);
      if (record?.trust !== 'own') return null;
      return manager.peerMinor(machineId, record.transport === 'ssh' ? direction : undefined);
    },
    servedState: (machineId) =>
      store.get(machineId)?.transport === 'ssh'
        ? servedState(machineId)
        : (manager.view(machineId)?.state ?? null),
    stageAttachments: terminalAttachments.stage,
    discardAttachments: terminalAttachments.discard,
    links: linkInfo,
    dialedSsh: (machineId) => {
      const record = store.get(machineId);
      return isDialedSsh(record) && !isInboundSsh(record);
    },
    send: (machineId, frame) => manager.send(machineId, frame),
    audit,
    now,
    newId: () => `d_${randomBytes(12).toString('hex')}`,
    after,
    log: (message) => deps.log.warn(message),
  });
  const calls = createCalls({
    servedState,
    linkOf: (machineId) => store.get(machineId),
    linkState: (machineId) => manager.view(machineId)?.state ?? null,
    peerMinor: (machineId) => manager.peerMinor(machineId),
    mcp: () => mcp,
    send: (machineId, frame) => manager.send(machineId, frame),
    audit,
    now,
    newId: () => `c_${randomBytes(12).toString('hex')}`,
    after,
    log: (message, data) => deps.log.info(message, data),
  });
  const libraryLink = createLibraryLink({
    send: (machineId, frame) => manager.send(machineId, frame),
    controllers: () =>
      manager
        .views()
        .filter((view) => isInboundSsh(store.get(view.machineId)))
        .map((view) => view.machineId),
    isDialedSsh: (machineId) => isDialedSsh(store.get(machineId)),
    peerMinor: (machineId) => manager.peerMinor(machineId, 'accepted'),
    linkState: servedState,
    servedState: (machineId) => manager.channelState(machineId, 'dialed'),
    sessionsOf: (machineId) =>
      directory.snapshotOf(machineId)?.sessions.map((session) => session.sessionId) ?? null,
    library: () => library,
    newId: () => `l_${randomBytes(12).toString('hex')}`,
    setTimer: after,
  });
  const remoteAgents = createRemoteAgents({
    peerMinor: (machineId) =>
      isDialedSsh(store.get(machineId)) &&
      live(manager.channelState(machineId, 'dialed') ?? undefined)
        ? manager.peerMinor(machineId, 'dialed')
        : null,
    send: (machineId, frame) => manager.send(machineId, frame),
    after,
  });
  const folderIo = {
    home: os.homedir(),
    realpath: fs.promises.realpath,
    readdir: (folder: string) => fs.promises.readdir(folder, { withFileTypes: true }),
    stat: fs.promises.stat,
  };
  const agentServe =
    deps.agents &&
    createAgentServe({
      controller: (machineId) => isInboundSsh(store.get(machineId)),
      drive: (machineId) => {
        const view = manager.view(machineId);
        const state = manager.channelState(machineId, 'accepted');
        return view !== null && state !== null && driveAllowed({ ...view, state });
      },
      peerName: (machineId) => store.get(machineId)?.name,
      domain: deps.agents,
      spaces: deps.spaces ?? { localOf: () => null },
      folders: (folder) => listFolders(folder, folderIo),
      resolveFolder: (folder) => openFolder(folder, folderIo),
      send: (machineId, frame) => {
        if (
          isInboundSsh(store.get(machineId)) &&
          (manager.peerMinor(machineId, 'accepted') ?? 0) >= AGENT_MANAGE_MIN_MINOR
        )
          manager.send(machineId, frame);
      },
      audit,
      now,
    });

  const fsClient = createFsClient({
    linkOf: (machineId) => store.get(machineId),
    linkState: (machineId) => manager.view(machineId)?.state ?? null,
    peerMinor: (machineId) => manager.peerMinor(machineId),
    send: (machineId, frame) => manager.send(machineId, frame),
    emitTo: deps.emitTo,
    audit,
    now,
    newId: () => `f_${randomBytes(12).toString('hex')}`,
    after,
  });
  const gitClient = createGitClient({
    linkOf: (machineId) => store.get(machineId),
    linkState: (machineId) => manager.view(machineId)?.state ?? null,
    peerMinor: (machineId) => manager.peerMinor(machineId),
    send: (machineId, frame) => manager.send(machineId, frame),
    audit,
    now,
    newId: () => `g_${randomBytes(12).toString('hex')}`,
    after,
  });
  const configClient = createConfigClient({
    peer: (machineId) => {
      const view = manager.view(machineId);
      const revoked = view?.revokedBy != null;
      const up =
        isDialedSsh(store.get(machineId)) &&
        live(manager.channelState(machineId, 'dialed') ?? undefined);
      return {
        state: revoked ? 'revoked' : up ? 'up' : 'down',
        minor: manager.peerMinor(machineId, 'dialed'),
      };
    },
    send: (machineId, frame) => manager.send(machineId, frame),
    emit: (event) => deps.emitConfigChanged?.(event),
    newId: () => `config_${randomBytes(12).toString('hex')}`,
    after,
  });
  const configControllers = () =>
    manager.views().flatMap(({ machineId }) => {
      const link = store.get(machineId);
      return isInboundSsh(link) &&
        live(manager.channelState(machineId, 'accepted') ?? undefined) &&
        (manager.peerMinor(machineId, 'accepted') ?? 0) >= CONFIG_MIN_MINOR
        ? [{ machineId, name: link.name }]
        : [];
    });
  const configServe =
    deps.config &&
    createConfigServe({
      ...deps.config,
      controller: (machineId) =>
        configControllers().find((controller) => controller.machineId === machineId) ?? null,
      controllers: () => configControllers().map(({ machineId }) => machineId),
      send: (machineId, frame) => {
        if ((manager.peerMinor(machineId, 'accepted') ?? 0) >= CONFIG_MIN_MINOR)
          manager.send(machineId, frame);
      },
      audit: (event) => audit.record(event),
      log: (area) => deps.log.warn('Could not read a configuration revision', { area }),
      setTimer: after,
    });
  const fsServe = createFsServe({
    linkOf: (machineId) => store.get(machineId),
    servedState,
    sessionRoots: deps.sessionRoots,
    readDir,
    readFile,
    stat: async (absPath) => {
      const st = await fs.promises.stat(absPath);
      return {
        kind: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other',
        size: st.size,
        mtimeMs: st.mtimeMs,
      };
    },
    hashFile: async (absPath) => {
      try {
        return sha256Of(await fs.promises.readFile(absPath));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    writeFileAtomic: async (absPath, data) => {
      // The existing file's mode survives the swap, as a local save keeps it.
      const mode = (await fs.promises.stat(absPath).catch(() => null))?.mode;
      atomicWriteFileSync(absPath, data, fs, {
        mode: mode === undefined ? undefined : mode & 0o7777,
      });
    },
    watchDir,
    send: (machineId, frame) => {
      manager.send(machineId, frame);
    },
    audit,
    now,
  });
  const gitServe = createGitServe({
    linkOf: (machineId) => store.get(machineId),
    servedState,
    sessionRoots: deps.sessionRoots,
    git: createGitOps(),
    send: (machineId, frame) => {
      manager.send(machineId, frame);
    },
    audit,
    now,
  });
  const requests: Requests = createRequests({
    b: deps.requestPorts.b,
    a: deps.requestPorts.a,
    links: () => manager.views().map((v) => ({ machineId: v.machineId, state: v.state })),
    linkOf: (machineId) => store.get(machineId),
    servedState,
    peerMinor: (machineId, direction) => manager.peerMinor(machineId, direction),
    send: (machineId, frame) => manager.send(machineId, frame),
    audit,
    now,
    after,
    newId: () => `q_${randomBytes(12).toString('hex')}`,
  });
  const policy = createPolicySync({
    b: deps.policyPorts.b,
    a: deps.policyPorts.a,
    peerHasFeature: (machineId, feature) => manager.peerHasFeature(machineId, feature, 'accepted'),
    links: () => manager.views().map((v) => ({ machineId: v.machineId, state: v.state })),
    linkOf: (machineId) => store.get(machineId),
    servedState,
    peerMinor: (machineId, direction) => manager.peerMinor(machineId, direction),
    send: (machineId, frame) => manager.send(machineId, frame),
    audit,
    now,
    after,
    newId: () => `pp_${randomBytes(12).toString('hex')}`,
  });
  const activeGuestLinks = () =>
    store.links().filter((link): link is GuestLinkRecord => {
      if (link.trust !== 'guest') return false;
      const state = manager.view(link.machineId)?.state;
      return state !== 'identity-changed' && state !== 'revoked';
    });
  function localChanged(deletedSpaceId?: string): void {
    void terminalAttachments.releaseMissing((id) => deps.sessionRoots(id) !== null);
    if (guestAccess.reconcile(deletedSpaceId)) changed();
    publisher.changed();
  }

  const guestAccess = createGuestAccess({
    store,
    monitor: deps.monitor,
    audit,
    now,
    after,
    log: deps.log,
    activeGuestLinks,
    changed(machineId) {
      if (machineId !== undefined) publisher.pushTo(machineId);
      else publisher.changed();
      changed();
    },
  });
  const guestGeneration = (machineId: string, linkId: string, sessionId: string) => {
    const link = store.get(machineId);
    return link?.trust === 'guest' && link.linkId === linkId
      ? guestAccess.generation(link, sessionId)
      : undefined;
  };
  const messaging = createMessaging({
    file: path.join(deps.dir, 'outbox.json'),
    guestShare: (machineId, sessionId) => {
      const link = store.get(machineId);
      const view = manager.view(machineId);
      if (link?.trust !== 'guest' || !view || !live(view.state)) return undefined;
      return guestAccess.share(link, sessionId);
    },
    guestGeneration,
    attachmentFreeBytes: () => {
      const disk = fs.statfsSync(path.join(deps.userData, 'conduit-mcp'));
      return disk.bavail * disk.bsize;
    },
    machineId: () => identity.machineId,
    links: () => manager.views().map((link) => manager.messagingView(link.machineId) ?? link),
    send: (machineId, frame) => manager.send(machineId, frame),
    guestPace: (machineId, bytes) => manager.guestPace(machineId, bytes),
    waitWritable: (machineId) => manager.waitWritable(machineId),
    mcp: () => mcp,
    audit,
    log: deps.log,
    now,
    after,
  });
  const publisher = createMonitorPublisher({
    source: deps.monitor,
    guestSessions: (machineId) => {
      const link = store.get(machineId);
      return link?.trust === 'guest' ? guestAccess.directory(link) : [];
    },
    links: () =>
      linkInfo().map((link) => {
        const channel = snapshotChannel(link.machineId);
        return {
          ...link,
          state: channel ? (manager.channelState(link.machineId, channel) ?? 'down') : link.state,
          peerMinor: manager.peerMinor(link.machineId, channel) ?? undefined,
        };
      }),
    send: (machineId, frame) => manager.send(machineId, frame),
    after,
  });
  const spaceSync = deps.spaces
    ? createSpaceSync({
        spaces: deps.spaces,
        machineId: () => identity.machineId,
        now,
        peers: spacePeers,
        send: (id, frame) => manager.send(id, frame) === true,
        audit,
        setTimer: after,
        warn: (message) => deps.log.warn(message),
      })
    : null;
  const unsubscribeSpacePublisher = deps.spaces?.onChange(publisher.changed);
  manager.onRevoked((machineId, revoked) => {
    pruneLibrarySessions(machineId);
    messaging.revoked(machineId);
    closeIdleListener();
    if (revoked.trust === 'guest') guestAccess.revoked(revoked);
  });

  const guestLink = (linkId: string) => {
    const link = activeGuestLinks().find((record) => record.linkId === linkId);
    if (!link) throw new RpcFault('not_found', 'No active guest link');
    return link;
  };
  const shareCalls = {
    setSessionLevel(linkId: string, sessionId: string, level: GuestSessionLevel) {
      guestAccess.setSessionLevel(guestLink(linkId), sessionId, level);
    },
    setSpaceLevel(linkId: string, spaceId: string, level: GuestAccessLevel, confirmed: boolean) {
      guestAccess.setSpaceLevel(guestLink(linkId), spaceId, level, confirmed);
    },
    setLabel(linkId: string, sessionId: string, label: string | null) {
      guestAccess.setLabel(guestLink(linkId), sessionId, label);
    },
  };
  const linkCalls = {
    renameGuest(linkId: string, name: string) {
      const link = guestLink(linkId);
      if (!store.update(link.machineId, { name }))
        throw new RpcFault('not_found', 'No such guest link');
      changed();
    },
  };

  const networkPort: NetworkPort = {
    hasPeer: (machineId) => store.peerKnown(machineId, 'own'),
    guestGeneration,
    grantPeerEligible,
    onGrantPeerEligibilityChange(listener) {
      grantEligibilityListeners.add(listener);
      return () => grantEligibilityListeners.delete(listener);
    },
    inboundPrincipal: (machineId, handle) => calls.inboundPrincipal(machineId, handle),
    remoteEntries: () => directory.entries(),
    resolve: (target, canReply) => directory.resolve(target, canReply),
    enqueue: (msg, recipients) => messaging.enqueue(msg, recipients),
    waitReading: (address, caller) => directory.waitReading(address, caller),
    peerCapabilitiesOf: (machineId) => {
      const v = manager.view(machineId);
      return v &&
        v.state !== 'revoked' &&
        v.state !== 'incompatible' &&
        v.state !== 'identity-changed'
        ? v.peerCapabilities
          ? { ...v.peerCapabilities }
          : null
        : null;
    },
    onChange(listener) {
      portListeners.add(listener);
      return () => portListeners.delete(listener);
    },
    listMachines: () => machines.list(),
    call: calls.call,
    connectMachine: (machine, signal) => machines.connect(machine, signal),
    disconnectMachine: (machine) => machines.disconnect(machine),
    answerRemoteRequest: async (machineId, requestId, answer) => {
      const sent = await requests.answerRemote(machineId, requestId, answer);
      return sent.ok ? { ok: true, value: null } : sent;
    },
    nativeSupport: (machineId) => manager.peerHasFeature(machineId, 'native-profile-v1'),
    pushPolicy: (machineId: string, baseRev: number, doc: RemotePolicyDoc) =>
      policy.push(machineId, baseRev, doc),
    revokeRemoteGrant: (machineId: string, grantId: string) => policy.revoke(machineId, grantId),
    ownLinkName: (machineId) => {
      const record = store.get(machineId);
      return record?.trust === 'own' ? record.name : undefined;
    },
    selfName,
  };

  const hosts = (): string[] => {
    const s = deps.settings();
    const found = bindableAddresses((deps.interfaces ?? os.networkInterfaces)(), s.networkBindHost);
    if (found.length === 0) throw new Error(`no address to listen on for "${s.networkBindHost}"`);
    return found;
  };

  const ensureListening = (): Promise<string[]> => {
    if (listener) return Promise.resolve(listener.addresses());
    listening ??= (async () => {
      const s = deps.settings();
      listener = await listenLinks({
        hosts: hosts(),
        port: s.networkPort,
        ...tlsPair,
        trustedCerts: () => store.trustedCerts(),
        knows: (k) => manager.knows(k),
        onLink: (sock, k) => manager.accept(sock, k),
        log: deps.log,
      });
      bound = { host: s.networkBindHost, port: s.networkPort };
      const addresses = listener.addresses();
      closeIdleListener();
      changed();
      return addresses;
    })().finally(() => {
      listening = null;
    });
    return listening;
  };

  // The pairing port sits next to the link port; an ephemeral link port (tests) gets one too.
  const pairingPort = createPairingPort(() => {
    const s = deps.settings();
    if (s.networkPort === 65535)
      throw new Error('the pairing port must be one above the link port');
    return listenPairing({
      hosts: hosts(),
      port: s.networkPort === 0 ? 0 : s.networkPort + 1,
      onPairing: (sock) => pairing.onPairingSocket(sock),
      log: deps.log,
    });
  });
  const openPairingPort = (): Promise<string[]> => pairingPort.open();
  const closePairingPort = (): void => pairingPort.close();

  const onOwnerKey = (pair: { publicKey: string; privateKey: string }): boolean => {
    try {
      const next = adoptOwnerKey(deps.dir, identity, pair);
      if (next === null) {
        deps.log.warn('owner key refused');
        return false;
      }
      identity = next;
      return true;
    } catch (err) {
      deps.log.warn('owner key refused', {
        message: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  const linkRefusal = (
    machineId: string,
    serverKey: string,
    trust: LinkTrust,
  ): 'already-linked' | 'trust-conflict' | 'guest-store-unavailable' | null => {
    if (!store.status(trust).writable)
      return trust === 'guest' ? 'guest-store-unavailable' : 'trust-conflict';
    if (store.conflicts(machineId, serverKey)) return 'trust-conflict';
    const saved = store.byServerKey(serverKey);
    if (saved === null) return null;
    if ('tombstone' in saved)
      return (saved.tombstone.trust ?? 'own') === trust ? null : 'trust-conflict';
    if (saved.trust !== trust) return 'trust-conflict';
    // An identity-changed pin needs confirmation before it can carry traffic again.
    if (saved.transport === 'tls' && manager.view(machineId)?.state === 'identity-changed')
      return null;
    return 'already-linked';
  };

  const onLinked = (
    outcome: Extract<PairingOutcome, { kind: 'linked' }>,
    endpoint: InviteAddress | null,
    peerName: string | null,
  ): boolean => {
    const { peer, trust } = outcome;
    if (linkRefusal(peer.machineId, peer.serverKey, trust) !== null) return false;
    const dialedLink = endpoint?.linkAddress;
    if (outcome.ownerKeyToStore) {
      identity = setOwnerKey(deps.dir, identity, {
        publicKey: createPublicKey({
          key: Buffer.from(outcome.ownerKeyToStore.publicKey, 'base64'),
          format: 'der',
          type: 'spki',
        }),
        privateKey: createPrivateKey({
          key: Buffer.from(outcome.ownerKeyToStore.privateKey, 'base64'),
          format: 'der',
          type: 'pkcs8',
        }),
      });
    }
    const guestRole = endpoint === null ? 'opener' : 'joiner';
    const addresses =
      trust === 'guest'
        ? dialedLink
          ? [dialedLink]
          : []
        : [...new Set([...(dialedLink ? [dialedLink] : []), ...peer.addresses])];
    manager.add({
      linkId: outcome.linkId,
      machineId: outcome.peer.machineId,
      serverKey: outcome.peer.serverKey,
      name: peerName ?? peer.selfName,
      ...(trust === 'guest'
        ? {
            trust,
            guestRole,
            ownerKey: null,
            ownerTransfer: null,
            shares: [],
            spaceGrants: [],
            guestDirectory: [],
            guestShareGeneration: {},
            guestEffectiveSessionIds: [],
          }
        : { trust, ownerKey: peer.ownerKey, ownerTransfer: outcome.ownerTransfer }),
      addresses,
      capabilities: { ...(trust === 'guest' ? GUEST_CAPABILITIES : OWN_DEFAULT_CAPABILITIES) },
      fingerprint: outcome.fingerprint,
      createdAt: new Date(now()).toISOString(),
      cert: outcome.peer.cert,
      transport: 'tls',
      ssh: null,
      machine: null,
    });
    listener?.refreshTrust();
    if (hasListeningLink())
      void ensureListening().catch((err: Error) =>
        deps.log.warn('link listener did not start after pairing', { message: err.message }),
      );
    return true;
  };

  const pairing: PairingService = createPairingService({
    identity: () => identity,
    selfName,
    cert: () => tlsPair.cert,
    linkAddresses: ensureListening,
    openPairingPort,
    closePairingPort,
    linkRefusal,
    onLinked,
    ownerPending: () => store.links().some((l) => l.ownerTransfer === 'receive'),
    generateOwnerKey: () => {
      const k = generateKeyPairSync('ed25519');
      return {
        publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        privateKey: k.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      };
    },
    audit,
    changed: () => {
      closeIdleListener();
      changed();
    },
    now,
    rand: (n) => randomBytes(n),
    after,
    newId: () => `p_${randomBytes(8).toString('hex')}`,
  });

  const state = (): NetworkState => {
    const views = manager.views();
    const guests = views.flatMap((view) => {
      if (view.trust !== 'guest' || view.state === 'revoked') return [];
      const link = store.get(view.machineId);
      return link?.trust === 'guest'
        ? [{ link, shareable: view.state !== 'identity-changed' }]
        : [];
    });
    const byLinkId = guestAccess.views(guests);
    return {
      machineId: identity.machineId,
      selfName: selfName(),
      listening: listener?.addresses() ?? [],
      links: views.map((v) =>
        v.trust === 'own'
          ? {
              ...v,
              ...(isInboundSsh(store.get(v.machineId)) ? { controller: true as const } : {}),
              snapshot:
                v.transport === 'ssh' && !isDialedSsh(store.get(v.machineId))
                  ? null
                  : directory.snapshotOf(v.machineId),
            }
          : {
              ...v,
              access: byLinkId.get(v.linkId) ?? null,
              guestDirectory: directory.guestRows(v.machineId),
              snapshot: null,
            },
      ),
      pairing: pairing.view(),
      pendingInvite: pairing.pending(),
      machines: machines
        .list()
        .map((machine) =>
          waitingForSnapshot.has(machine.machine_id) &&
          live(machine.state === 'disabled' ? undefined : machine.state)
            ? { ...machine, state: 'down' }
            : machine,
        ),
    };
  };

  const closeListener = async (): Promise<void> => {
    const l = listener;
    listener = null;
    bound = null;
    await l?.close();
  };

  const hasListeningLink = (): boolean => store.links().some(listens);

  const closeIdleListener = (): void => {
    // An offline peer remains down if revoking the last link takes our listener away.
    if (!pairing.needsListener() && !hasListeningLink()) {
      void closeListener();
    }
  };

  return {
    sizeAnnounced: relay.sizeAnnounced,
    sizeOwnerName,
    async start() {
      guestAccess.reconcile();
      messaging.start();
      manager.start();
      changed();
      // A record a crashed run left names an endpoint this run may not own. Drop it before the
      // listen, so a failed listen can never leave a record that sends the bridge to someone else.
      try {
        removeLinkEndpoint(deps.userData);
      } catch (err) {
        deps.log.error('stale link endpoint record not removed', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
      // Not fatal: C2 and TLS links still work without the ssh bridge's endpoint.
      stdioLink = await prepareLinkDirectory(deps.linkSocketDir)
        .then(() =>
          listenStdioLink({
            endpoint: deps.linkEndpoint,
            platform: process.platform,
            secret: deps.secret,
            accept: (stream) => manager.acceptStream(stream),
            audit,
            log: deps.log,
          }),
        )
        .catch((err: Error) => {
          deps.log.error('stdio link endpoint did not start', { message: err.message });
          return null;
        });
      if (stdioLink) {
        try {
          writeLinkEndpoint(deps.userData, deps.linkEndpoint);
        } catch (err) {
          deps.log.error('link endpoint record not written', {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      try {
        writeServerVersion(deps.userData, {
          version: deps.appVersion,
          linkMajor: LINK_PROTOCOL.major,
        });
      } catch (err) {
        deps.log.error('server version record not written', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
      if (hasListeningLink()) {
        await ensureListening().catch((err: Error) =>
          deps.log.warn('link listener did not start', { message: err.message }),
        );
      }
    },
    async stop() {
      // Closed first, so no ssh stream is admitted while the manager winds its links down.
      const endpoint = stdioLink;
      stdioLink = null;
      await endpoint?.close();
      if (endpoint) {
        try {
          removeLinkEndpoint(deps.userData);
        } catch (err) {
          deps.log.error('link endpoint record not removed', {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      try {
        removeServerVersion(deps.userData);
      } catch (err) {
        deps.log.error('server version record not removed', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
      pairing.stop();
      snapshots.stop();
      for (const machineId of snapshotGenerations.keys()) remoteAttention.forget(machineId);
      guestDirectories.stop(true);
      cancelGuestDirectoryFlush?.();
      cancelGuestDirectoryFlush = undefined;
      store.flushGuestDirectories();
      guestAccess.stop();
      emitTimer?.();
      relay.stop();
      drive.stop();
      calls.stop();
      libraryLink.stop();
      fsClient.stop();
      gitClient.stop();
      configClient.stop();
      configServe?.stop();
      remoteAgents.stop();
      requests.stop();
      policy.stop();
      spaceSync?.close();
      unsubscribeSpacePublisher?.();
      publisher.stop();
      messaging.stop();
      await manager.stop();
      await listening?.catch((err: Error) =>
        deps.log.warn('link listener did not start', { message: err.message }),
      );
      await closeListener();
    },
    handle: (method, params, peer) =>
      handleNetworkCall(method, params, {
        pairing,
        manager,
        state,
        relay,
        drive,
        bootstrap: bootstrapAndLink,
        openNeedsPerson,
        openSetupPane,
        machines,
        sshHosts,
        fs: fsClient,
        git: gitClient,
        config: configClient,
        agent: remoteAgents,
        shares: shareCalls,
        link: linkCalls,
        peer,
      }),
    disconnected: (peer) => {
      relay.disconnected(peer);
      fsClient.peerGone(peer);
    },
    configChanged: (area) => configServe?.changed(area),
    configControllers,
    async settingsChanged() {
      const s = deps.settings();
      if (bound && (bound.host !== s.networkBindHost || bound.port !== s.networkPort)) {
        await closeListener();
        if (hasListeningLink() || pairing.needsListener())
          await ensureListening().catch((err: Error) =>
            deps.log.warn('link listener did not restart', { message: err.message }),
          );
      }
      changed();
    },
    state,
    onRevoked: (l) => manager.onRevoked(l),
    addSshPeer: (ssh) => manager.addSshPeer(ssh),
    bootstrap: bootstrapAndLink,
    setAuditTap(tap) {
      tee.setTap(tap);
    },
    port: () => networkPort,
    setMcp(port) {
      mcp = port;
    },
    libraryLink,
    trustOf: (machineId) => store.get(machineId)?.trust ?? null,
    setLibrary(server) {
      library = server;
    },
    localChanged,
    monitorChanged: publisher.changed,
    projectMoveRefusal: guestAccess.projectMoveRefusal,
    answerRemoteRequest: (machineId, requestId, answer) =>
      requests.answerRemote(machineId, requestId, answer),
  };
}
