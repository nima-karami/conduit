import fs, { promises as fsPromises, mkdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { watchDir } from '../electron/watch-dir';
import { atomicWriteFileSync } from '../src/atomic-write';
import { decodePickedAttachments } from '../src/conduit-mcp/attachments';
import { isCountedInput } from '../src/conduit-mcp/draft-input';
import type { McpRendererMessage } from '../src/conduit-mcp/host';
import { CLI_BINARIES } from '../src/conduit-mcp/install-types';
import type { AgentIdentityAdapter } from '../src/contracts/agent-identity';
import type { DisplayFacts } from '../src/contracts/frames';
import type { HcClient } from '../src/contracts/hc';
import {
  type BrowseResult,
  INDEX_FALLBACK,
  type LibraryCaller,
  type LibraryOp,
  type LibraryPort,
  parseBrowseArgs,
  parseReadArgs,
  parseSearchArgs,
  type ReadResult,
  type RoleId,
  type SearchResult,
} from '../src/contracts/library';
import { LINKS_MOVE_UNAVAILABLE_MESSAGE } from '../src/contracts/network-state';
import type {
  ServerAttentionSnapshot,
  ServerEventSink,
  TokenStorePort,
} from '../src/contracts/server-ports';
import type { RuntimeHealth, SessionView, WindowPresence } from '../src/contracts/server-protocol';
import type { InstanceNames } from '../src/contracts/session-identity';
import type { AdoptedTerminal } from '../src/contracts/terminal-runtime';
import type { SizeOwnerState, SizeViewer } from '../src/contracts/terminal-size';
import { folderKey } from '../src/folder-key';
import { HcDisconnectedError } from '../src/hc-client';
import type { HostPlatform } from '../src/lsp-binary';
import { stripUnprintable } from '../src/network/addresses';
import { readE2eSshArgsPrefix } from '../src/network/ssh-argv';
import { COMMAND_AGENT_ID } from '../src/session-command';
import {
  detectAgentClis,
  detectShells,
  gitBashPath,
  hostCliScanEnv,
  resolveCommand,
} from '../src/shells';
import type { AgentDefinition, SessionCommand } from '../src/types';
import { createDomain, type DomainLog } from './domain';
import { createClaudeHookFeed } from './domain/agent-identity';
import { createCodexRolloutWatch } from './domain/codex-rollout-watch';
import { createConfigFiles } from './domain/config-files';
import { isLibraryConfig } from './library/config-store';
import { createLibraryServer } from './library/service';
import type { ShellCore } from './lifecycle/shell';
import { type AppEventSink, createMcp, type McpServerDeps, type ServerMcp } from './mcp';
import { activityAuditSink } from './mcp/activity-audit-sink';
import { agentRuntimePaths, refreshAgentRuntime } from './mcp/hook-client-file';
import type { PreviousShim } from './mcp/install';
import { createNetwork, type NetworkBootstrapDeps, type NetworkService } from './network';
import { loadIdentity, readOnlyMachineId } from './network/identity';
import { monitorRows } from './network/monitor-publisher';
import { createRuntimeServices } from './runtime';
import { createSizeArbiter } from './runtime/size-owner';
import { RpcFault, type RpcHandler, RpcProtocolFault } from './transport/pipe';

/** C2 `sessions.changed` is coalesced to at most one per this (server-protocol.ts). */
const STATUS_RESEND_MS = 150;

export function createLibraryRoleResolver(
  mcpOf: () => Pick<ServerMcp, 'libraryRoleOf'> | undefined,
  trustOf: NetworkService['trustOf'],
): (caller: LibraryCaller) => RoleId | null {
  return (caller) => {
    const mcp = mcpOf();
    if (!mcp) return null;
    if (caller.machine === 'local') return mcp.libraryRoleOf(caller.sessionId);
    const trust = trustOf(caller.machine);
    if (!trust) return null;
    return mcp.libraryRoleOf({
      kind: 'remote',
      machineId: caller.machine,
      handle: caller.handle,
      trust,
      // Library calls flow from the linked machine to its controller (Library spec §3).
      controller: false,
    });
  };
}

export interface ServicesOptions {
  identityAdapters?: (
    claudeHookFeed: ReturnType<typeof createClaudeHookFeed>,
  ) => readonly AgentIdentityAdapter[];
  userData: string;
  names: InstanceNames;
  /** The per-start secret the ssh bridge proves with; main.ts writes it before the services exist. */
  secret: () => string;
  platform: NodeJS.Platform;
  e2e: boolean;
  appVersion: string;
  logPath: string;
  /** The server's own env: the domain reads the captured user XDG values, install reads CLI homes. */
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  hc: HcClient;
  /** `hc server start` in our HC_SESSION, with coreStartEnv/coreStartCwd (F1.4.4). */
  startCore(): Promise<void>;
  shim: { execPath: string; shimPath: string };
  packaged?: boolean;
  previousShims?: readonly PreviousShim[];
  /** This server's own files and platform, which a bootstrap pushes to a remote (network/bootstrap.ts). */
  selfRuntime: Omit<NetworkBootstrapDeps, 'noDownload'>;
  emit: ServerEventSink;
  emitTo: AppEventSink;
  stopping(): boolean;
  /** Runtime health changes after startup; compose publishes them as `runtime.changed`. */
  onHealth(health: RuntimeHealth): void;
  log: DomainLog;
  detectShells?: () => AgentDefinition[];
  detectClis?: () => AgentDefinition[];
  resolveCommand?: (command: string) => string | undefined;
  /** Forwarded to createMcp so a unit test can skip the real MCP bind. */
  host?: McpServerDeps['host'];
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function hasLibraryResultShape(
  op: LibraryOp,
  value: Record<string, unknown>,
): value is Record<string, unknown> & (BrowseResult | SearchResult | ReadResult) {
  switch (op) {
    case 'browse':
      return (
        Array.isArray(value.entries) &&
        (value.nextCursor === undefined || typeof value.nextCursor === 'string') &&
        (value.message === undefined || typeof value.message === 'string')
      );
    case 'search':
      return (
        Array.isArray(value.hits) &&
        typeof value.partial === 'boolean' &&
        (value.message === undefined || typeof value.message === 'string')
      );
    case 'read':
      return (
        typeof value.path === 'string' &&
        typeof value.text === 'string' &&
        typeof value.totalLines === 'number' &&
        (value.nextOffset === undefined || typeof value.nextOffset === 'number')
      );
  }
}

const paramsOf = (params: unknown): Record<string, unknown> => (record(params) ? params : {});
const str = (p: Record<string, unknown>, key: string): string => {
  const v = p[key];
  if (typeof v !== 'string' || v === '') throw new RpcFault('invalid', `Expected ${key}`);
  return v;
};
const int = (p: Record<string, unknown>, key: string): number => {
  const v = p[key];
  if (typeof v !== 'number' || !Number.isInteger(v))
    throw new RpcFault('invalid', `Expected ${key}`);
  return v;
};
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');
const isWindow = (w: unknown): w is WindowPresence =>
  record(w) &&
  typeof w.windowId === 'number' &&
  typeof w.focused === 'boolean' &&
  typeof w.ready === 'boolean' &&
  strings(w.visibleSessionIds) &&
  strings(w.ownedSessionIds);
const color = (v: unknown) => v === undefined || v === null || typeof v === 'string';
const isFacts = (f: unknown): f is DisplayFacts =>
  record(f) &&
  color(f.fg) &&
  color(f.bg) &&
  color(f.cursor) &&
  (f.cell === undefined ||
    f.cell === null ||
    (Array.isArray(f.cell) && f.cell.length === 2 && f.cell.every((n) => typeof n === 'number')));
const COMPOSE_FIELDS = new Set([
  'type',
  'requestId',
  'to',
  'body',
  'subject',
  'priority',
  'kind',
  'threadId',
]);

/** The host switches on the type and coerces each field; only the tunnel's shape is checked here. */
const isMcpMessage = (m: unknown): m is McpRendererMessage =>
  record(m) && typeof m.type === 'string' && m.type.startsWith('mcp:');

/**
 * The server's services over one hc client: W6 runtime, W4 domain, W5 MCP, and the ShellCore and
 * C2 dispatch over them. Construction order breaks the cycle (W6 needs W5's tokens, W4 needs W5's
 * launch, W5 needs W4): the two W5 ports are forwarded lazily, and nothing calls them before
 * createServices returns.
 */
/**
 * The push-only switch. CONDUIT_E2E_NO_DOWNLOAD counts only under --e2e, as the ssh argv prefix does
 * (plan decision 5): production never reads it, so the environment cannot force a push.
 */
export function noDownloadOf(o: Pick<ServicesOptions, 'e2e' | 'env'>): boolean {
  return o.e2e && o.env.CONDUIT_E2E_NO_DOWNLOAD === '1';
}

export function createServices(o: ServicesOptions) {
  const { log } = o;
  let mcp: ServerMcp | undefined;
  const m = (): ServerMcp => {
    if (!mcp) throw new Error('MCP not composed yet');
    return mcp;
  };
  const tokens: TokenStorePort = {
    reserve: (sessionId, ids) => m().tokens.reserve(sessionId, ids),
    resolveAddress: (launchId, address) => m().tokens.resolveAddress(launchId, address),
    markUnconfirmed: (launchId) => m().tokens.markUnconfirmed(launchId),
    markSuperseded: (launchId) => m().tokens.markSuperseded(launchId),
    rows: () => m().tokens.rows(),
    revoke: (key) => m().tokens.revoke(key),
  };

  let statusOf: (sessionId: string) => Partial<ServerAttentionSnapshot> = () => ({});
  const withStatus = (sessions: SessionView[]): SessionView[] =>
    sessions.map((session) => {
      const { statusText, blockedStatusText, finishedMessage, ...flags } = statusOf(session.id);
      return {
        ...session,
        ...flags,
        runtime: { ...session.runtime, statusText, blockedStatusText, finishedMessage },
      };
    });
  let resendTimer: ReturnType<typeof setTimeout> | undefined;
  const invalidateSessions = () => {
    if (resendTimer) return;
    resendTimer = setTimeout(() => {
      resendTimer = undefined;
      o.emit('sessions.changed', { sessions: withStatus(domain.snapshot().sessions) });
    }, STATUS_RESEND_MS);
  };
  // Built after the domain (it reads settings) but referenced by emit, which runs earlier.
  let network: NetworkService | null = null;
  const emit: ServerEventSink = (type, data) => {
    if (type === 'sessions.changed') {
      network?.localChanged();
      network?.configChanged('sessionRules');
      invalidateSessions();
      return;
    }
    o.emit(type, data);
    // Tool lists and waiting asks re-resolve against the new policy.
    if (type === 'serverSettings.changed') {
      mcp?.refresh();
      void network?.settingsChanged();
      network?.configChanged('settings');
    }
    if (type === 'data.changed' && 'store' in data) {
      if (data.store === 'launchers') network?.configChanged('launchers');
      if (data.store === 'projects') network?.configChanged('sessionRules');
    }
    // A peer's monitor view follows local sessions, asks and unread counts.
    if (
      type === 'ui.post' ||
      (type === 'data.changed' && 'store' in data && data.store === 'projects')
    )
      network?.localChanged();
  };

  const rt = createRuntimeServices({
    hc: o.hc,
    tokens,
    emit,
    instance: o.names.instance,
    hcSession: o.names.hcSession,
    appVersion: o.appVersion,
    logPath: o.logPath,
    userData: o.userData,
    recording: () => domain.settings().scrollbackPersistence,
    sessionName: (id): string | undefined => domain.sessions.get(id)?.name,
    log: (message) => log.info('runtime', message),
  });
  const { runtime, attention, scrollback } = rt;
  statusOf = (id) => attention.statusOf(id);

  const hostPlatform: HostPlatform =
    o.platform === 'win32' ? 'win32' : o.platform === 'darwin' ? 'darwin' : 'linux';
  const resolve = o.resolveCommand ?? ((c: string) => resolveCommand(c, hostPlatform));
  const networkDir = path.join(o.userData, 'network');
  const loaded = loadIdentity(networkDir);
  let machineId: string;
  if (loaded.kind === 'newer') {
    log.error('network', 'identity.json is from a newer build; networking is off', {});
    const readOnly = readOnlyMachineId(networkDir);
    if (readOnly === null) {
      throw new Error(
        `${path.join(networkDir, 'identity.json')} is unreadable; no server identity`,
      );
    }
    machineId = readOnly;
  } else {
    if (loaded.kind === 'recovered') {
      log.error('network', 'identity.json was unreadable; moved to identity.corrupt.json', {
        machineId: loaded.identity.machineId,
      });
    }
    machineId = loaded.identity.machineId;
  }
  const appViewer = { kind: 'app' } as const;
  const appViews = new Map<object, Set<string>>();
  const viewOnApp = (peer: object, sessionId: string): boolean => {
    let sessions = appViews.get(peer);
    if (!sessions) {
      sessions = new Set();
      appViews.set(peer, sessions);
    }
    if (sessions.has(sessionId)) return false;
    sessions.add(sessionId);
    sizeOwner.viewing(sessionId, appViewer);
    return true;
  };
  const currentSize = (sessionId: string) =>
    runtime.lastSizeOf(sessionId) ?? runtime.get(sessionId)?.size;
  const appOwner = (owner: SizeViewer | null): SizeOwnerState =>
    owner?.kind === 'link'
      ? { owner: 'other', name: network?.sizeOwnerName(owner) ?? null }
      : { owner: owner ? 'you' : 'none', name: null };
  const sizeOwner = createSizeArbiter({
    announce(sessionId, size, owner) {
      o.emit('term.size', { sessionId, size, owner: appOwner(owner) });
      network?.sizeAnnounced(sessionId, size);
    },
    apply(sessionId, size) {
      runtime.resize(sessionId, size);
      domain.resized(sessionId, size);
    },
    currentSize,
    now: Date.now,
    after(fn, ms) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  const claudeHookFeed = createClaudeHookFeed();
  const spaceRuleChanges = (from: string | null, to: string | null) =>
    from === to ? [] : (mcp?.networkPort().spaceRuleChanges(from, to) ?? null);
  const samePlacementKeys = (actual: string[], confirmed: string[]) =>
    actual.length === confirmed.length &&
    new Set(confirmed).size === actual.length &&
    actual.every((key) => confirmed.includes(key));
  const domain = createDomain({
    onConfigChanged: (area) => network?.configChanged(area),
    userData: o.userData,
    homeDir: o.homeDir,
    platform: o.platform,
    instance: o.names.instance,
    identityMachineId: () => machineId,
    identityAdapters: o.identityAdapters?.(claudeHookFeed),
    e2e: o.e2e,
    env: o.env,
    runtime,
    launch: {
      whenLaunchReady: (needsIdentityHooks) => m().launch.whenLaunchReady(needsIdentityHooks),
      prepareNativeLaunch: (sessionId, def, spec) =>
        m().launch.prepareNativeLaunch(sessionId, def, spec),
      prepareLaunch: (sessionId, def, spec, ids) =>
        m().launch.prepareLaunch(sessionId, def, spec, ids),
      async onSessionDeleted(sessionId) {
        await m().launch.onSessionDeleted(sessionId);
        sizeOwner.forget(sessionId);
        for (const sessions of appViews.values()) sessions.delete(sessionId);
        runtime.forgetSession(sessionId);
        attention.forgetSession(sessionId);
      },
    },
    drafts: { noteHostInput: (sessionId, data) => m().draft.noteHostInput(sessionId, data) },
    observed: {
      record: (sessionId, cli, entry) => m().recordObserved(sessionId, cli, entry),
    },
    createCodexWatch: createCodexRolloutWatch,
    scrollback,
    attention,
    typing: rt.typing,
    emit,
    projectDeleted: (id) => network?.localChanged(id),
    spaceRuleChanges,
    placementRefusal: (
      sessionId,
      spaceId,
      confirmed,
    ): import('../src/protocol').ProjectMoveRefusal | null => {
      let gains: import('../src/protocol').MoveAccessGain[] = [];
      if (spaceId !== null) {
        const guest = network?.projectMoveRefusal(sessionId, spaceId, []);
        if (guest?.reason === 'links-unavailable') return guest;
        // The domain already checked that the moving session exists.
        if (guest?.reason === 'unknown-session')
          return { reason: 'links-unavailable', message: LINKS_MOVE_UNAVAILABLE_MESSAGE };
        if (guest?.reason === 'needs_confirmation') gains = guest.gains;
        if (!network) {
          try {
            fs.statSync(path.join(networkDir, 'guest-links.json'));
            return { reason: 'links-unavailable', message: LINKS_MOVE_UNAVAILABLE_MESSAGE };
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
              return { reason: 'links-unavailable', message: LINKS_MOVE_UNAVAILABLE_MESSAGE };
          }
        }
      }
      const from =
        sessionId === null
          ? null
          : (domain.snapshot().sessions.find((session) => session.id === sessionId)?.projectId ??
            null);
      const rules = spaceRuleChanges(from, spaceId);
      if (rules === null)
        return { reason: 'links-unavailable', message: 'Space rules are unavailable' };
      if (
        !samePlacementKeys(
          gains.map((gain) => gain.linkId),
          confirmed.guests,
        ) ||
        !samePlacementKeys(
          rules.map((rule) => rule.key),
          confirmed.rules,
        )
      ) {
        return { reason: 'needs_confirmation', gains, rules };
      }
      return null;
    },
    stopping: o.stopping,
    installState: (cli) => m().installState(cli),
    detectShells: o.detectShells ?? detectShells,
    detectClis: o.detectClis ?? (() => detectAgentClis(hostCliScanEnv())),
    resolveCommand: resolve,
    lastSizeOf: (id) => runtime.lastSizeOf(id),
    closeWhenDone: (id) => m().closeWhenDone(id),
    log,
  });

  /**
   * The human input path shared by C2 `term.input` (a generation the app read) and network drive
   * (`null`: the live generation, since a remote typist has no generation to quote).
   */
  const applyHumanInput = (sessionId: string, data: string, generation: number | null): boolean => {
    const current = generation ?? runtime.get(sessionId)?.generation;
    // No live terminal: nothing to write to, and a missing generation must not match one.
    if (current === undefined) return false;
    const delivered = m().termInput({ sessionId, generation: current, data });
    // see spec R4: a real keystroke that reached the program, not a terminal's own reply.
    if (delivered && isCountedInput(data)) domain.humanInput(sessionId);
    return delivered;
  };

  /** C2 `sessions.create` then `sessions.start`, the same domain handlers the app's open runs. */
  const createAndStart = async (params: Record<string, unknown>): Promise<string> => {
    const created = await domain.handle({ id: 0, method: 'sessions.create', params });
    if (!created || !('result' in created))
      throw new RpcFault('refused', 'could not create the session');
    const result =
      created.result as import('../src/contracts/server-protocol').ServerMethods['sessions.create']['result'];
    if (result.refusal) {
      if (result.refusal.reason === 'links-unavailable')
        throw new RpcFault('unavailable', result.refusal.message);
      throw new RpcFault('needs_confirmation', 'Confirm the change in space access first');
    }
    const { sessionId } = result;
    // A start that refused or failed still leaves the session in its pane, as an app open does.
    const started = await domain.handle({ id: 0, method: 'sessions.start', params: { sessionId } });
    if (!started || 'error' in started) log.warn('drive', 'session created but did not start');
    return sessionId;
  };
  const openSession = (agentId: string, folder: string): Promise<string> =>
    createAndStart({ agentId, home: folder });
  /** A command session the app opens the same way (sessions.create with a command). */
  const openCommandSession = (command: SessionCommand, folder: string): Promise<string> =>
    createAndStart({ agentId: COMMAND_AGENT_ID, home: folder, command });

  /** C2 `sessions.remove`, the server-local close that kills or retires the terminal. */
  const closeSession = async (sessionId: string): Promise<void> => {
    const answer = await domain.handle({ id: 0, method: 'sessions.remove', params: { sessionId } });
    if (answer && 'error' in answer) throw answer.error;
  };

  // Only e2e reads the stand-in's argv; see readE2eSshArgsPrefix.
  const sshArgs = readE2eSshArgsPrefix(o.env.CONDUIT_E2E_SSH_ARGS_PREFIX, o.e2e);
  if (sshArgs.kind === 'invalid') {
    log.warn('network', 'CONDUIT_E2E_SSH_ARGS_PREFIX is not a JSON string array; ignored', {});
  }
  // The request service lives in the MCP host, which is composed after the network: the ports reach
  // it through `mcp`, and mirror changes are bridged to the network once the host exists.
  const mirrorListeners = new Set<() => void>();
  const policyListeners = new Set<() => void>();
  function configHost(): ServerMcp {
    if (!mcp) throw new RpcFault('unavailable', 'Configuration service is starting');
    return mcp;
  }
  network =
    loaded.kind === 'newer'
      ? null
      : createNetwork({
          sshArgsPrefix: sshArgs.kind === 'prefix' ? sshArgs.argv : undefined,
          // Only e2e may force the push path; see the net-ssh-bootstrap scenario.
          bootstrap: {
            ...o.selfRuntime,
            noDownload: noDownloadOf(o),
          },
          dir: networkDir,
          userData: o.userData,
          appVersion: o.appVersion,
          instance: o.names.instance,
          linkEndpoint: o.names.linkEndpoint,
          linkSocketDir: o.names.linkSocketDir,
          secret: o.secret,
          identity: loaded.identity,
          spaces: domain.spaces,
          settings: () => domain.settings(),
          // A peer reads a session's own folders only (fs-serve.ts), never an arbitrary path.
          sessionRoots: (sessionId) => {
            const s = domain.sessions.list().find((x) => x.id === sessionId);
            return s === undefined ? null : [s.home, ...s.roots];
          },
          emit: (state) => o.emit('network.changed', state),
          emitAttention: (event) => o.emit('remote.attention', event),
          emitConfigChanged: (event) => o.emit('remote.configChanged', event),
          config: {
            ...domain.config,
            files: createConfigFiles(o.userData),
            reloadAgents: () => domain.reloadAgents(),
            setup: {
              status: () => configHost().setup.status(null),
              plan: (request) => configHost().setup.plan(request),
              apply: (id) => configHost().setup.apply(id),
            },
            rules: {
              view: () => {
                const state = mcp?.configPort().sessionRules();
                if (!state) return null;
                return {
                  op: 'sessionRules',
                  ...state,
                  spaces: domain
                    .snapshot()
                    .stores.projects.map(({ id, name }) => ({ projectId: id, name })),
                  controllers: network?.configControllers() ?? [],
                };
              },
              review: (sessionId, assignment, rev) =>
                configHost().configPort().reviewSessionRule(sessionId, assignment, rev),
              saveAssignment: (point, assignment, rev, review) =>
                configHost().configPort().saveSessionRule(point, assignment, rev, review),
            },
            activity: (query) => configHost().configPort().activity(query),
          },
          emitTo: o.emitTo,
          sizeOwner: {
            ...sizeOwner,
            viewing(sessionId, viewer, initialSize) {
              sizeOwner.viewing(sessionId, viewer);
              if (initialSize && !runtime.lastSizeOf(sessionId) && !sizeOwner.ownerOf(sessionId))
                sizeOwner.report(sessionId, viewer, { size: initialSize, claim: true });
            },
          },
          observe: (sessionId, events) => runtime.observe(sessionId, events),
          log: {
            debug: (msg, data) => log.debug('network', msg, data),
            info: (msg, data) => log.info('network', msg, data),
            warn: (msg, data) => log.warn('network', msg, data),
            error: (msg, data) => log.error('network', msg, data),
          },
          drive: {
            applyHumanInput: (sessionId, data) => applyHumanInput(sessionId, data, null),
            reportSize: (sessionId, viewer, report) =>
              sizeOwner.report(sessionId, { kind: 'link', ...viewer }, report),
            liveSession: (sessionId) => runtime.get(sessionId)?.state === 'live',
            agentExists: (agentId) =>
              domain.snapshot().stores.agents.some((agent) => agent.id === agentId),
            isDirectory: async (absolutePath) =>
              (await fsPromises.stat(absolutePath).catch(() => null))?.isDirectory() === true,
            openSession,
            closeSession,
          },
          openCommandSession,
          requestPorts: {
            b: {
              mirrorOf: () => mcp?.networkPort().mirrorOf() ?? [],
              hasEnded: () => mcp?.networkPort().requestsHasEnded() ?? false,
              onMirrorChange: (fn) => {
                mirrorListeners.add(fn);
                return () => {
                  mirrorListeners.delete(fn);
                };
              },
              // An owner's answer lands on the host's applyRemoteAnswer. Until the host is up there is
              // nothing to apply it to, so it is refused, never taken silently.
              applyRemoteAnswer: async (requestId, answer, answerId, machineId, minor) => {
                const port = mcp?.networkPort();
                if (port === undefined) {
                  return {
                    ok: false,
                    error: {
                      code: 'refused',
                      message: 'this machine is not ready to take remote answers',
                      retryable: false,
                    },
                  };
                }
                const res = await port.applyRemoteAnswer(
                  requestId,
                  answer,
                  answerId,
                  machineId,
                  minor,
                );
                if (res.ok) return { ok: true };
                return {
                  ok: false,
                  error: { code: res.reason, message: res.message, retryable: false },
                };
              },
            },
            a: {
              apply: (machineId, seq, requests, machineName, minor) => {
                mcp
                  ?.networkPort()
                  .remoteRequests()
                  .apply(machineId, seq, requests, machineName, minor);
              },
              setLinkState: (machineId, state) =>
                mcp?.networkPort().remoteRequests().setLinkState(machineId, state),
            },
          },
          // B's rules reach the link through the host's policy service; until the host is up there
          // are none to send, and a push or revoke is refused rather than taken silently (CON-46).
          policyPorts: {
            b: {
              policyDoc: () => mcp?.networkPort().policyDoc() ?? null,
              onPolicyDocChange: (fn) => {
                policyListeners.add(fn);
                return () => {
                  policyListeners.delete(fn);
                };
              },
              applyRemotePolicy: (baseRev, doc, senderSupportsNative) => {
                const port = mcp?.networkPort();
                if (port === undefined)
                  return {
                    ok: false,
                    code: 'policy_unavailable',
                    message: 'this machine is not ready to take remote policy',
                  };
                return port.applyRemotePolicy(baseRev, doc, senderSupportsNative);
              },
              revokeRemoteGrant: (grantId) => {
                const port = mcp?.networkPort();
                if (port === undefined)
                  return {
                    ok: false,
                    code: 'policy_unavailable',
                    message: 'this machine is not ready to take remote policy',
                  };
                return port.revokeRemoteGrant(grantId);
              },
            },
            a: () => mcp?.networkPort().remotePolicySink() ?? null,
          },
          monitor: {
            sessions: () => monitorSessions(),
            spaceIds: domain.projectIds,
            requests: () => mcp?.networkPort().requestsSummary() ?? [],
            youUnread: () => mcp?.networkPort().youUnread() ?? 0,
            ownerPresence: () => mcp?.networkPort().ownerPresence() ?? 'here',
            agents: () =>
              domain.snapshot().stores.agents.map((a) => ({ id: a.id, label: a.label })),
          },
        });

  /** Local sessions with a handle, joined with their attention facts, as a peer sees them. */
  const monitorSessions = () =>
    monitorRows(
      withStatus(domain.snapshot().sessions),
      mcp?.networkPort().localDirectory() ?? [],
      domain.spaces.sharedOf,
    );

  const agentRuntime = agentRuntimePaths(o.userData);
  const runtimeReady = refreshAgentRuntime({
    // Packaged: the install's resources folder (beside the shim the app passes as previous);
    // dev: the shim's own folder in the repo.
    sourceDir: path.dirname(o.previousShims?.[0]?.shimPath ?? o.shim.shimPath),
    paths: agentRuntime,
    execPath: o.shim.execPath,
    fs: {
      read: (p) => {
        try {
          return readFileSync(p);
        } catch {
          return null;
        }
      },
      writeAtomic: (p, d) => atomicWriteFileSync(p, d),
      mkdir: (p) => mkdirSync(p, { recursive: true }),
    },
    warn: (msg, data) => log.warn('conduit-mcp', msg, data),
  });

  const library = createLibraryServer({
    userData: o.userData,
    home: o.homeDir,
    roleOf: createLibraryRoleResolver(
      () => mcp,
      (machineId) => network?.trustOf(machineId) ?? null,
    ),
    now: Date.now,
    watchDir,
    record: ({ principal, op, target, outcome, reason }) => {
      const separator = principal.lastIndexOf('@');
      m().recordNote({
        action: `library.${op}`,
        machineId: principal.slice(separator + 1),
        handle: stripUnprintable(principal.slice(0, separator)),
        target,
        outcome:
          outcome === 'answered'
            ? 'ok'
            : reason || outcome === 'rate_limited'
              ? 'refused'
              : 'error',
        summary: reason ? `${outcome}: ${reason}` : outcome,
      });
    },
  });
  const offLibrary = library.onChange(() => emit('library.changed', library.ui()));
  network?.setLibrary(library);
  const link = network?.libraryLink;
  const libraryPort: LibraryPort = {
    async call(caller, op, args, signal) {
      if (link?.controller()) {
        if (!record(args))
          return {
            ok: false,
            error: { code: 'invalid_args', message: 'Expected Library arguments' },
          };
        const result = await link.forward(caller, op, args, signal);
        if (!result.ok) return result;
        if (!hasLibraryResultShape(op, result.value))
          return {
            ok: false,
            error: {
              code: 'unreachable',
              message: 'The Library controller returned an invalid result.',
            },
          };
        return { ok: true, value: result.value };
      }

      const local = { ...caller, machine: 'local' };
      switch (op) {
        case 'browse': {
          const parsed = parseBrowseArgs(args);
          return parsed.ok ? library.browse(local, parsed.value) : parsed;
        }
        case 'search': {
          const parsed = parseSearchArgs(args);
          return parsed.ok ? library.search(local, parsed.value) : parsed;
        }
        case 'read': {
          const parsed = parseReadArgs(args);
          return parsed.ok ? library.read(local, parsed.value) : parsed;
        }
      }
    },
    async indexText(caller, signal) {
      if (!link?.controller()) return library.indexText({ ...caller, machine: 'local' });
      const result = await link.forward(caller, 'index', {}, signal);
      return result.ok && typeof result.value.text === 'string'
        ? result.value.text
        : INDEX_FALLBACK;
    },
    sessionGone(sessionId) {
      if (!link?.controller()) library.sessionGone({ machine: 'local', sessionId });
    },
  };

  mcp = createMcp({
    library: libraryPort,
    onConfigRulesChange: () => network?.configChanged('sessionRules'),
    machineId,
    network: network?.port(),
    sessions: domain.sessions,
    domain: domain.domain,
    attention,
    typing: rt.typing,
    screens: rt.screens,
    runtime,
    emit,
    emitTo: o.emitTo,
    dir: path.join(o.userData, 'conduit-mcp'),
    endpointPath: o.names.mcpEndpoint,
    shim: o.shim,
    hookClientPath: runtimeReady ? agentRuntime.hook : null,
    hookLauncher: runtimeReady && hostPlatform !== 'win32' ? agentRuntime.launcher : undefined,
    guidePath: runtimeReady ? agentRuntime.guide : undefined,
    machineLabel: () => domain.settings().networkSelfName || hostname(),
    gitBashPath: () => (hostPlatform === 'win32' ? gitBashPath() : undefined),
    onHook: (sessionId, post, ids) => {
      claudeHookFeed.post(ids, post);
      if (post.event !== 'SessionStart') domain.hookPost(sessionId, post);
    },
    homeDir: o.homeDir,
    platform: hostPlatform,
    e2e: o.e2e,
    // v0.51's e2e seam; the app's env reaches the server through its supervisor start.
    ...(o.host || (o.e2e && o.env.CONDUIT_E2E_DETECT_GRACE_MS)
      ? {
          host: {
            ...o.host,
            ...(o.e2e && o.env.CONDUIT_E2E_DETECT_GRACE_MS
              ? { detectGraceMs: Number(o.env.CONDUIT_E2E_DETECT_GRACE_MS) }
              : {}),
          },
        }
      : {}),
    log,
    install: {
      env: o.env,
      userDataDir: o.userData,
      onPath: (cli) => CLI_BINARIES[cli].some((b) => resolve(b) !== undefined),
      // Any folder of an open session, never an arbitrary path (as main.ts today).
      knownHome: (p) => {
        const k = folderKey(p);
        for (const s of domain.sessions.list()) {
          const hit = [s.home, ...s.roots].find((f) => folderKey(f) === k);
          if (hit !== undefined) return hit;
        }
        return null;
      },
    },
  });
  const server = mcp;
  network?.setMcp(server.networkPort());
  server.networkPort().onRequestsMirrorChange(() => {
    for (const fn of mirrorListeners) fn();
  });
  server.networkPort().onPolicyDocChange(() => {
    for (const fn of policyListeners) fn();
  });
  network?.setAuditTap(activityAuditSink(server.recordNote));
  network?.onRevoked((machineId) => server.peerRevoked(machineId));

  const offChange = attention.onChange(() => {
    invalidateSessions();
    network?.monitorChanged();
  });
  const offEdge = attention.onEdge((edge) => emit('attention.edge', edge));
  let started = false;
  // Startup's own health is the start() verdict; forwarding reconcile's publish would report
  // `ready` before the MCP endpoint listens (F1.4.6).
  const offHealth = runtime.onHealth((h) => {
    if (started) o.onHealth(h);
  });

  let adoptedOnce = false;
  let mcpStarted = false;
  let installStarted = false;
  const core: ShellCore = {
    async start() {
      if (o.names.hcEndpointError) {
        log.warn('hc', o.names.hcEndpointError);
        return { state: 'unavailable', reason: o.names.hcEndpointError, logPath: o.logPath };
      }
      if (!installStarted) {
        if (o.packaged && !o.e2e) {
          const gateMigrated = domain.settings().mcpGateMigrated;
          const result = server.installStartup({ previous: o.previousShims ?? [], gateMigrated });
          if (result.gateMigrated !== gateMigrated)
            await domain.handle({
              id: 0,
              method: 'serverSettings.patch',
              params: { patch: { mcpGateMigrated: result.gateMigrated } },
            });
        }
        if (!o.e2e) server.setup.refresh();
        installStarted = true;
      }
      if (!adoptedOnce) {
        try {
          await runtime.subscribe();
        } catch (error) {
          if (error instanceof HcDisconnectedError)
            await o
              .startCore()
              .catch((e: unknown) => log.warn('hc', `core start failed: ${String(e)}`));
          throw error;
        }
        let adopted: AdoptedTerminal[] = [];
        try {
          adopted = await runtime.reconcile();
        } catch (error) {
          // Cold starts wait on the first adopted() with no timeout, so a failed reconcile still ends it.
          log.error('runtime', `reconcile failed: ${String(error)}`);
        }
        domain.adopted(adopted);
        server.resumeAdopted(adopted);
        adoptedOnce = true;
      }
      if (!mcpStarted) {
        // See docs/specs/archive/2026-11-01-three-process-architecture.md F1.4.5-6.
        await server.start();
        mcpStarted = true;
        await network?.start();
      }
      started = true;
      return runtime.health();
    },
    beginStopping: (mode) => runtime.beginStopping(mode),
    killSessions: () => runtime.killSessions(),
    async persist() {
      runtime.detachStreams();
      await domain.persist();
      await scrollback.flushPending();
    },
    async idleState() {
      const rows = server.tokens.rows();
      return {
        liveTerminals: await runtime.liveTerminals(),
        pendingTimers: domain.pendingTimers(),
        busyTokens:
          rows.state === 'unreadable' ||
          (rows.state === 'loaded' &&
            rows.rows.some((r) => r.state === 'reserved' || r.state === 'unconfirmed')),
      };
    },
    snapshot() {
      const snap = domain.snapshot();
      return {
        ...snap,
        sessions: withStatus(snap.sessions),
        mcp: server.uiState(),
        pendingAsks: server.pendingAsks(),
      };
    },
  };

  /** domain.handle ?? MCP and the term/ui notifications ?? method_not_found (compose's fallthrough). */
  const dispatch: RpcHandler = (request, peer) => {
    const owned = domain.handle(request);
    if (owned) return owned;
    if (
      request.method.startsWith('pairing.') ||
      request.method.startsWith('link.') ||
      request.method.startsWith('shares.') ||
      request.method.startsWith('remote.') ||
      request.method.startsWith('machines.')
    ) {
      if (!network)
        throw new RpcFault(
          'unavailable',
          'Linked machines are off: identity.json is from a newer build',
        );
      const answer = network.handle(request.method, request.params, peer);
      if (answer) return answer.then((result) => ({ result }));
    }
    const p = paramsOf(request.params);
    switch (request.method) {
      case 'library.get':
        return { result: library.ui() };
      case 'library.save': {
        const next = p.next;
        if (!isLibraryConfig(next)) throw new RpcFault('invalid', 'Expected Library config');
        return { result: library.save(next) };
      }
      case 'library.checkSource':
        return library.checkSource(str(p, 'absPath')).then((result) => ({ result }));
      case 'library.preview': {
        const rel = p.rel;
        if (typeof rel !== 'string') throw new RpcFault('invalid', 'Expected rel');
        return library
          .preview(str(p, 'collectionId'), str(p, 'sourceId'), rel)
          .then((result) => ({ result }));
      }
      case 'term.input': {
        const data = p.data;
        if (typeof data !== 'string') throw new RpcFault('invalid', 'Expected data');
        const sessionId = str(p, 'sessionId');
        applyHumanInput(sessionId, data, int(p, 'generation'));
        return { result: {} };
      }
      case 'term.resize': {
        const sessionId = str(p, 'sessionId');
        const size = { cols: int(p, 'cols'), rows: int(p, 'rows') };
        if (p.claim !== undefined && typeof p.claim !== 'boolean')
          throw new RpcFault('invalid', 'Expected claim');
        viewOnApp(peer, sessionId);
        sizeOwner.report(sessionId, appViewer, { size, claim: p.claim === true });
        return { result: {} };
      }
      case 'term.facts': {
        if (!isFacts(p.facts)) throw new RpcFault('invalid', 'Expected facts');
        const sessionId = str(p, 'sessionId');
        runtime.facts(sessionId, p.facts);
        if (viewOnApp(peer, sessionId)) {
          const size = currentSize(sessionId);
          if (size)
            o.emitTo(peer, 'term.size', {
              sessionId,
              size,
              owner: appOwner(sizeOwner.ownerOf(sessionId)),
            });
        }
        return { result: {} };
      }
      case 'ui.presence': {
        const windows = p.windows;
        if (!Array.isArray(windows) || !windows.every(isWindow))
          throw new RpcFault('invalid', 'Expected windows');
        domain.presence(windows);
        server.presence(peer, windows);
        return { result: {} };
      }
      case 'mcp.fromRenderer': {
        const message = p.message;
        if (!isMcpMessage(message)) throw new RpcFault('invalid', 'Expected an mcp message');
        if (
          message.type === 'mcp:compose' &&
          Object.keys(message).some((key) => !COMPOSE_FIELDS.has(key))
        )
          throw new RpcFault('invalid', 'Expected attachment bytes');
        const pickedAttachments =
          p.pickedAttachments === undefined
            ? undefined
            : decodePickedAttachments(p.pickedAttachments);
        if (
          pickedAttachments === null ||
          (pickedAttachments !== undefined && message.type !== 'mcp:compose')
        )
          throw new RpcFault('invalid', 'Expected bounded attachment bytes');
        return server
          .fromRenderer(peer, { windowId: int(p, 'windowId'), message, pickedAttachments })
          .then((result) => ({ result }));
      }
      case 'mcp.installStatus': {
        const projectPath = p.projectPath;
        if (projectPath !== null && typeof projectPath !== 'string')
          throw new RpcFault('invalid', 'Expected projectPath');
        return { result: server.installStatus(projectPath) };
      }
      case 'mcp.setupStatus':
        return { result: server.setup.status(null) };
      case 'mcp.setupPlan':
        return { result: server.setup.plan(p.request) };
      case 'mcp.setupApply': {
        const result = server.setup.apply(p.id);
        network?.configChanged('setup');
        return { result };
      }
      case 'mcp.installAct': {
        const result = server.installAct(p.request);
        if (result.ok) network?.configChanged('setup');
        return { result };
      }
      default:
        throw new RpcProtocolFault(-32601, 'Method not found');
    }
  };

  let closing: Promise<void> | undefined;
  return {
    core,
    dispatch,
    runtime,
    domain,
    mcp: server,
    attention,
    scrollback,
    applyHumanInput,
    openSession,
    closeSession,
    connected: () => domain.reloadAgents(),
    disconnected: (peer: object) => {
      const sessions = appViews.get(peer);
      appViews.delete(peer);
      for (const id of sessions ?? []) {
        if (![...appViews.values()].some((views) => views.has(id))) sizeOwner.left(id, appViewer);
      }
      network?.disconnected(peer);
      server.appDisconnected(peer);
    },
    /** Idempotent: both the stop paths and the exit handler reach it. */
    close(): Promise<void> {
      closing ??= (async () => {
        clearTimeout(resendTimer);
        sizeOwner.stop();
        offChange();
        offEdge();
        offHealth();
        try {
          await network?.stop();
        } catch (error) {
          log.error('network', `stop failed: ${String(error)}`);
        }
        try {
          await server.stop();
        } catch (error) {
          log.error('mcp', `stop failed: ${String(error)}`);
        }
        offLibrary();
        library.stop();
        await domain.dispose();
        attention.dispose();
        await runtime.close();
      })();
      return closing;
    },
  };
}

export type Services = ReturnType<typeof createServices>;
