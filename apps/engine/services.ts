import { randomUUID } from 'node:crypto';
import fs, { mkdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { cloudTrace } from '@conduit/node-support/trace';
import { watchDir } from '@conduit/node-support/watch-dir';
import {
  TERMINAL_INPUT_CHARS,
  type TerminalSubmitStatus,
} from '@conduit/protocol/network/channel-messages';
import { noteStoppedAll } from '@conduit/runtime/lifecycle/stopped-all';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { attentionClass, silencesRunEnd } from '@conduit/workspace/attention';
import { cloudOrigin } from '@conduit/workspace/cloud-origin';
import { adapterFor } from '@conduit/workspace/conduit-mcp/adapters';
import { decodePickedAttachments } from '@conduit/workspace/conduit-mcp/attachments';
import { isCountedInput } from '@conduit/workspace/conduit-mcp/draft-input';
import { CLI_BINARIES } from '@conduit/workspace/conduit-mcp/install-types';
import type { RequestView } from '@conduit/workspace/conduit-mcp/request-types';
import type { AgentIdentityAdapter } from '@conduit/workspace/contracts/agent-identity';
import { isMarkType } from '@conduit/workspace/contracts/attention';
import type { DisplayFacts } from '@conduit/workspace/contracts/frames';
import type { HcClient } from '@conduit/workspace/contracts/hc';
import {
  type BrowseResult,
  type LibraryCaller,
  type LibraryOp,
  type LibraryPort,
  parseBrowseArgs,
  parseReadArgs,
  parseSearchArgs,
  type ReadResult,
  type RoleId,
  type SearchResult,
} from '@conduit/workspace/contracts/library';
import type { LocalNetworkState } from '@conduit/workspace/contracts/local-network';
import type { ConfigArea } from '@conduit/workspace/contracts/machine-config';
import type {
  PendingAsk,
  RuntimeHealth,
  ServerEvents,
  ServerMethods,
  SessionView,
  WindowPresence,
} from '@conduit/workspace/contracts/server-protocol';
import { TIMER_SETTLE_ON_STOP_MS } from '@conduit/workspace/contracts/server-protocol';
import type { InstanceNames } from '@conduit/workspace/contracts/session-identity';
import type { ControlCommand } from '@conduit/workspace/contracts/terminal-control';
import {
  type AdoptedTerminal,
  SERVER_REATTACH_HISTORY_LINES,
} from '@conduit/workspace/contracts/terminal-runtime';
import type { SizeOwnerState, SizeViewer } from '@conduit/workspace/contracts/terminal-size';
import { folderKey } from '@conduit/workspace/folder-key';
import { HcDisconnectedError } from '@conduit/workspace/hc-client';
import { preferredShellId } from '@conduit/workspace/launchers';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import { formatAddress, stripUnprintable } from '@conduit/workspace/network/addresses';
import { protectProfile } from '@conduit/workspace/network/fs-deny';
import { COMMAND_AGENT_ID } from '@conduit/workspace/session-command';
import type { SessionParent } from '@conduit/workspace/session-parent';
import type { AgentDefinition, Project, SessionCommand } from '@conduit/workspace/types';
import { currentWindowsPty } from '@conduit/workspace/windows-pty-info';
import { createAgentPrograms } from './agents/agent-programs';
import { programOutput } from './agents/program-output';
import { createSetupShell } from './agents/setup-shell';
import { createReleaseOffer } from './cli/release-offer';
import { startsWithComputer } from './cli/service';
import { createUpdate, failedUpdate, liteUpdate } from './cli/update';
import type { SessionReader } from './compose/module';
import type { McpRendererMessage } from './conduit-mcp/host';
import { agentCliOfLine } from './conduit-mcp/typed-command';
import type {
  ServerAttentionSnapshot,
  ServerEventSink,
  TokenStorePort,
} from './contracts/server-ports';
import { createDomain, type DomainLog } from './domain';
import { createClaudeHookFeed } from './domain/agent-identity';
import { createCodexRolloutWatch } from './domain/codex-rollout-watch';
import { createConfigFiles } from './domain/config-files';
import { finishLibraryRemovals, removeLibraryCopies } from './library/compose';
import { isLibraryConfig } from './library/config-store';
import { createLibraryServer } from './library/service';
import type { ShellCore } from './lifecycle/shell';
import { type AppEventSink, createMcp, type McpServerDeps, type ServerMcp } from './mcp';
import { activityAuditSink } from './mcp/activity-audit-sink';
import { agentRuntimePaths, refreshAgentRuntime } from './mcp/hook-client-file';
import type { PreviousShim } from './mcp/install';
import { clearDisabledIdentity, createNetworkIdentity } from './network/identity/module';
import { createRemovalWarning } from './network/identity/removal-warning';
import { RemovalStorageError } from './network/identity/removals';
import { migrateLinks } from './network/link-migration';
import { loadIdentity, readOnlyMachineId } from './network/pairing/identity';
import { openReplaceableDatabase } from './network/private-storage';
import { createAndStart } from './network/remote-operations/agent-serve';
import { createDesktopStartup } from './network/session/desktop-startup';
import { createDesktopUpdate } from './network/session/desktop-update';
import { createEngineLibrary, remainingLibraryData } from './network/session/engine-library';
import { createLaunchService, senderOf } from './network/session/launch';
import { clearNetworkLetters, createSessionLifecycle } from './network/session/lifecycle';
import { createMachineMeter } from './network/session/machine-meter';
import { createMachineSettings } from './network/session/machine-settings';
import { withStarts } from './network/session/remote-starts';
import { askedSessions, rowAsks, waitingQuestions } from './network/session/waiting-questions';
import { parentAddress, startForAgent, terminalFolder } from './network/tasks/agent-starts';
import { same } from './network/tasks/chain';
import { callAgentTool, signedInNetwork } from './network/tasks/network-port';
import { createRuntimeServices } from './runtime';
import { createSizeArbiter } from './runtime/size-owner';
import { inSpace } from './sessions/in-space';
import type { ParentChange } from './sessions/parent-moves';
import { parentNotices } from './sessions/parent-notices';
import {
  detectAgentClis,
  detectShells,
  gitBashPath,
  hostCliScanEnv,
  resolveCommand,
} from './sessions/shells';
import { type RpcAnswer, RpcFault, type RpcHandler, RpcProtocolFault } from './transport/pipe';
import type { ConfigDeps } from './workbench/config/config-service';
import { createTrash, systemTrashIo, tellSlowTrash } from './workbench/files/trash';
import { createWorkbenchModule, type WorkbenchModule } from './workbench/module';

/** C2 `sessions.changed` is coalesced to at most one per this (server-protocol.ts). */
const STATUS_RESEND_MS = 150;

export function createLibraryRoleResolver(
  mcpOf: () => Pick<ServerMcp, 'libraryRoleOf'> | undefined,
): (caller: LibraryCaller) => RoleId | null {
  return (caller) =>
    caller.machine === 'local' ? (mcpOf()?.libraryRoleOf(caller.sessionId) ?? null) : null;
}

export interface ServicesOptions {
  liteOffer?: Parameters<typeof liteUpdate>[0];
  form?: 'full' | 'lite';
  identityAdapters?: (
    claudeHookFeed: ReturnType<typeof createClaudeHookFeed>,
  ) => readonly AgentIdentityAdapter[];
  userData: string;
  names: InstanceNames;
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
  /** The folder of this server's own bundle. */
  serverDir: string;
  emit: ServerEventSink;
  /** True once the event has left, false when that connection will not get it. */
  emitTo: (...event: Parameters<AppEventSink>) => Promise<boolean>;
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
function _hasLibraryResultShape(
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

const isControlCommand = (c: unknown): c is ControlCommand => {
  if (!c || typeof c !== 'object' || !('t' in c)) return false;
  if (c.t === 'take' || c.t === 'release') return true;
  return (
    c.t === 'answer' &&
    'person' in c &&
    typeof c.person === 'string' &&
    'allow' in c &&
    typeof c.allow === 'boolean'
  );
};
/** The host switches on the type and coerces each field; only the tunnel's shape is checked here. */
const isMcpMessage = (m: unknown): m is McpRendererMessage =>
  record(m) && typeof m.type === 'string' && (m.type.startsWith('mcp:') || isMarkType(m.type));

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
  function stateOf(id: string) {
    if (runtime.get(id)?.state !== 'live')
      return domain.sessions.get(id)?.status === 'running' ? 'starting' : 'ended';
    const activity = statusOf(id);
    // Only what needs the person: a ring or a finished run is news, which no other machine counts.
    const reason = activity.attentionReason;
    if (waiting.has(id) || (reason && attentionClass({ kind: 'agent', state: reason }) === 'needs'))
      return 'needs_you';
    return activity.busy ? 'working' : 'idle';
  }
  /** `linkId` names a person. The field keeps its name: older Desktops read it. */
  const gainOf = ({ id, name }: { id: string; name: string }) => ({ linkId: id, name });
  const withheldFrom = ({ id, projectId }: SessionView) => {
    const people = projectId ? (sessionsRelay?.withheld(id, projectId) ?? []) : [];
    return people.length > 0 ? { withheld: people.map(gainOf) } : {};
  };
  const waitsIn = ({ projectId }: SessionView) => {
    const project = domain.snapshot().stores.projects.find(({ id }) => id === projectId);
    const space = project && sessionsRelay?.spaceOf(project.id);
    return space
      ? { waitsIn: { space, name: project.name, reached: !!sessionsRelay?.reached() } }
      : {};
  };
  const withStatus = (sessions: SessionView[]): SessionView[] =>
    sessions.map((session) => {
      const { statusText, blockedStatusText, finishedMessage, ...flags } = statusOf(session.id);
      const { rulesFrom, ...shown } = session;
      const rules =
        rulesFrom === undefined ? null : spaceRuleChanges(rulesFrom, session.projectId ?? null);
      const waiting = {
        ...withheldFrom(session),
        ...(rules?.length ? { withheldRules: rules } : {}),
      };
      return {
        ...shown,
        ...flags,
        ...waiting,
        ...(Object.keys(waiting).length > 0 ? waitsIn(session) : {}),
        runtime: { ...session.runtime, statusText, blockedStatusText, finishedMessage },
      };
    });
  let resendTimer: ReturnType<typeof setTimeout> | undefined;
  const invalidateSessions = () => {
    if (resendTimer) return;
    resendTimer = setTimeout(() => {
      resendTimer = undefined;
      o.emit('sessions.changed', { sessions: withStatus(domain.snapshot().sessions) });
      workbench?.sessionsChanged();
    }, STATUS_RESEND_MS);
  };
  // Built after the domain (it reads settings) but referenced by emit, which runs earlier.
  let sessionsRelay: ReturnType<typeof createSessionLifecycle> | undefined;
  let started = false;
  const networkMachine = () => sessionsRelay?.machine() ?? null;
  /** An agent as the directory last had it. */
  const listed = ({ machine, session }: SessionParent) =>
    sessionsRelay
      ?.agents()
      ?.directory()
      ?.sessions.find((s) => s.machine === machine && s.session === session);
  async function tellMove(change: ParentChange) {
    const network = sessionsRelay?.agents();
    const here = networkMachine();
    const name = (agent: SessionParent, reader: string | null) => {
      const at = agent.machine ?? here;
      if (agent.machine === reader || !at)
        return (
          (agent.machine === null && domain.sessions.get(agent.session)?.mcpHandle) || agent.session
        );
      return formatAddress(agent.session, at);
    };
    await Promise.all(
      parentNotices(change, name).map(async ({ to, text }) => {
        if (to.machine === null) return m().tell(to.session, text);
        if (!network || !here) return;
        const from = { machine: here, session: change.session };
        const at = { machine: to.machine, session: to.session };
        const sent = await network.calls.message(from, at, text, randomUUID(), network.person);
        if (!sent.ok)
          log.warn('agents', 'An agent on another machine was not told about a move.', {
            reason: sent.error,
          });
      }),
    );
  }
  /** Without what its connection to the core does not know yet: then nothing waiting is decided. */
  function settleMoves() {
    if (started) domain.settleMoves();
  }
  function showUnconfirmed() {
    server.configPort().unconfirmedSends(domain.unconfirmedSends(), domain.settleUnconfirmed);
  }
  function agentsChanged() {
    sessionsRelay?.changed();
    invalidateSessions();
    settleMoves();
  }
  let workbench: WorkbenchModule | undefined;
  /** Sessions whose agent waits for an answer to a question of Conduit's own, and how many. */
  let waiting: ReadonlyMap<string, number> = new Map();
  let asked: ReadonlySet<string> = new Set();
  let asks: readonly PendingAsk[] = [];
  let requests: readonly RequestView[] = [];
  let remoteQuestions = 0;
  const questionCounts = () =>
    JSON.stringify([remoteQuestions, [...asked].sort(), ...[...waiting].sort()]);
  let reportedQuestions = questionCounts();
  function questionsChanged() {
    waiting = waitingQuestions(asks, requests);
    asked = askedSessions(asks, requests);
    const next = questionCounts();
    if (next === reportedQuestions) return;
    reportedQuestions = next;
    sessionsRelay?.asksChanged();
    settleMoves();
  }
  function asksChanged(pending: readonly PendingAsk[]) {
    asks = pending;
    questionsChanged();
    workbench?.asksChanged(pending);
  }
  const configChanged = (area: ConfigArea): void => {
    workbench?.configChanged(area);
  };
  const withSpaces = (projects: Project[]) =>
    projects.map((project): Project => {
      const space = sessionsRelay?.spaceOf(project.id);
      return space ? { ...project, space } : project;
    });
  const emit: ServerEventSink = (type, data) => {
    if (type === 'sessions.changed') {
      agentsChanged();
      configChanged('sessionRules');
      return;
    }
    if (type === 'data.changed' && 'store' in data && data.store === 'projects')
      o.emit('data.changed', { store: 'projects', value: withSpaces(data.value) });
    else o.emit(type, data);
    // Tool lists and waiting asks re-resolve against the new policy.
    if (type === 'serverSettings.changed') {
      scrollback.recordingChanged();
      mcp?.refresh();
      configChanged('settings');
    }
    if (type === 'data.changed' && 'store' in data) {
      if (data.store === 'agents' || data.store === 'projects') workbench?.sessionsChanged();
      if (data.store === 'launchers') configChanged('launchers');
      if (data.store === 'projects') {
        sessionsRelay?.projectsChanged();
        configChanged('sessionRules');
      }
    }
    if (type === 'ui.post' && 'message' in data && data.message.type === 'mcp:state') {
      workbench?.stateChanged();
      requests = data.message.state.requests.open;
      remoteQuestions = Math.min(data.message.state.remoteAsks?.length ?? 0, 1000);
      questionsChanged();
    }
    if (type === 'timers.changed') {
      workbench?.timersChanged();
      if (started) showUnconfirmed();
    }
    if (type === 'timers.fired')
      workbench?.timerFired({ type: 'timer:fired', ...data } as {
        type: 'timer:fired';
      } & ServerEvents['timers.fired']);
    if (type === 'approvals.changed' && 'pending' in data) asksChanged(data.pending);
    if (type === 'ui.post' && 'message' in data && data.message.type === 'mcp:askClosed')
      workbench?.askClosed(data.message);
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
    holder: {
      ended: (end) => log.error('runtime', 'Terminal holder ended', { ...end }),
      restarted: (end) =>
        log.info('runtime', 'Terminals ended with a computer restart', { ...end }),
      core(ids) {
        log.info('runtime', 'Terminal core', ids);
        domain.holder(ids.holder);
      },
    },
    log: (message) =>
      log.info('runtime', 'runtime notice', {
        // The strings end in the error's text, when there is one.
        detail: message.match(
          /^(?:runtime|scrollback): (?:kill .*|.*?(?= failed: | threw: ))/,
        )?.[0],
      }),
  });
  const { runtime, attention, scrollback } = rt;
  statusOf = (id) => attention.statusOf(id);

  const hostPlatform: HostPlatform =
    o.platform === 'win32' ? 'win32' : o.platform === 'darwin' ? 'darwin' : 'linux';
  const resolve = o.resolveCommand ?? ((c: string) => resolveCommand(c, hostPlatform));
  const releaseProfile = protectProfile(o.userData);
  const networkDir = path.join(o.userData, 'network');
  const deviceDir = path.join(networkDir, 'device');
  const removalWarning = createRemovalWarning(deviceDir);
  const libraryHomes = {
    homeDir: o.homeDir,
    claude: o.env.CLAUDE_CONFIG_DIR || path.join(o.homeDir, '.claude'),
    codex: o.env.CODEX_HOME || path.join(o.homeDir, '.codex'),
  };
  const origin = cloudOrigin(o.env);
  const form = o.form ?? 'lite';
  // Kept after shutdown, so the installer can refuse to put an older Engine on this profile.
  atomicWriteFileSync(
    path.join(o.userData, 'profile-version'),
    JSON.stringify({ form, version: o.appVersion }),
    fs,
    { mode: 0o600, syncData: true, retryLockedRename: true },
  );
  const desktopStartup =
    form === 'full' ? createDesktopStartup((on) => emit('desktop.setStartup', { on })) : null;
  const desktopUpdate =
    form === 'full'
      ? createDesktopUpdate((connection, version) => {
          const peer = peers.get(connection);
          if (peer) o.emitTo(peer, 'desktop.installUpdate', { version });
        })
      : null;
  const releases =
    form === 'lite' &&
    o.env.CONDUIT_LITE_RELEASE &&
    !o.liteOffer &&
    !o.e2e &&
    !o.env.CONDUIT_LITE_DOWNLOAD
      ? createReleaseOffer({ current: o.appVersion })
      : null;
  const liteOffer = () => o.liteOffer?.() ?? releases?.get() ?? null;
  const installLite = liteUpdate(liteOffer);
  const machineSettings = createMachineSettings({
    file: path.join(networkDir, 'machine-settings.json'),
    name: hostname(),
    startsWithComputer:
      form === 'full' ? desktopStartup : startsWithComputer(o.env.CONDUIT_LITE_COMMAND),
    update: {
      running: form === 'lite' ? installLite.running : undefined,
      failed: () =>
        form === 'lite' ? failedUpdate(o.env.CONDUIT_LITE_RELEASE, o.appVersion) : undefined,
      offer: () => (desktopUpdate ? desktopUpdate.offer() : (liteOffer()?.version ?? null)),
      install: createUpdate({
        form,
        desktop: desktopUpdate?.install,
        lite: installLite,
      }),
    },
    setUp: (request, who) =>
      programs.setUp(request, () => who === 'local' || (sessionsRelay?.mayManage(who) ?? false)),
    owner: (): string | null => identity?.connection()?.owner ?? null,
    changed() {
      sessionsRelay?.settingsChanged();
    },
  });
  let removalUnavailable = false;
  let locallyCleared = false;
  let localKeysRemain = false;
  function knownSignedOut() {
    try {
      return (
        fs.lstatSync(deviceDir, { throwIfNoEntry: false })?.isDirectory() === true &&
        !fs.lstatSync(path.join(deviceDir, 'device.json'), { throwIfNoEntry: false })
      );
    } catch {
      return false;
    }
  }
  async function clearMembershipData(person?: string) {
    if (person !== undefined) {
      domain.keepOwnerTimers(
        person,
        (device) => sessionsRelay?.ownerTimer(person, device) !== false,
      );
      await domain.persist();
    }
    const [library, letters] = await Promise.all([
      networkLibrary?.remove(person) ??
        removeLibraryCopies(o.userData, libraryHomes).then(
          () => [],
          (error: unknown) => {
            log.error('network', 'Could not remove all local Library copies');
            return remainingLibraryData(error);
          },
        ),
      Promise.resolve()
        .then(() =>
          sessionsRelay ? sessionsRelay.clearLetters() : clearNetworkLetters(networkDir),
        )
        .then(() => [] as const)
        .catch(() => {
          log.error('network', 'Could not clear unsent letters');
          return ['letters'] as const;
        }),
    ]);
    return [...library, ...letters];
  }
  const identity = (() => {
    try {
      return origin && (o.platform === 'darwin' || o.platform === 'linux' || o.platform === 'win32')
        ? createNetworkIdentity({
            dir: deviceDir,
            origin,
            name: machineSettings.read().name,
            system: o.platform,
            form,
            version: o.appVersion,
            leaving: clearMembershipData,
            cloudHooks: cloudTrace((level, data) =>
              log[level]('network', 'A call to Conduit Cloud failed', data),
            ),
            failed: (method, error) =>
              log.error('network', 'network call failed', { method, error }),
          })
        : undefined;
    } catch (error) {
      if (!(error instanceof RemovalStorageError)) throw error;
      removalUnavailable = true;
      log.error('network', 'Could not remove the network data', { error });
      return undefined;
    }
  })();
  // The legacy stores must never open a retained file, including after a failed migration.
  try {
    migrateLinks(networkDir);
  } catch {
    log.error('network', 'Could not finish migrating saved links. Will retry on next startup.');
  }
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
  /** Those that said they know `term.control`. */
  const appsWithControl = new Set<object>();
  /** The agents each app has on screen. */
  const appScreens = new Map<object, string[]>();
  const screensChanged = () =>
    sessionsRelay?.desk.showing(new Set([...appScreens.values()].flat()));
  const applyFacts = (sessionId: string, facts: unknown) => {
    if (!isFacts(facts)) throw new RpcFault('invalid', 'Expected facts');
    runtime.facts(sessionId, facts);
  };
  const currentSize = (sessionId: string) =>
    runtime.lastSizeOf(sessionId) ?? runtime.get(sessionId)?.size;
  const appOwner = (owner: SizeViewer | null): SizeOwnerState =>
    owner?.kind === 'link' || owner?.kind === 'cloud'
      ? { owner: 'other', name: null }
      : { owner: owner ? 'you' : 'none', name: null };
  const sizeOwner = createSizeArbiter({
    get enrolled() {
      return !!sessionsRelay?.active();
    },
    announce(sessionId, size, owner) {
      o.emit('term.size', { sessionId, size, owner: appOwner(owner) });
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
    canSendTimer: ({ person, device }, session) => {
      const access = sessionsRelay?.timerAccess(person, device, session);
      return access === true ? 'ok' : access === false ? 'no_access' : 'stale';
    },
    timerSetterName: (setter) =>
      sessionsRelay?.isOwner(setter.person)
        ? undefined
        : (sessionsRelay?.personName(setter.person) ?? 'Another person'),
    onConfigChanged: (area) => configChanged(area),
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
      closeHeard: (sessionId) => m().launch.closeHeard(sessionId),
      async onSessionDeleted(sessionId) {
        await m().launch.onSessionDeleted(sessionId);
        sessionsRelay?.ended(sessionId);
        sizeOwner.forget(sessionId);
        for (const sessions of appViews.values()) sessions.delete(sessionId);
        runtime.forgetSession(sessionId);
        attention.forgetSession(sessionId);
      },
    },
    parents: {
      here: networkMachine,
      midTask(session) {
        const state = stateOf(session);
        // An agent that only rang still waits in the middle of its task.
        if (['needs_you', 'working', 'starting'].includes(state)) return true;
        if (state === 'idle' && statusOf(session).attentionReason === 'bell') return true;
        const here = networkMachine();
        const row = domain.sessions.get(session);
        const parent = here && row && parentAddress(row, here);
        if (!parent) return false;
        // Signed in but not connected yet: its tasks aren't known, so it may have one.
        const calls = sessionsRelay?.agents()?.calls;
        return (
          !calls || calls.taskParents({ machine: here, session }).some((of) => same(of, parent))
        );
      },
      hasEnded(agent) {
        const seen = sessionsRelay?.agents()?.directory();
        const host = seen?.machines.find(({ id }) => id === agent.machine);
        const row = listed(agent);
        if (row) return row.state === 'ended';
        return !!host && host.access !== 'locked' && host.online && host.remoteAccess;
      },
      parentElsewhere: (agent) => listed(agent)?.openedBy ?? null,
      mayDirect({ machine, session: agent }, session, by) {
        const network = sessionsRelay?.agents();
        const here = networkMachine();
        if (!network || !here || !machine) return false;
        const owner = network.directory()?.machines.find(({ id }) => id === machine)?.owner;
        // A machine this one's owner can't see belongs to whoever asked.
        const person = owner ?? by?.person ?? network.person;
        return (
          person === network.person ||
          !!sessionsRelay?.access.decide(
            { via: 'agent', person, device: machine, session: agent },
            'message',
            { kind: 'session', machine: here, session },
          ).ok
        );
      },
      byOther: (by) => !!by && !isOwner(by.person),
      moved: (change) =>
        void tellMove(change).catch(() =>
          log.warn('agents', 'An agent was not told about a move.'),
        ),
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
    spaceRuleChanges,
    placementRefusal: (
      sessionId,
      spaceId,
      confirmed,
      by,
    ): import('@conduit/workspace/protocol').ProjectMoveRefusal | null => {
      const moving =
        sessionId === null
          ? undefined
          : domain.snapshot().sessions.find((session) => session.id === sessionId);
      const from = moving?.rulesFrom === undefined ? (moving?.projectId ?? null) : moving.rulesFrom;
      const people =
        spaceId === null
          ? []
          : (sessionsRelay?.placing(sessionId, spaceId, confirmed.guests, by).asking ?? []);
      if (people.length > 0 && by?.via === 'agent') throw new RpcFault('refused', 'access-ended');
      const rules = spaceRuleChanges(from, spaceId);
      if (rules === null)
        return { reason: 'links-unavailable', message: 'Space rules are unavailable' };
      const ruled =
        // Agreeing to who sees it where it is changes no rule.
        (sessionId === null || from !== spaceId) &&
        !samePlacementKeys(
          rules.map((rule) => rule.key),
          confirmed.rules,
        );
      // The owner's rules are nobody else's to see or to agree to.
      if (by && ruled)
        throw new RpcFault('needs_confirmation', 'Confirm the change in space access first');
      return ruled || people.length > 0
        ? { reason: 'needs_confirmation', gains: people.map(gainOf), rules }
        : null;
    },
    placementAgreed: (sessionId, spaceId, { guests }, by) =>
      spaceId === null ? [] : (sessionsRelay?.placing(sessionId, spaceId, guests, by).agreed ?? []),
    placed: (...placed) => sessionsRelay?.placed(...placed),
    openedBeside: (...opened) => sessionsRelay?.openedBeside(...opened),
    stopping: o.stopping,
    installState: (cli) => m().installState(cli),
    detectShells: o.detectShells ?? detectShells,
    detectClis: o.detectClis ?? (() => detectAgentClis(hostCliScanEnv())),
    resolveCommand: resolve,
    lastSizeOf: (id) => runtime.lastSizeOf(id),
    closeWhenDone: (id) => m().closeWhenDone(id),
    firstMessage: {
      refusal: (def, body) => m().firstMessage.refusal(def, body),
      send: (id, def, body, who) => m().firstMessage.send(id, def, body, who),
    },
    log,
  });

  /**
   * The human input path shared by C2 `term.input` (a generation the app read) and network drive
   * (`null`: the live generation, since a remote typist has no generation to quote).
   */
  const applyHumanInput = (
    sessionId: string,
    data: string,
    generation: number | null,
    viewer: SizeViewer = appViewer,
    grant?: number,
  ): boolean => {
    if (!sizeOwner.allowsInput(sessionId, viewer, grant)) return false;
    const current = generation ?? runtime.get(sessionId)?.generation;
    // No live terminal: nothing to write to, and a missing generation must not match one.
    if (current === undefined) return false;
    const delivered = m().termInput({ sessionId, generation: current, data });
    // see spec R4: a real keystroke that reached the program, not a terminal's own reply.
    if (delivered && isCountedInput(data)) domain.humanInput(sessionId);
    return delivered;
  };

  const submitHumanInput = async (
    sessionId: string,
    data: string,
    generation: number | undefined,
    viewer: SizeViewer,
    grant: number | undefined,
    keepsControl: () => boolean,
  ): Promise<TerminalSubmitStatus> => {
    if (generation === undefined) return 'unavailable';
    const allowed = () => keepsControl() && sizeOwner.allowsInput(sessionId, viewer, grant);
    let typed = false;
    const outcome = await rt.typing.sequence(
      sessionId,
      () => {
        typed = allowed() && applyHumanInput(sessionId, data, generation, viewer, grant);
        return typed;
      },
      { submit: true, beforeEnter: allowed },
    );
    return outcome === 'submitted' ? 'sent' : typed ? 'interrupted' : 'unavailable';
  };

  const openFromNetwork = async (params: Record<string, unknown>): Promise<string> => {
    const opened = await createAndStart(domain.agents, params).catch(() => {
      throw new RpcFault('refused', 'could not create the session');
    });
    if ('refusal' in opened) {
      if (opened.refusal.reason === 'links-unavailable')
        throw new RpcFault('unavailable', opened.refusal.message);
      throw new RpcFault('needs_confirmation', 'Confirm the change in space access first');
    }
    // Drive's existing open leaves failed launches in their panes.
    if (opened.started === null) log.warn('drive', 'session created but did not start');
    return opened.created.sessionId;
  };
  const openSession = (agentId: string, folder: string): Promise<string> =>
    openFromNetwork({ agentId, home: folder });
  const _openCommandSession = (command: SessionCommand, folder: string): Promise<string> =>
    openFromNetwork({ agentId: COMMAND_AGENT_ID, home: folder, command });

  /** C2 `sessions.remove`, the server-local close that kills or retires the terminal. */
  const closeSession = async (sessionId: string): Promise<void> => {
    const answer = await domain.handle({ id: 0, method: 'sessions.remove', params: { sessionId } });
    if (answer && 'error' in answer) throw answer.error;
  };

  const setupShell = createSetupShell({
    async create(home) {
      const { launchers } = domain.snapshot().stores;
      const agentId = preferredShellId(launchers, domain.settings().defaultAgentId);
      if (agentId === undefined) throw Error('No shell on this machine');
      const made = await domain.createForOwner({ agentId, home, placement: { focus: false } });
      if (made.refusal) throw Error('The shell was refused');
      return made.sessionId;
    },
    start: async (session) => (await domain.agents.start(session)).ok,
    remove: closeSession,
    on: (listener) => runtime.on(listener),
  });
  const programs = createAgentPrograms({
    agents: () => domain.snapshot().stores.agents,
    resolve,
    stamp(file) {
      try {
        const real = fs.realpathSync(file);
        const { mtimeMs, size } = fs.statSync(real);
        return [real, mtimeMs, size].join(' ');
      } catch {
        return null;
      }
    },
    run: programOutput,
    exists: fs.existsSync,
    env: o.env,
    home: o.homeDir,
    os: ({ win32: 'windows', darwin: 'macos', linux: 'linux' } as const)[hostPlatform],
    openShell: setupShell.open,
    prompted: setupShell.prompted,
    type: (session, text) => rt.typing.write(session, text),
    isOpen: (session) => runtime.get(session)?.state === 'live',
    close: closeSession,
    changed: () => sessionsRelay?.changed(),
    appeared: () => void domain.handle({ id: 0, method: 'launchers.rescan', params: {} }),
    note: (search) => log.info('programs', 'Looked for agent programs', { ...search }),
    noteRefused: (open) =>
      log.warn('programs', 'No setup terminal for agent programs', { ...open }),
    now: Date.now,
  });

  const isAgent = ({ agentId, command }: Pick<SessionView, 'agentId' | 'command'>) =>
    agentId === COMMAND_AGENT_ID
      ? !!command && agentCliOfLine(`"${command.command}"`) !== null
      : domain.domain.agentCatalog().find(({ def }) => def.id === agentId)?.source !== 'shell';
  const meter = createMachineMeter(() =>
    domain.sessions
      .list()
      .filter((session) => runtime.get(session.id) && isAgent(session))
      .map(({ id }) => id),
  );

  function configHost(): ServerMcp {
    if (!mcp) throw new RpcFault('unavailable', 'Configuration service is starting');
    return mcp;
  }
  const machineConfig: Omit<ConfigDeps, 'audit' | 'log' | 'setTimer'> = {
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
        };
      },
      review: (sessionId, assignment, rev) =>
        configHost().configPort().reviewSessionRule(sessionId, assignment, rev),
      saveAssignment: (point, assignment, rev, review) =>
        configHost().configPort().saveSessionRule(point, assignment, rev, review),
    },
    policy: {
      view: () => configHost().configPort().policy.view(),
      review: (edit) => configHost().configPort().policy.review(edit),
      save: (edit, review) => configHost().configPort().policy.save(edit, review),
      retry: () => configHost().configPort().policy.retry(),
      revoke: (id) => configHost().configPort().policy.revoke(id),
    },
    activity: (query) => configHost().configPort().activity(query),
  };
  const agentRuntime = agentRuntimePaths(o.userData);
  const runtimeReady = refreshAgentRuntime({
    // The packaged shim's folder is written once and holds only the shim, so these come from the
    // runtime of this version.
    sourceDir: o.packaged
      ? path.join(o.serverDir, '..', 'conduit-mcp')
      : path.dirname(o.shim.shimPath),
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
    roleOf: createLibraryRoleResolver(() => mcp),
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
  const libraryPort: LibraryPort = {
    async call(caller, op, args, _signal) {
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
    async indexText(caller) {
      return library.indexText({ ...caller, machine: 'local' });
    },
    sessionGone(sessionId) {
      library.sessionGone({ machine: 'local', sessionId });
    },
  };

  mcp = createMcp({
    taskParents(session) {
      const machine = networkMachine();
      const calls = sessionsRelay?.agents()?.calls;
      if (!machine || !calls) return [];
      return calls
        .taskParents({ machine, session })
        .map((of) => ({ ...of, machine: of.machine === machine ? null : of.machine }));
    },
    library: libraryPort,
    networkLibrary: () => networkLibrary?.tools() ?? null,
    networkAgents() {
      const view = sessionsRelay?.agents();
      return view ? { call: (...asked) => callAgentTool(view, ...asked) } : null;
    },
    onConfigRulesChange: () => {
      configChanged('sessionRules');
      workbench?.configChanged('policy');
    },
    machineId,
    network: signedInNetwork({
      cloud: () => sessionsRelay?.cloud() ?? null,
      local: {
        id: () => sessionsRelay?.machine() ?? machineId,
        agents: () => programs.read().flatMap(({ cli, state }) => (state === 'ready' ? [cli] : [])),
        sessions: () =>
          domain.sessions.list().filter((s) => runtime.get(s.id) || s.status === 'running').length,
        capacity: meter.capacity,
        load: meter.load,
      },
      view: () => sessionsRelay?.agents() ?? null,
      onChange: (listener) => sessionsRelay?.network.onEvent(listener) ?? (() => {}),
      sessionOf: (handle) => m().agentPort.sessionOf(handle),
      setStatus: (...status) =>
        m()
          .networkPort()
          .setRemoteStatus(...status),
      selfName: () => domain.settings().networkSelfName || hostname(),
      warn: () => log.error('network', 'What became of a message was not recorded'),
    }),
    sessions: domain.agentSessions,
    domain: domain.domain,
    attention,
    typing: rt.typing,
    screens: rt.screens,
    runtime,
    emit,
    emitTo: o.emitTo,
    controller: (sessionId) => sessionsRelay?.holder(sessionId) ?? null,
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
  const offChange = attention.onChange(() => {
    agentsChanged();
  });
  // Muting and snoozing silence news. What needs the person still calls them.
  const offEdge = attention.onEdge((edge) => {
    const { attentionReason } = attention.statusOf(edge.sessionId);
    if (silencesRunEnd(edge.sessionId, attentionReason, server.quiet(), Date.now())) {
      // A finished run is news and is simply not told; a need is told when the snooze ends.
      if (attentionReason && attentionClass({ kind: 'agent', state: attentionReason }) === 'needs')
        server.silenced(edge.sessionId);
      return;
    }
    emit('attention.edge', edge);
  });
  // Startup's own health is the start() verdict; forwarding reconcile's publish would report
  // `ready` before the MCP endpoint listens (F1.4.6).
  const offHealth = runtime.onHealth((h) => {
    if (started) o.onHealth(h);
  });

  let adoptedOnce = false;
  const offStarts = runtime.on((event) => {
    // Those found running when the engine starts are in the numbers already.
    if (event.type !== 'spawned' || !adoptedOnce) return;
    const session = domain.sessions.get(event.sessionId);
    if (session && isAgent(session)) meter.agentStarted(session.id);
  });
  let mcpStarted = false;
  let installStarted = false;
  const core: ShellCore = {
    form,
    cloudOrigin: origin ?? undefined,
    networkActive: () => {
      const state = identity?.state().state;
      return state === 'connected' || state === 'waiting' || !!identity?.keepingAlive();
    },
    async start() {
      if (o.names.hcEndpointError) {
        log.warn('hc', 'hc endpoint unavailable', { detail: o.names.hcEndpointError });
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
              .catch((e: unknown) => log.warn('hc', 'core start failed', { error: e }));
          throw error;
        }
        let adopted: AdoptedTerminal[] = [];
        try {
          adopted = await runtime.reconcile();
        } catch (error) {
          // Cold starts wait on the first adopted() with no timeout, so a failed reconcile still ends it.
          log.error('runtime', 'reconcile failed', { error });
        }
        domain.adopted(adopted);
        attention.found();
        server.resumeAdopted(adopted);
        adoptedOnce = true;
      }
      if (!mcpStarted) {
        // See docs/specs/archive/2026-11-01-three-process-architecture.md F1.4.5-6.
        await server.start();
        mcpStarted = true;
        // A Cloud outage must never hold up local startup.
        void identity?.start().catch(() => log.error('network', 'Engine identity unavailable'));
        if (
          !networkLibrary &&
          removalUnavailable &&
          removalWarning.state({ state: 'signed_out' }).removalWarning &&
          knownSignedOut()
        ) {
          void clearMembershipData();
        } else if (!networkLibrary) {
          void finishLibraryRemovals(o.userData, libraryHomes).catch(() =>
            log.error('network', 'Could not finish removing local Library copies'),
          );
        }
      }
      started = true;
      settleMoves();
      showUnconfirmed();
      return runtime.health();
    },
    async beginStopping(mode) {
      if (mode === 'stopAll') noteStoppedAll(o.userData);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, TIMER_SETTLE_ON_STOP_MS);
      });
      try {
        await Promise.all([runtime.beginStopping(mode), domain.settleTimers(deadline)]);
      } finally {
        clearTimeout(timer);
      }
    },
    killSessions: () => runtime.killSessions(),
    async persist() {
      await runtime.detachStreams();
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
        stores: { ...snap.stores, projects: withSpaces(snap.stores.projects) },
        mcp: server.uiState(),
        pendingAsks: server.pendingAsks(),
      };
    },
  };

  if (identity) {
    sessionsRelay = createSessionLifecycle({
      log,
      tasksChanged: settleMoves,
      agentWork: {
        start: (who, args, request, confirmed) =>
          startForAgent(
            (...start) => launchService().launch(...start),
            agentIdOf,
            who,
            args,
            request,
            confirmed,
          ),
        exists: domain.hasReserved,
        deliver: (message) => m().agentPort.deliver(message),
        async run(who, tool, args, signal) {
          const from = { machine: who.device, session: who.session, own: isOwner(who.person) };
          let given = args;
          if (tool === 'open_terminal') {
            const folder = await terminalFolder(openFolder, who, args.path);
            if (!folder.ok) return folder;
            given = { ...args, path: folder.value };
          }
          return { ok: true, value: await m().agentPort.run(from, tool, given, signal) };
        },
      },
      dir: networkDir,
      identity,
      settings: machineSettings,
      meter,
      form,
      version: o.appVersion,
      sizeOwner,
      observe: (id, events, signal) =>
        runtime.observe(id, events, { history: SERVER_REATTACH_HISTORY_LINES, signal }),
      running: (id) => (runtime.get(id) && currentSize(id)) ?? null,
      onOutput: (id, listener) =>
        runtime.on((event) => {
          if ((event.type === 'data' || event.type === 'exit') && event.sessionId === id)
            listener();
        }),
      ended: (id) => domain.ended(id),
      input: (id, data, viewer, grant) => applyHumanInput(id, data, null, viewer, grant),
      submit: (id, data, viewer, grant, keepsControl) =>
        submitHumanInput(id, data, runtime.get(id)?.generation, viewer, grant, keepsControl),
      here(sessionId, event) {
        for (const peer of appsWithControl)
          void o.emitTo(peer, 'term.control', { sessionId, event });
      },
      agents() {
        const defs = new Map(domain.snapshot().stores.agents.map((agent) => [agent.id, agent]));
        const messaging = domain.domain.messagingOn();
        return programs
          .read()
          .slice(0, 64)
          .map((program) => {
            const def = defs.get(program.cli);
            return {
              ...program,
              cli: program.cli.slice(0, 64),
              firstMessage: messaging && !!def && !!adapterFor(def, { e2e: o.e2e }),
            };
          });
      },
      remoteAsks: () => remoteQuestions,
      sessions: () =>
        domain.snapshot().sessions.map((session) => {
          const activity = statusOf(session.id);
          const state = stateOf(session.id);
          return {
            id: session.id,
            name: session.name,
            harness: session.agentId.slice(0, 64),
            project: session.projectId ?? null,
            state,
            lastActivity: session.lastActiveAt,
            turns: activity.completions,
            asks:
              runtime.get(session.id)?.state === 'live'
                ? rowAsks(session.id, state === 'needs_you', waiting, asked)
                : undefined,
            openedBy: parentAddress(session, identity.connection()?.keys.id ?? machineId),
          };
        }),
      projects: domain.markedProjects,
      createProject: domain.createProject,
      claimProject: domain.claimProject,
      renameProject: domain.renameProject,
      removeProject: domain.removeProject,
      moveSession: domain.moveSession,
      spacesChanged() {
        if (closing) return;
        o.emit('data.changed', {
          store: 'projects',
          value: withSpaces(domain.snapshot().stores.projects),
        });
        invalidateSessions();
      },
      startedSessions: () =>
        domain.snapshot().sessions.flatMap((session) => {
          const starter = domain.startedBy(session.id);
          return starter === null
            ? []
            : [
                {
                  id: session.id,
                  name: session.name,
                  starter,
                  running:
                    session.status === 'running' || runtime.get(session.id)?.state === 'live',
                  exited: session.status === 'exited',
                },
              ];
        }),
      departures: (groups, decide) => server.configPort().departures(groups, decide),
      stopDeparted: closeSession,
      ownersOnly: domain.ownersOnly,
      dropped: (type) =>
        log.info('network', 'A message from another device was not allowed', { type }),
      warn: () => log.error('network', 'Could not activate the session relay'),
      peopleUnsaved: () => log.error('network', 'Who is in a space could not be saved'),
      notOpened: (error) =>
        log.error('network', 'Could not open the sessions for other machines', { error }),
      reportRefused: (reason) => {
        if (reason === 'read_failed')
          log.error('network', 'Could not prepare this machine’s report', { reason });
        else log.error('network', 'The Cloud refused what this machine reported', { reason });
      },
      notCleared: () =>
        log.error('network', 'Could not clear what an earlier network membership had to send'),
    });
  }
  const sessionReader: SessionReader = {
    running: () => domain.sessions.list().flatMap(({ id }) => (runtime.get(id) ? [id] : [])),
    all: () => domain.sessions.list().map(({ id }) => id),
    roots: (id) => {
      const session = domain.sessions.get(id);
      return session ? [session.home, ...session.roots] : [];
    },
    space(id) {
      const project = domain.sessions.get(id)?.projectId;
      return project ? (sessionsRelay?.spaceOf(project) ?? null) : null;
    },
    role: (id) => server.libraryRoleOf(id) ?? '',
  };
  const networkLibrary = sessionsRelay
    ? createEngineLibrary({
        cloud: sessionsRelay.cloud,
        network: sessionsRelay.network,
        sessions: sessionReader,
        directory: o.userData,
        signedIn: {
          current(): { person: string; device: string } | null {
            const state: LocalNetworkState | undefined = identity?.state();
            return state?.state === 'connected'
              ? { person: state.person, device: state.machine }
              : null;
          },
          onChange: (listener) => identity?.onChange(listener) ?? (() => {}),
        },
        local: library,
        homes: libraryHomes,
        defaultClaudeHome: !o.env.CLAUDE_CONFIG_DIR,
        changed() {
          if (!closing) server.refresh();
        },
        warn: () => log.error('network', 'Could not open the Library'),
      })
    : null;
  sessionsRelay?.access.onChanged(() => domain.recheckTimers());
  const offNetwork = sessionsRelay?.network.onEvent(settleMoves);
  workbench = createWorkbenchModule({
    localRepoPin: domain.localRepoPin,
    e2e: o.e2e && o.env.CONDUIT_E2E === '1',
    access: sessionsRelay?.access ?? null,
    machine: () => sessionsRelay?.machine() ?? null,
    // Not the live network: it is empty while the Cloud can't be reached.
    async person() {
      const answer = await identity?.handle('network.state', {});
      if (!answer) return null;
      if (!answer.ok) throw new RpcFault('unavailable', 'Could not tell who is signed in.');
      const { value } = answer;
      return value && 'state' in value && value.state === 'connected' ? value.person : null;
    },
    sessions: sessionReader,
    mayPaste: (session, who) =>
      runtime.get(session)?.state === 'live' && !!sessionsRelay?.mayPaste(session, who),
    shown() {
      const { sessions, stores } = domain.snapshot();
      return {
        sessions: withStatus(sessions),
        agents: stores.agents,
        projects: withSpaces(stores.projects),
        windowsPty: currentWindowsPty() ?? null,
      };
    },
    userData: o.userData,
    serverDir: o.serverDir,
    log,
    emit(connection, ...event) {
      const peer = peers.get(connection);
      return peer ? o.emitTo(peer, ...event) : Promise.resolve(false);
    },
    trash: tellSlowTrash(createTrash(systemTrashIo()), (msg, ms) => log.warn('files', msg, { ms })),
    terminalFacts: applyFacts,
    terminalHistory: {
      read: (id, part, asker) => scrollback.read(id, part, runtime.get(id)?.generation, asker),
      // Before the first reconcile it isn't known what still runs.
      live: (id) => !domain.reconciled() || runtime.get(id)?.state === 'live',
      saved: () => domain.settings().scrollbackPersistence,
      windowsPty: currentWindowsPty,
      onForgotten: (listener) => scrollback.onForgotten(listener),
      cleared: (id, asker) => scrollback.cleared(id, asker),
      keepCleared: (asker, keep) => scrollback.keepCleared(asker, keep),
    },
    suspect(sessionId, folder) {
      const params = { sessionId, path: folder };
      const checked = domain.handle({ id: 0, method: 'folders.suspect', params });
      checked?.catch(() => log.warn('folders', 'a folder could not be checked again'));
    },
    projectOfSpace: async (...asked) => (await sessionsRelay?.projectOf(...asked)) ?? null,
    timers: {
      editTimer: domain.editTimer,
      timerSession: domain.timerSession,
      setterName: domain.timerSetterName,
      timerState: () => ({ type: 'timer:state', ...domain.snapshot().timers }),
    },
    async run(method, params, guard, who) {
      const sender = who && senderOf(who, isOwner);
      const answer = await domain.handle({ id: 0, method, params }, guard, sender);
      if (answer && 'error' in answer) throw answer.error;
      if (!answer || !('result' in answer))
        throw new RpcFault('unavailable', 'The agent is unavailable');
      if (method === 'sessions.start' && who && 'sessionId' in params) {
        const started = answer.result as ServerMethods['sessions.start']['result'];
        if (started.ok) sessionsRelay?.started(params.sessionId, who.person);
      }
      return answer.result as never;
    },
    async editSession(sessionId, mutation) {
      const params = { sessionId, mutation };
      const answer = await domain.handle({ id: 0, method: 'sessions.mutate', params });
      if (!answer || !('result' in answer)) return { ok: false };
      return answer.result as ServerMethods['sessions.mutate']['result'];
    },
    answerAsk(askId, answer, who) {
      if (!mcp) throw new RpcFault('unavailable', 'Agents cannot be answered yet');
      return mcp.answerAsk(askId, answer, who.device);
    },
    askTargets: (askId) => mcp?.askTargets(askId) ?? null,
    personMessage: async (who, target, command) =>
      (await sessionsRelay?.personMessage(who, target, command)) ?? {
        ok: false,
        error: 'signed_out',
        message: 'Sign in to message an agent on another machine.',
      },
    viewers: mcp.viewers,
    marks: (message, reply) => configHost().mark(message, reply),
    mcpState: {
      read: () => configHost().uiState(),
      answer: (id, answer, device) => configHost().configPort().answerRequest(id, answer, device),
    },
    permissions: configHost().configPort().permissions,
    library: networkLibrary && ((caller) => networkLibrary.machine(caller)),
    config: {
      ...machineConfig,
      projectSetup: {
        now: Date.now,
        homes: () => domain.sessions.list().flatMap((s) => [s.home, ...s.roots]),
        status: (home) =>
          configHost()
            .installStatus(home)
            .clis.flatMap(({ cli, found, project }) => (project ? [{ cli, found, project }] : [])),
        prepare: (request) => configHost().prepareProject(request),
      },
      audit: (event) => activityAuditSink(configHost().recordNote).record(event),
      log: (area) => log.warn('config', 'Could not read a configuration revision', { area }),
      setTimer(run, delayMs) {
        const timer = setTimeout(run, delayMs);
        return () => clearTimeout(timer);
      },
    },
  });
  const { folderUsed, openFolder } = workbench;
  const isOwner = (person: string) => sessionsRelay?.isOwner(person) ?? false;
  /** Whoever's agent it is learns that somebody else stopped it. */
  async function stopFor(person: string, session: string) {
    const known = domain.sessions.get(session) !== undefined;
    const starter = domain.startedBy(session);
    await closeSession(session);
    if (known && (starter === null ? !isOwner(person) : starter !== person))
      sessionsRelay?.stopped(session, person);
  }
  const agentIdOf = (agent: string) => {
    const { agents } = domain.snapshot().stores;
    return (
      (agents.find((a) => a.id === agent) ?? agents.find((a) => a.command === agent))?.id ?? agent
    );
  };
  let launches: ReturnType<typeof createLaunchService> | undefined;
  /** Opened by the first start that carries an id, so a fault in its file can't keep the engine from starting. */
  const launchService = () => {
    if (closing) throw new RpcFault('server_stopping', 'Conduit is stopping');
    launches ??= createLaunchService({
      machine: machineId,
      db: openReplaceableDatabase(
        path.join(networkDir, 'starts'),
        'starts.sqlite',
        'agent starts',
        () => log.error('network', 'The record of starts was damaged, so a new one was made'),
      ),
      authorize: (who, space) => sessionsRelay?.mayStart(who, space) ?? false,
      openFolder,
      isOwner,
      project: async (who, space, guard) =>
        (await sessionsRelay?.projectOf(who, space, guard)) ?? null,
      confirmed: async (who, space, people) =>
        (await sessionsRelay?.confirmedForAgent(who, space, people)) ?? [],
      create(request, { session, who, guard }) {
        const sender = senderOf(who, isOwner);
        return domain.createReserved(request, {
          sessionId: session,
          remote: who !== 'local',
          ...(sender ? { sender } : {}),
          guard,
        });
      },
      run: domain.startReserved,
      exists: domain.hasReserved,
      async remove(session) {
        await domain.agents.close(session, true);
      },
      started(session, who, folder) {
        if (who === 'local') {
          if (!domain.sessions.get(session)?.openedBy) folderUsed(null, folder);
          return;
        }
        if (who.via === 'client') folderUsed(isOwner(who.person) ? null : who.person, folder);
        sessionsRelay?.started(session, who.person);
      },
    });
    return launches;
  };
  sessionsRelay?.register(
    'workbench',
    withStarts(workbench.remote.workbench, {
      launch: (...start) => launchService().launch(...start),
      isOwner,
      stop: (session, who) => stopFor(who.person, session),
    }),
  );
  sessionsRelay?.register('preview', workbench.remote.preview);
  // Modules know a connection by number; the pipe knows it by its peer object.
  const connections = new WeakMap<object, number>();
  const peers = new Map<number, object>();
  let lastConnection = 0;
  const connectionOf = (peer: object): number => {
    const known = connections.get(peer);
    if (known !== undefined) return known;
    connections.set(peer, ++lastConnection);
    peers.set(lastConnection, peer);
    return lastConnection;
  };

  /** Only this computer's own app starts agents over the pipe; the network records its own people's starts. */
  const startedHere = (answer: RpcAnswer): RpcAnswer => {
    const made = 'result' in answer ? paramsOf(answer.result) : {};
    const session =
      typeof made.sessionId === 'string' ? domain.sessions.get(made.sessionId) : undefined;
    if (session && !session.openedBy) workbench?.folderUsed(null, session.home);
    return answer;
  };

  async function startHere(launchId: unknown, params: Record<string, unknown>) {
    if (launchId !== undefined && typeof launchId !== 'string')
      throw new RpcFault('invalid', 'invalid-launch');
    if (params.space !== undefined && typeof params.space !== 'string')
      throw new RpcFault('not_found', 'unknown-space');
    return launchService().launch('local', launchId ?? randomUUID(), {
      ...params,
      ...(params.space === undefined ? {} : { space: params.space }),
      agentId: str(params, 'agentId'),
      home: str(params, 'home'),
    });
  }

  /** domain.handle ?? MCP and the term/ui notifications ?? method_not_found (compose's fallthrough). */
  const dispatch: RpcHandler = (request, peer) => {
    if (request.method === 'desktop.startup') {
      if (!desktopStartup?.handle(connectionOf(peer), request.params))
        throw new RpcProtocolFault(-32602, 'Invalid Desktop startup report');
      return { result: {} };
    }
    if (request.method === 'desktop.updateOffer') {
      if (!desktopUpdate?.handle(connectionOf(peer), request.params))
        throw new RpcProtocolFault(-32602, 'Invalid Desktop update offer');
      return { result: {} };
    }
    if (request.method === 'sessions.create') {
      const { launchId, ...params } = paramsOf(request.params);
      if (launchId !== undefined || params.space !== undefined)
        return startHere(launchId, params).then((result) => ({ result }));
    }
    if (request.method.startsWith('machine.')) {
      const answer = machineSettings.handle(request.method, request.params);
      if (answer) return answer.then((result) => ({ result }));
    }
    if (request.method.startsWith('network.')) {
      const answer = identity?.handle(request.method, request.params);
      if (answer) return answer.then((result) => ({ result }));
      // Even if the queue cannot open, an explicit local logout can still erase the keys.
      // Never accept an identity-guarded request without a verified membership.
      if (removalUnavailable && request.method === 'network.leave') {
        return clearDisabledIdentity(
          deviceDir,
          request.params,
          clearMembershipData,
          removalWarning,
        ).then((result) => {
          if (result.ok) locallyCleared = true;
          localKeysRemain = !result.ok && result.remaining?.includes('keys') === true;
          return { result };
        });
      }
      if (!identity && request.method === 'network.state') {
        const value = removalWarning.state({ state: 'signed_out' });
        if (localKeysRemain)
          return {
            result: { ok: true, value: { ...value, state: 'refused', reason: 'identity_storage' } },
          };
        if (removalUnavailable && !locallyCleared && (!value.removalWarning || !knownSignedOut()))
          return { result: { ok: true, value: { state: 'refused', reason: 'removal_storage' } } };
        return { result: { ok: true, value } };
      }
      if (!identity && request.method === 'network.acknowledgeRemovalWarning') {
        return Promise.resolve()
          .then(() => ({ result: removalWarning.acknowledge(request.params) }))
          .catch(() => ({ result: { ok: false, error: 'invalid' } }));
      }
      if (!identity && ['network.adopt', 'network.join', 'network.leave'].includes(request.method))
        return { result: { ok: false, error: 'signed_out' } };
    }
    if (request.method === 'sessions.remove') {
      const owner = sessionsRelay?.network.self()?.person;
      if (owner !== undefined)
        return stopFor(owner, str(paramsOf(request.params), 'sessionId')).then(() => ({
          result: {},
        }));
    }
    const asked = paramsOf(request.params) as ServerMethods['sessions.mutate']['params'];
    if (request.method === 'sessions.mutate' && asked.mutation?.op === 'setProject')
      if (asked.mutation.space !== undefined)
        return inSpace(asked, async (space) =>
          sessionsRelay ? sessionsRelay.projectOf('local', space, () => true) : null,
        ).then(
          async (params) =>
            (params && (await domain.handle({ ...request, params }))) || {
              result: { ok: false, reason: 'unknown-project' },
            },
        );
    const owned = domain.handle(request);
    if (owned && request.method === 'sessions.create') return owned.then(startedHere);
    if (owned) return owned;
    const answer = workbench?.handle(request.method, request.params, connectionOf(peer));
    if (answer) return answer.then((result) => ({ result }));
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
        if (sessionsRelay && isCountedInput(data)) {
          // An older app has no button for it, so a key is all it can take control with.
          if (!appsWithControl.has(peer)) sessionsRelay.desk.command(sessionId, { t: 'take' });
          if (!sessionsRelay.desk.typed(sessionId)) return { result: {} };
        }
        applyHumanInput(sessionId, data, int(p, 'generation'));
        return { result: {} };
      }
      case 'term.submit': {
        const data = str(p, 'data');
        if (data.length === 0 || data.length > TERMINAL_INPUT_CHARS)
          throw new RpcFault('invalid', 'Invalid terminal text length');
        const sessionId = str(p, 'sessionId');
        const generation = int(p, 'generation');
        return submitHumanInput(
          sessionId,
          data,
          generation,
          appViewer,
          undefined,
          () =>
            !sessionsRelay?.desk.taken(sessionId) && (sessionsRelay?.desk.typed(sessionId) ?? true),
        ).then((result) => ({ result }));
      }
      case 'term.resize': {
        const sessionId = str(p, 'sessionId');
        const size = { cols: int(p, 'cols'), rows: int(p, 'rows') };
        if (p.claim !== undefined && typeof p.claim !== 'boolean')
          throw new RpcFault('invalid', 'Expected claim');
        viewOnApp(peer, sessionId);
        const taken = p.claim === true && !!sessionsRelay?.desk.taken(sessionId);
        if (taken && !appsWithControl.has(peer))
          sessionsRelay?.desk.command(sessionId, { t: 'take' });
        // The size follows whoever is in control.
        const claim = p.claim === true && !(taken && appsWithControl.has(peer));
        sizeOwner.report(sessionId, appViewer, { size, claim });
        return { result: {} };
      }
      case 'term.facts': {
        const sessionId = str(p, 'sessionId');
        applyFacts(sessionId, p.facts);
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
        if (p.control === true) appsWithControl.add(peer);
        appScreens.set(
          peer,
          windows.flatMap((window) => window.visibleSessionIds),
        );
        screensChanged();
        return { result: {} };
      }
      case 'term.control': {
        if (!isControlCommand(p.command)) throw new RpcFault('invalid', 'Expected a command');
        sessionsRelay?.desk.command(str(p, 'sessionId'), p.command);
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
        configChanged('setup');
        return { result };
      }
      case 'mcp.installAct': {
        const result = server.installAct(p.request);
        if (result.ok) configChanged('setup');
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
    /** Null where this engine can't join a network. */
    networkLibrary,
    connected: () => domain.reloadAgents(),
    disconnected: (peer: object) => {
      const sessions = appViews.get(peer);
      appViews.delete(peer);
      appsWithControl.delete(peer);
      if (appScreens.delete(peer)) screensChanged();
      for (const id of sessions ?? []) {
        if (![...appViews.values()].some((views) => views.has(id))) sizeOwner.left(id, appViewer);
      }
      server.appDisconnected(peer);
      const connection = connectionOf(peer);
      desktopStartup?.disconnected(connection);
      desktopUpdate?.disconnected(connection);
      workbench?.connectionClosed(connection);
      peers.delete(connection);
    },
    /** Idempotent: both the stop paths and the exit handler reach it. */
    close(): Promise<void> {
      closing ??= (async () => {
        releases?.close();
        offStarts();
        meter.close();
        clearTimeout(resendTimer);
        desktopStartup?.close();
        launches?.close();
        // Before the connection it asks over.
        await networkLibrary?.close();
        await sessionsRelay?.close();
        await workbench?.close();
        sizeOwner.stop();
        offChange();
        offNetwork?.();
        offEdge();
        offHealth();
        try {
          await identity?.close();
        } catch (error) {
          log.error('network', 'stop failed', { error });
        } finally {
          releaseProfile();
        }
        try {
          await server.stop();
        } catch (error) {
          log.error('mcp', 'stop failed', { error });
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
