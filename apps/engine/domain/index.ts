import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, promises as fsp, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { join, resolve } from 'node:path';
import { runGit } from '@conduit/git/git-exec';
import { watchDir, watchDirWhilePresent } from '@conduit/node-support/watch-dir';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import type { Principal } from '@conduit/protocol/network/access';
import { HC_XDG_ISOLATED_ENV } from '@conduit/runtime/hc-cli';
import { forgetStoppedAll, wasStoppedAll } from '@conduit/runtime/lifecycle/stopped-all';
import { runAddDir } from '@conduit/workspace/add-dir-delivery';
import { AgentRegistry } from '@conduit/workspace/agent-registry';
import { atomicWriteFile, atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { adapterFor, modelFlagOf } from '@conduit/workspace/conduit-mcp/adapters';
import { CLI_KINDS, type CliKind } from '@conduit/workspace/conduit-mcp/tool-policy';
import {
  type AgentsConfig,
  loadAgentsConfig,
  readBlob,
  readFileState,
} from '@conduit/workspace/config';
import type {
  AgentIdentityAdapter,
  ConversationResumeRefusal,
  ResumeRefusalReason,
} from '@conduit/workspace/contracts/agent-identity';
import type { ConfigArea } from '@conduit/workspace/contracts/machine-config';
import {
  type NativeLaunchEvidence,
  type NativeLaunchFailure,
  type NativeLaunchIntent,
  parseNativeLaunchEvidence,
} from '@conduit/workspace/contracts/native-launch';
import type { Job, SessionAutoResume } from '@conduit/workspace/contracts/scheduler';
import {
  APP_SESSION_FIELDS,
  type AppSessionField,
  NATIVE_LAUNCH_REFUSAL_MESSAGES,
  type ServerMethod,
  type ServerMethods,
  type ServerSettings,
  type ServerSnapshot,
  type SessionMutation,
  type SessionStartResult,
  type SessionView,
  type WindowPresence,
} from '@conduit/workspace/contracts/server-protocol';
import {
  type ConduitLabels,
  type PersistedLaunchCounter,
  type SessionRuntime,
  USER_XDG_CAPTURED_ENV,
  USER_XDG_PASSTHROUGH,
} from '@conduit/workspace/contracts/session-identity';
import type { FirstPaint } from '@conduit/workspace/contracts/terminal-link';
import type {
  AdoptedTerminal,
  LaunchIds,
  RuntimeEvent,
  TerminalRuntime,
} from '@conduit/workspace/contracts/terminal-runtime';
import { folderKey } from '@conduit/workspace/folder-key';
import { FOLDER_PROBE_GIT_CALL_MS, probeFolders } from '@conduit/workspace/folder-probe';
import {
  type DroppedRoot,
  type FolderProbeDeps,
  probeFolder,
} from '@conduit/workspace/folder-validation';
import { interrogateGit } from '@conduit/workspace/git-info';
import { batchGuarded, firstCmdMetachar } from '@conduit/workspace/launch-args';
import type { LauncherKind } from '@conduit/workspace/launchers';
import { matchLimitRules } from '@conduit/workspace/limit-rules';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import { deliverableText, normalizeMessage } from '@conduit/workspace/message-text';
import { isInsideAnyRealRoot } from '@conduit/workspace/path-guard';
import { userRootsOf } from '@conduit/workspace/path-link-roots';
import { parseSessions, serializeSessions } from '@conduit/workspace/persistence';
import type { PlacementConfirm, SpaceRuleChange } from '@conduit/workspace/placement';
import { PROJECT_DELETE_ERRORS } from '@conduit/workspace/project-delete-errors';
import type { ProjectMoveRefusal, TermGeometry } from '@conduit/workspace/protocol';
import { planSessionLaunch } from '@conduit/workspace/session-agent-identity';
import {
  COMMAND_AGENT_ID,
  coerceLocalOpenedBy,
  coerceModel,
  coerceSessionCommand,
  effectiveDef,
} from '@conduit/workspace/session-command';
import { presentRoots } from '@conduit/workspace/session-folders';
import { SessionManager } from '@conduit/workspace/session-manager';
import { expandShortNames, hostShortNameDeps } from '@conduit/workspace/short-names';
import {
  MIN_DELAY_MS,
  MIN_INTERVAL_MS,
  parseTimedMessagesFile,
} from '@conduit/workspace/timed-messages';
import type {
  AgentDefinition,
  AgentSource,
  BriefRequest,
  Session,
  SessionCommand,
  SessionOpener,
  SpawnSpec,
  StartRefusal,
} from '@conduit/workspace/types';
import { scopeFromSpawnArgs } from '../agents/agent-scope';
import { AgentScopeTracker } from '../agents/agent-scope-tracker';
import { claudeSettingsFileOf } from '../agents/claude-hook-settings';
import { claudeSignalsFromHook } from '../agents/claude-signals';
import { claudeActionsFromPostToolUse } from '../agents/claude-tool-actions';
import { previewLaunch } from '../agents/launch-preview';
import { buildLaunchSpec, sanitizeChildEnv } from '../agents/launch-spec';
import { LauncherHost } from '../agents/launcher-host';
import { briefKeepIds, createRoleBriefHost, parseBriefRequest } from '../agents/role-brief-host';
import { registeredIdFor } from '../conduit-mcp/agent-resolve';
import type { McpOpenRequest } from '../conduit-mcp/control-tools';
import type { UnconfirmedSend } from '../conduit-mcp/requests/unconfirmed-send';
import type { HookPost } from '../contracts/hook-protocol';
import type {
  AttentionStatusRead,
  DomainOpenOutcome,
  DomainPort,
  DraftPort,
  FirstMessagePort,
  LaunchPort,
  ObservedPort,
  ScrollbackPort,
  ServerEventSink,
  SessionStorePort,
  TypingPort,
} from '../contracts/server-ports';
import type { AgentOpsPort } from '../network/remote-operations/agent-serve';
import { createCwdReportGate } from '../sessions/cwd-report-gate';
import { cwdReportingAugmentation } from '../sessions/cwd-reporting';
import { CwdScanner } from '../sessions/osc-cwd';
import { createParentMoves, type ParentMoveDeps } from '../sessions/parent-moves';
import {
  bookOf,
  type ProjectBook,
  ProjectStore,
  parseProjects,
  serializeProjects,
} from '../sessions/project-store';
import { accessForTimer, Scheduler, type TimerAccess, toTimedMessage } from '../sessions/scheduler';
import {
  migrateTimedMessagesV1,
  parseSchedulerFile,
  serializeSchedulerFile,
} from '../sessions/scheduler-store';
import { scrollbackReplayPadding, spawnPrelude } from '../sessions/scrollback-persistence';
import { buildStartupModel, PROJECTS_PRE_IDS_BACKUP } from '../sessions/session-migration';
import { createSessionOps } from '../sessions/session-ops';
import { withProgramDirs } from '../sessions/shells';
import {
  PASTE_MODE_OFF,
  type PasteModeState,
  trackBracketedPaste,
} from '../sessions/terminal-output';
import { type RpcAnswer, RpcFault, type RpcRequest } from '../transport/pipe';
import type { LaunchersPort } from '../workbench/config/config-service';
import { createIdentityRegistry } from './agent-identity';
import { createClaudeFeedGap } from './claude-feed-gap';
import { createRolloutFs } from './codex-rollout-fs';
import type { CodexWatch, CodexWatchDeps } from './codex-rollout-watch';
import { ServerFolderHealth } from './folder-health';
import { createLimitMonitor } from './limit-monitor';
import { createLimitRulesSource } from './limit-rules-file';
import { ServerSettingsStore } from './server-settings';
import { createSessionsReturn } from './sessions-return';
import { confineTranscriptPath, readTranscriptRange, readTranscriptSize } from './transcript-range';

export type DomainLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type DomainLog = Record<
  DomainLogLevel,
  (scope: string, msg: string, data?: Record<string, unknown>) => void
>;

export interface DomainDeps {
  /** Who directs an agent, as far as this machine and its network know. */
  parents: Omit<ParentMoveDeps, 'sessions'>;
  canSendTimer?(setter: NonNullable<Job['setter']>, session: string): TimerAccess;
  timerSetterName?(setter: NonNullable<Job['setter']>): string | undefined;
  onConfigChanged?(area: ConfigArea): void;
  userData: string;
  homeDir: string;
  platform: NodeJS.Platform;
  /** The `conduit.instance` label (InstanceNames.instance). */
  instance: string;
  e2e: boolean;
  identityAdapters?: readonly AgentIdentityAdapter[];
  identityMachineId?: () => string;
  /** The server's own env (process.env): every session's base env (withServerEnv). */
  env: Readonly<Record<string, string | undefined>>;
  /** Test seam: the Stop-time size lookup of the feed gap. Production uses readTranscriptSize. */
  transcriptSize?: (path: string) => Promise<number>;
  runtime: TerminalRuntime;
  launch: LaunchPort;
  drafts: DraftPort;
  observed: ObservedPort;
  createCodexWatch(deps: CodexWatchDeps): CodexWatch;
  scrollback: ScrollbackPort;
  attention: AttentionStatusRead;
  typing: TypingPort;
  emit: ServerEventSink;
  placementRefusal(
    sessionId: string | null,
    spaceId: string | null,
    confirm: PlacementConfirm,
    /** Whoever asks from another device, unless it is this machine's owner. */
    by?: Principal,
  ): ProjectMoveRefusal | null;
  /** Who may see it there once `confirm` was accepted. Asked in the same turn as `placementRefusal`. */
  placementAgreed(
    sessionId: string | null,
    spaceId: string | null,
    confirm: PlacementConfirm,
    by?: Principal,
  ): string[];
  placed(
    sessionId: string,
    spaceId: string | null,
    agreed: readonly string[],
    confirmed?: readonly string[],
  ): void;
  /** An agent opened it in its own space. */
  openedBeside(sessionId: string, opener: string, spaceId: string): void;
  spaceRuleChanges(from: string | null, to: string | null): SpaceRuleChange[] | null;
  /** ServerLifecycle.stopping (D32): MCP opens refuse with `server_stopping`. */
  stopping(): boolean;
  /** W5's install module (DomainPort.installState). */
  installState: DomainPort['installState'];
  detectShells(): AgentDefinition[];
  detectClis(): AgentDefinition[];
  resolveCommand(command: string): string | undefined;
  /** W6's last known size of the session's terminal, kept after it exits (runtime.lastSizeOf). */
  lastSizeOf(sessionId: string): TermGeometry | undefined;
  /**
   * A closeWhenDone session's program exited on its own. The close routing owner (the MCP host)
   * closes it the way close_session does, so an open window's unsaved-changes guard still runs.
   */
  closeWhenDone(sessionId: string): Promise<void>;
  /** The mailbox owner (the MCP host): a new agent's first task is a message from the human. */
  firstMessage: FirstMessagePort;
  log: DomainLog;
}

export type DomainSnapshot = Pick<ServerSnapshot, 'sessions' | 'settings' | 'stores' | 'timers'>;

/** A start whose session id was written down first, so that asking again finds the session instead of making one. */
interface StartReservation {
  sessionId: string;
  /** Asked from another device. It never takes the focus here, nor says which session opened it. */
  remote: boolean;
  /** Who the first message is from. Absent for this machine's owner. */
  sender?: Principal;
  guard(): boolean;
}
export interface Domain {
  /** Makes the moves that waited for an agent to finish. */
  settleMoves(): void;
  keepOwnerTimers(person: string, allowed: (device: string) => boolean): void;
  recheckTimers(): void;
  timerSession(id: string): string | undefined;
  timerSetterName(id: string): string | undefined;
  editTimer: import('../workbench/timers-part').TimersDeps['editTimer'];
  createReserved(
    params: ServerMethods['sessions.create']['params'],
    reservation: StartReservation,
  ): Promise<ServerMethods['sessions.create']['result']>;
  /** Null when a project can't be made now, or not with this name. */
  createProject(name: string, theirs: boolean): string | null;
  claimProject(...claim: Parameters<ProjectStore['claim']>): void;
  renameProject(project: string, name: string): void;
  /** What `projects.delete` does, for a space that was deleted elsewhere. */
  removeProject(project: string): void;
  /** For a move the owner made elsewhere: it asks nothing. */
  moveSession(session: string, project: string | null): void;
  /** Not `complete` after its file was damaged: a space that is missing then wasn't deleted. */
  markedProjects(): { list: ReturnType<ProjectStore['marked']>; complete: boolean };
  /** The person whose client or agent on another device started a session. Null for what this computer's owner started. */
  startedBy(session: string): string | null;
  /** A session that nobody but the owner may see, not even the owner's agents. */
  createForOwner(params: Record<string, unknown>): ReturnType<AgentOpsPort['create']>;
  ownersOnly(session: string): boolean;
  /** Whether it is known yet which terminals of the last run still live. */
  reconciled(): boolean;
  /** What another machine is shown of a session with no running program; null when it is gone. */
  ended(
    session: string,
  ): Promise<{ screen: string; size: TermGeometry; code: number | null } | null>;
  /** Whether a session is here, asked once it is known which ones of the last run still are. */
  hasReserved(id: string): Promise<boolean>;
  /** Runs a reserved session once, however often it is asked. */
  startReserved(id: string, guard: () => boolean): Promise<'started' | 'unconfirmed' | 'refused'>;
  /** The C2 methods and notifications W4 owns; undefined for any other method. */
  handle(
    request: RpcRequest,
    guard?: () => boolean,
    sender?: Principal,
  ): Promise<RpcAnswer> | undefined;
  sessions: SessionStorePort;
  localRepoPin: { get(id: string): string | undefined; set(id: string, root?: string): void };
  /** What this machine's agents and other machines may know of. */
  agentSessions: SessionStorePort;
  agents: AgentOpsPort;
  domain: DomainPort;
  /**
   * After C1 reconcile (F1.4.5): adopted sessions become live, then D40 decides what reopens.
   * Compose MUST call it after the first reconcile even when that reconcile fails (with `[]`):
   * every cold start waits for the first call, with no timeout.
   */
  adopted(terminals: readonly AdoptedTerminal[]): void;
  /** The holder that has the terminals now, asked after every reconcile. */
  holder(instance: string | undefined): void;
  /** Every `ui.presence`; W4 reads only the focus part (folder health recheck). */
  presence(windows: readonly WindowPresence[]): void;
  /** Every `term.resize`, besides C1 `resize`: a cold start's replay padding covers the pane's rows. */
  resized(sessionId: string, size: TermGeometry): void;
  /** An app connected: agents.json is re-read (the server outlives app launches) and stores re-emitted if it changed. */
  reloadAgents(): void;
  snapshot(): DomainSnapshot;
  projectIds(): { ids: ReadonlySet<string>; complete: boolean };
  settings(): ServerSettings;
  config: {
    settings: Pick<ServerSettingsStore, 'remoteView' | 'setChecked'>;
    launchers: LaunchersPort;
  };
  /** Timed messages that were being typed when Conduit stopped. */
  unconfirmedSends(): UnconfirmedSend[];
  settleUnconfirmed(id: string, again: boolean): Promise<boolean>;
  /** Starts no other timed message, and waits for the one being typed, at most until `deadline`. */
  settleTimers(deadline: Promise<unknown>): Promise<void>;
  pendingTimers(): boolean;
  /** A Claude Code hook post the MCP endpoint authenticated (spec §3 "Claude Code adapter"). */
  hookPost(sessionId: string, post: HookPost): void;
  /** A keystroke from the window path (`term.input`), never Conduit's own writer (spec R4). */
  humanInput(sessionId: string): void;
  persist(): Promise<void>;
  dispose(): Promise<void>;
}

/** The C2 requests and notifications W4 answers (main-ts-ownership.md, the server rows). */
type DomainMethod = Extract<
  ServerMethod,
  | `sessions.${string}`
  | `projects.${string}`
  | `launchers.${string}`
  | `briefs.${string}`
  | `timers.${string}`
  | `scheduler.${string}`
  | 'serverSettings.patch'
>;
type Handler<R> = (
  p: Record<string, unknown>,
  guard?: () => boolean,
  sender?: Principal,
) => R | Promise<R>;
type Handlers = {
  [M in DomainMethod]: Handler<ServerMethods[M]['result']>;
} & {
  'folders.suspect': Handler<Record<string, never>>;
  'system.resumed': Handler<Record<string, never>>;
};

const PERSIST_COALESCE_MS = 150;
/** A full disk gets space again, and nothing else may change until then. */
const PERSIST_RETRY_MS = 30_000;

/** list_agents' source for each launcher kind (flexible-agent-contracts §4.2). */
const SOURCE_OF_LAUNCHER: Record<LauncherKind, AgentSource> = {
  config: 'profile',
  custom: 'launcher',
  cli: 'detected',
  shell: 'shell',
};

interface Facts {
  generation: number | null;
  spawn: SessionRuntime['spawn'];
  launchId?: string;
  reportedStatus: SessionRuntime['reportedStatus'];
  lastSize: SessionRuntime['lastSize'];
}

/**
 * A start with no `term.resize` yet (a windowless MCP open) runs at hc's default spawn size
 * (docs/runs/2026-11-02-hc-spike/report.md), so that is what ConPTY's spawn clear covers.
 */
const HC_DEFAULT_ROWS = 120;

const dim = (text: string) => `\r\n\x1b[2m— ${text} —\x1b[0m\r\n`;

type StoredSession = Session &
  Partial<PersistedLaunchCounter> & {
    nativeLaunch?: unknown;
    startedBy?: unknown;
    ownersOnly?: unknown;
    /**
     * How the start of a reserved session went. `lastGeneration` counts attempts, so after a restart it can't say
     * whether one succeeded.
     */
    reservedRun?: unknown;
  };

const lastGenerationOf = (s: StoredSession): number =>
  typeof s.lastGeneration === 'number' ? s.lastGeneration : 0;

/** The record minus what the app owns and the server-private launch counter. */
function viewFields(s: Session): Omit<Session, AppSessionField | 'localRepoPin'> {
  const record: StoredSession = { ...s };
  for (const k of APP_SESSION_FIELDS) delete record[k];
  delete record.localRepoPin;
  delete record.lastGeneration;
  delete record.nativeLaunch;
  delete record.startedBy;
  delete record.ownersOnly;
  delete record.reservedRun;
  delete record.conversationRef;
  return record;
}

const isOwnEnvKey = (upper: string) =>
  upper.startsWith('HC_') || upper.startsWith('CONDUIT_USER_XDG_') || upper === HC_XDG_ISOLATED_ENV;

/**
 * A session's env starts from the server's, as node-pty's did from the app's: a pane gets the
 * core's env with hc's fresh registry values over it (M10), which drops the PATH the app was
 * started with. Our core runs under its isolated XDG, so sessions get the user's own values back,
 * an empty one included, since terminal.run.env can only set (D24, M22).
 */
function withServerEnv(spec: SpawnSpec, env: DomainDeps['env'], platform: HostPlatform): SpawnSpec {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(sanitizeChildEnv({ ...env })))
    if (v !== undefined && !isOwnEnvKey(k.toUpperCase())) base[k] = v;
  const restored: Record<string, string> = {};
  if (env[USER_XDG_CAPTURED_ENV] !== undefined)
    for (const [xdg, passthrough] of Object.entries(USER_XDG_PASSTHROUGH)) {
      const value = env[passthrough];
      if (value !== undefined) restored[xdg] = value;
    }
  return { ...spec, env: withProgramDirs({ ...base, ...spec.env, ...restored }, platform) };
}

/** `prelude` with `more` appended as its own run, at the pane's size. */
function composePrelude(prelude: FirstPaint | undefined, more: string): FirstPaint | undefined {
  if (!more) return prelude;
  return {
    data: (prelude?.data ?? '') + more,
    replay: [...(prelude?.replay ?? []), { length: more.length }],
  };
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

const str = (p: Record<string, unknown>, key: string): string => {
  const v = p[key];
  if (typeof v !== 'string' || v === '') throw new RpcFault('invalid', `Expected ${key}`);
  return v;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The W4 row of the program: everything the server owns about sessions and its stores. */
export function createDomain(deps: DomainDeps): Domain {
  const { userData, runtime, scrollback, log } = deps;
  const file = (name: string) => join(userData, name);
  const hostPlatform: HostPlatform =
    deps.platform === 'win32' ? 'win32' : deps.platform === 'darwin' ? 'darwin' : 'linux';
  const pathOpts = {
    platform: deps.platform === 'win32' ? ('win32' as const) : ('posix' as const),
    caseSensitive: deps.platform === 'linux',
  };
  const resolveCommand = (c: string) => deps.resolveCommand(c);

  const settingsStore = new ServerSettingsStore(
    userData,
    (message, data) => log.error('persist', message, data),
    (id) => registry.list().some((agent) => agent.id === id),
  );
  const settings = () => settingsStore.get();

  const registry = new AgentRegistry([]);
  let agentsLast: AgentsConfig | undefined;
  const readAgentsConfig = (): AgentsConfig => {
    const next = loadAgentsConfig(file('agents.json'), {
      homeDir: deps.homeDir,
      e2e: deps.e2e,
      warn: (message, data) => log.warn('agents', message, data),
      error: (message, data) => log.error('agents', message, data),
      last: agentsLast,
    });
    agentsLast = next;
    return next;
  };
  const agentsConfig = readAgentsConfig();
  // The brief host holds this map, so a reload refills it in place.
  const agentBriefs = new Map(agentsConfig.briefs);
  const agentsFingerprint = (c: { defs: unknown; briefs: ReadonlyMap<string, unknown> }) =>
    JSON.stringify([c.defs, [...c.briefs]]);
  let agentsPrint = agentsFingerprint(agentsConfig);
  const launcherHost = new LauncherHost({
    registry,
    config: agentsConfig.defs,
    detectShells: () => deps.detectShells(),
    detectClis: () => deps.detectClis(),
    readFile: () => {
      const read = readFileState(file('launchers.json'));
      if (read.kind === 'unreadable')
        log.warn('persist', 'launchers.json unreadable; not writing it this run', {
          code: read.code,
        });
      return read;
    },
    persist: (t) => writeAsync('launchers.json', t),
    backupCorrupt: () => {
      try {
        copyFileSync(file('launchers.json'), file('launchers.corrupt.json'));
      } catch (e) {
        log.error('persist', 'launchers.json backup failed', { error: e });
      }
    },
    resolveCommand,
    platform: hostPlatform,
    now: Date.now,
  });
  const mgr = new SessionManager(registry);
  const parentMoves = createParentMoves({ sessions: mgr, ...deps.parents });

  const sessionsDisk = parseSessions(readBlob(file('sessions.json')));
  const sessionsWritable = sessionsDisk.kind !== 'newer';
  if (!sessionsWritable)
    log.warn('persist', 'sessions.json has a newer version; writes blocked this run');
  const projectsDisk = parseProjects(readFileState(file('projects.json')));
  const projectOptions = {
    newId: () => `p-${randomBytes(6).toString('hex')}`,
    newSharedId: () => randomBytes(16).toString('hex'),
    machineId: deps.identityMachineId ?? (() => deps.instance),
  };
  const startup = buildStartupModel({
    sessions: sessionsDisk,
    projects: projectsDisk,
    machineId: projectOptions.machineId(),
    newSharedId: projectOptions.newSharedId,
  });
  for (const { message, data } of startup.warnings) log.warn('persist', message, data);
  const backupFile = (from: string, destination: string, overwrite: boolean): boolean => {
    const to = file(destination);
    if (!overwrite && existsSync(to)) return true;
    try {
      atomicWriteFileSync(to, readFileSync(file(from)));
      return true;
    } catch (err) {
      log.warn('persist', 'backup failed', { file: destination, error: err });
      return false;
    }
  };
  let projectsWritable = startup.projectsWritable;
  for (const backup of startup.backups) {
    if (!backupFile(backup.from, backup.to, backup.overwrite) && backup.from === 'projects.json') {
      projectsWritable = false;
    }
  }
  let projectsKnown = projectsDisk.kind === 'ok' || projectsDisk.kind === 'absent';
  let projectsDirty = startup.writeProjects;
  const projectStore = new ProjectStore(startup.book, projectOptions);
  if (projectsWritable && startup.writeProjects) {
    projectsDirty = !writeSync('projects.json', serializeProjects(startup.book));
  }

  const roleBriefs = createRoleBriefHost({
    userData,
    agentBriefs,
    mgr,
    platform: hostPlatform,
    e2e: deps.e2e,
    log,
  });
  // Not gated on restore: a restore-off run keeps briefs of sessions it didn't reopen.
  roleBriefs.sweep(briefKeepIds([], startup.sessions));

  const facts = new Map<string, Facts>();
  const factsOf = (id: string): Facts =>
    facts.get(id) ?? { generation: null, spawn: 'none', reportedStatus: null, lastSize: null };
  const setFacts = (id: string, patch: Partial<Facts>, broadcast = true) => {
    // A late runtime event for a closed session must not leave facts behind it. A record held for
    // reconcile (restore off) is not closed: its unconfirmed launch decides whether it reopens.
    if (!mgr.get(id) && !held.some((s) => s.id === id)) return;
    facts.set(id, { ...factsOf(id), ...patch });
    // Only the launch state decides what D40 writes; the rest is runtime-only.
    if (broadcast) changed('spawn' in patch || 'generation' in patch);
  };
  const isLive = (id: string) => runtime.get(id)?.state === 'live';
  const restartSeq = new Map<string, number>();
  const requestedSizes = new Map<string, TermGeometry>();
  const startRefusals = new Map<string, StartRefusal>();
  const pendingRelaunchMarker = new Set<string>();
  const freshReplacements = new Set<string>();
  const restoredSessions = new Set(startup.sessions.map((s) => s.id));
  const starts = new Map<string, Promise<SessionStartResult>>();
  const closing = new Map<string, ReturnType<typeof finishClose>>();
  /** Reserved sessions whose launch is known to have failed, although it had a generation. */
  /** The last run's exit code, from its transition to exited until the next run starts. */
  const exitCodes = new Map<string, number | null>();
  const pasteModes = new Map<string, PasteModeState>();
  const cwdScanners = new Map<string, CwdScanner>();

  let onScreen: ReadonlySet<string> = new Set();
  const returnEnabled = () => settings().autoRelaunchStale && settings().restoreSessions;
  class ReturnCanceled extends RpcFault {
    constructor() {
      super('refused', 'Automatic relaunch canceled');
    }
  }
  function returnWanted(id: string) {
    return !!mgr.get(id) && !closing.has(id) && returnEnabled();
  }
  const stoppedAll = wasStoppedAll(userData);
  const comeBack = createSessionsReturn({
    file: file('sessions-return.json'),
    enabled: returnEnabled,
    canReturn,
    first: (ids) =>
      ids.reduce((a, b) => {
        if (onScreen.has(a) !== onScreen.has(b)) return onScreen.has(a) ? a : b;
        return (mgr.get(b)?.lastActiveAt ?? 0) > (mgr.get(a)?.lastActiveAt ?? 0) ? b : a;
      }),
    start: (id) => relaunchInBackground(id, undefined, true),
    stopping: deps.stopping,
    stopped: stoppedAll ? startup.sessions.map((s) => s.id) : [],
    clearStopNote: stoppedAll ? clearStopNote : undefined,
    saveFailed: (error) =>
      log.warn('session', 'Could not save which sessions are to come back', { error }),
    startFailed: (sessionId, error) =>
      log.warn('session', 'A session did not come back', { sessionId, error }),
  });
  function clearStopNote() {
    if (deps.stopping()) return false;
    try {
      forgetStoppedAll(userData);
      return true;
    } catch (error) {
      log.warn('session', 'Could not remove the stop-all note', { error });
      return false;
    }
  }
  /** An agent goes on with its conversation, a terminal is an empty shell. Anything else would run its command again. */
  function canReturn(id: string): boolean {
    const s = mgr.get(id);
    if (
      !s ||
      s.homeMissing ||
      closing.has(id) ||
      isLive(id) ||
      starts.has(id) ||
      factsOf(id).spawn !== 'none'
    )
      return false;
    if (s.agentId.startsWith('shell:')) return true;
    const def = effectiveDef(s, registry);
    return (
      !!s.conversationRef &&
      !!def &&
      !!identity.adapterFor(s, def.command)?.capabilities.exactResume
    );
  }

  let reconciled = false;
  let markReconciled: () => void = () => {};
  const reconciledReady = new Promise<void>((r) => {
    markReconciled = r;
  });
  const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingWrites = new Set<Promise<void>>();
  function writeSync(name: string, text: string) {
    try {
      atomicWriteFileSync(file(name), text);
      return true;
    } catch (e) {
      log.error('persist', 'write failed', { file: name, error: e });
      return false;
    }
  }
  function writeAsync(name: string, text: string, failed?: () => void) {
    const pending = new Promise<void>((resolve) => {
      atomicWriteFile(file(name), text, (err) => {
        if (err) {
          failed?.();
          log.error('persist', 'write failed', { file: name, error: err });
        }
        resolve();
      });
    });
    pendingWrites.add(pending);
    void pending.then(() => pendingWrites.delete(pending));
  }
  /** D40: with restore off only what may still run is written, with its launch counter. */
  const persistedSessions = () =>
    settings().restoreSessions
      ? mgr.list()
      : mgr.list().filter((s) => factsOf(s.id).spawn !== 'none' || starts.has(s.id));
  // With restore off the held records are only in memory until reconcile says which run.
  const sessionsWriteAllowed = () =>
    sessionsWritable && (reconciled || settingsAtLoad.restoreSessions);
  const writeSessionsNow = () => {
    if (!sessionsWriteAllowed()) throw new RpcFault('unavailable', 'sessions-unavailable');
    atomicWriteFileSync(file('sessions.json'), serializeSessions(persistedSessions()));
  };
  const identity = createIdentityRegistry({
    adapters: deps.identityAdapters ?? [],
    machineId: deps.identityMachineId ?? (() => deps.instance),
    homeDir: deps.homeDir,
    session: (id) => mgr.get(id),
    save: (id, ref) => {
      const s = mgr.get(id);
      if (!s) throw new RpcFault('not_found', 'Session no longer exists');
      const previous = s.conversationRef;
      s.conversationRef = ref;
      try {
        writeSessionsNow();
      } catch (error) {
        if (previous) s.conversationRef = previous;
        else delete s.conversationRef;
        throw error;
      }
    },
    nativeRename: (id, name) => {
      mgr.rename(id, name, true, writeSessionsNow);
    },
    sync: (id, revision, status) => mgr.setNativeSync(id, revision, status),
    changed: () => changed(false),
    resumeChanged: (id) =>
      scrollback.show(id, dim('The agent continued in a different conversation.')),
    warn: (message, data) => log.warn('session', message, data),
  });
  const writers: Record<'sessions' | 'timers' | 'projects', () => string | null> = {
    sessions: () => (sessionsWriteAllowed() ? serializeSessions(persistedSessions()) : null),
    // Unloaded (restore off, before reconcile) the in-memory list is empty, not the file's.
    timers: () =>
      timersWritable && timersLoaded
        ? serializeSchedulerFile(
            { version: 2, jobs: timers.list(), episodes: monitor.episodes() },
            Date.now(),
          )
        : null,
    projects: () =>
      projectsWritable && projectsDirty ? serializeProjects(projectStore.book()) : null,
  };
  const fileOf = {
    sessions: 'sessions.json',
    timers: 'scheduler.json',
    projects: 'projects.json',
  };
  let disposed = false;
  const retrying = new Set<keyof typeof writers>();
  const schedulePersist = (what: keyof typeof writers, retry = false) => {
    if (disposed) return;
    if (persistTimers.has(what)) {
      // A change doesn't wait for the retry.
      if (retry || !retrying.has(what)) return;
      clearTimeout(persistTimers.get(what));
    }
    if (retry) retrying.add(what);
    else retrying.delete(what);
    persistTimers.set(
      what,
      setTimeout(
        () => {
          persistTimers.delete(what);
          retrying.delete(what);
          const text = writers[what]();
          if (text === null) return;
          const again = () => schedulePersist(what, true);
          // An older write cannot replace a synchronously committed space deletion.
          if (what !== 'projects') writeAsync(fileOf[what], text, again);
          else if (!writeSync(fileOf[what], text)) again();
        },
        retry ? PERSIST_RETRY_MS : PERSIST_COALESCE_MS,
      ),
    );
  };

  function noteRun(id: string, run: 'refused' | 'ran') {
    const s: StoredSession | undefined = mgr.get(id);
    if (!s?.reservedRun || s.reservedRun === run) return;
    s.reservedRun = run;
    schedulePersist('sessions');
  }
  function changed(persist = true) {
    if (persist) schedulePersist('sessions');
    queueMicrotask(() => deps.emit('sessions.changed', { sessions: views() }));
  }
  let timersChangedTimer: ReturnType<typeof setTimeout> | undefined;
  const timersState = () => ({
    schedules: timers.list().flatMap((j) => {
      const m = toTimedMessage(j);
      if (!m) return [];
      const setterName = j.setter && deps.timerSetterName?.(j.setter);
      return [{ ...m, ...(setterName && { setterName }) }];
    }),
    offer: monitor.offer(),
    jobs: timers.list().map(({ setter: _setter, ...job }) => job),
    episodes: monitor.episodes(),
  });
  const timersChanged = () => {
    if (timersChangedTimer) return;
    timersChangedTimer = setTimeout(() => {
      timersChangedTimer = undefined;
      deps.emit('timers.changed', timersState());
    }, 0);
  };
  const dataChanged = () => {
    deps.emit('data.changed', { store: 'agents', value: registry.list() });
    deps.emit('data.changed', { store: 'launchers', value: launcherHost.dtos() });
  };
  const reloadAgents = () => {
    const next = readAgentsConfig();
    const print = agentsFingerprint(next);
    const changedConfig = print !== agentsPrint;
    agentsPrint = print;
    agentBriefs.clear();
    for (const [id, source] of next.briefs) agentBriefs.set(id, source);
    launcherHost.setConfig(next.defs);
    const rescanned = launcherHost.rescan();
    if (changedConfig) deps.onConfigChanged?.('agents');
    if (changedConfig || rescanned) launchersChanged();
  };
  const launchersChanged = () => {
    startRefusals.clear();
    dataChanged();
    changed(false);
  };

  const configLaunchers: LaunchersPort = {
    list: () => ({
      launchers: launcherHost.dtos(),
      agents: registry.list().map(({ id, label }) => ({ id, label })),
    }),
    rescan: () => {
      if (launcherHost.rescan()) launchersChanged();
    },
    addCustom: (commandLine, label) => {
      const result = launcherHost.addCustom(commandLine, label);
      if (result.ok) launchersChanged();
      return result;
    },
    removeCustom: (id) => {
      const removed = launcherHost.removeCustom(id);
      if (removed) launchersChanged();
      return removed;
    },
  };

  function views(): SessionView[] {
    return mgr.list().map((s) => {
      const rest = viewFields(s);
      const naming = rest.namingState;
      if (naming?.naming === 'coupled' && isLive(s.id) && !identity.hasObserver(s.id)) {
        rest.namingUnavailableReason =
          identity.reasonUnavailable(s.id) ??
          'Agent name sync is unavailable until this conversation is relaunched.';
        rest.namingState = {
          version: naming.version,
          revision: naming.revision,
          name: naming.name,
          naming: 'decoupled',
          followTerminalTitle: false,
        };
      }
      const f = factsOf(s.id);
      const agentScope = scopes.view(s.id);
      const seq = restartSeq.get(s.id);
      const startRefusal = startRefusals.get(s.id);
      return {
        ...rest,
        // Neutral until services decorates with ServerAttention's authoritative facts.
        attentionReason: null,
        completions: 0,
        ...(exitCodes.has(s.id) ? { exitCode: exitCodes.get(s.id) ?? null } : {}),
        ...(agentScope ? { agentScope } : {}),
        ...(seq === undefined ? {} : { restartSeq: seq }),
        ...(startRefusal ? { startRefusal } : {}),
        ...(freshReplacements.has(s.id) ? { startedNewConversation: true } : {}),
        runtime: {
          generation: f.generation,
          spawn: f.spawn,
          reportedStatus: f.reportedStatus,
          lastSize: f.lastSize,
        },
      };
    });
  }

  const realKeys = new Map<string, string>();
  const probeDeps: FolderProbeDeps = {
    path,
    kind: async (p) => {
      try {
        return (await fsp.stat(p)).isDirectory() ? 'dir' : 'not-dir';
      } catch {
        return 'missing';
      }
    },
    realpath: (p) => fsp.realpath(p),
    longName: (p) => expandShortNames(p, hostShortNameDeps),
  };
  const scopes = new AgentScopeTracker({
    get: (id) => mgr.get(id),
    exists: (p) =>
      fsp.stat(p).then(
        (st) => st.isDirectory(),
        () => false,
      ),
    onChange: () => changed(false),
  });
  const sessionOps = createSessionOps({
    mgr,
    projects: projectStore,
    probe: (raw) => probeFolder(raw, probeDeps),
    realKeys,
    // Scope recompute and health on the server's own folder mutations (§Internal subscribers).
    onFoldersChanged: (id) => {
      scopes.recompute(id);
      void folders.check(id);
    },
  });
  const folders = new ServerFolderHealth({
    mgr,
    revalidate: (id, folder) => sessionOps.revalidate(id, folder),
    realKeys,
    log,
    healthChanged: (id) => scopes.recompute(id),
  });

  // see spec 2026-11-13-scheduler-auto-resume §3 "Job (persisted)": the first start migrates
  // timed-messages.json v1 and leaves it untouched for a downgrade.
  const schedulerBlob = readBlob(file('scheduler.json')) ?? null;
  const schedulerParse = (() => {
    const maxAttempts = settings().autoResumeMaxAttempts;
    if (schedulerBlob === null) {
      const v1 = parseTimedMessagesFile(readBlob(file('timed-messages.json')));
      const migrated = migrateTimedMessagesV1(v1, { maxAttempts });
      if (migrated.jobs.length > 0)
        log.info('scheduler', 'migrated timed-messages.json', { jobs: migrated.jobs.length });
      return { version: 2 as const, ...migrated };
    }
    const parsed = parseSchedulerFile(schedulerBlob, { maxAttempts });
    if (parsed.kind === 'newer')
      log.warn('scheduler', 'scheduler.json is from a newer build; not written');
    else if (
      parsed.jobs.length === 0 &&
      parsed.episodes.length === 0 &&
      schedulerBlob.trim() !== ''
    )
      log.warn('scheduler', 'scheduler.json unreadable or empty; starting with no jobs');
    return parsed;
  })();
  const timersWritable = schedulerParse.kind !== 'newer';

  const cliOf = (id: string): CliKind | null => {
    const s = mgr.get(id);
    const def = s ? effectiveDef(s, registry) : undefined;
    const a = def ? adapterFor(def, { e2e: deps.e2e }) : undefined;
    return a && (CLI_KINDS as readonly string[]).includes(a.id) ? (a.id as CliKind) : null;
  };
  const schedulerLog = {
    info: (msg: string, data?: object) => log.info('scheduler', msg, data && { ...data }),
    debug: (msg: string, data?: object) => log.debug('scheduler', msg, data && { ...data }),
    warn: (msg: string, data?: object) => log.warn('scheduler', msg, data && { ...data }),
  };
  const rules = createLimitRulesSource({
    userData: deps.userData,
    watchDirWhilePresent,
    fs: {
      read: (p) => readBlob(p) ?? null,
      writeAtomic: (p, data) => atomicWriteFileSync(p, data),
    },
    onChange: () => {
      log.info('scheduler', 'limit rules reloaded');
    },
    log: schedulerLog,
  });

  // The Scheduler asks the monitor before every resume; the monitor arms through the Scheduler.
  let monitor: ReturnType<typeof createLimitMonitor>;
  const timers = new Scheduler({
    now: () => Date.now(),
    setTimer: (ms, fn) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    isAlive: isLive,
    sessionExists: (id) => !!mgr.get(id),
    preFire: (job) => monitor.preFire(job),
    canSend: deps.canSendTimer,
    // The bare writer: timed messages submit with no gate (F8). see spec R5 for `bracketed`.
    deliver: async (job) => {
      const check = normalizeMessage(job.action.message);
      if (!check.ok) return { ok: false, reason: check.error };
      const bracketed = !!pasteModes.get(job.sessionId)?.on;
      const { text, joined } = deliverableText(check.message, bracketed);
      let refusal: 'access unavailable' | 'access ended' | undefined;
      const allowed = () => {
        const latest = accessForTimer(job, deps.canSendTimer);
        if (latest !== 'ok')
          refusal = latest === 'no_access' ? 'access ended' : 'access unavailable';
        return latest === 'ok';
      };
      const outcome = await deps.typing.submit(job.sessionId, text, {
        bracketed,
        settle: 'quiet',
        ...(job.setter !== undefined && { beforeText: allowed, beforeEnter: allowed }),
      });
      if (refusal) {
        // A withheld Enter can leave the pasted draft behind. Retrying could append it twice.
        const reason =
          refusal === 'access unavailable' && outcome === 'withheld'
            ? 'access unavailable after text'
            : refusal;
        return { ok: false, reason };
      }
      return outcome === 'submitted' ? { ok: true, joined } : { ok: false, reason: outcome };
    },
    saveNow: () => {
      flush('timers');
      timersChanged();
    },
    onChange: () => {
      schedulePersist('timers');
      timersChanged();
    },
    onFired: (ev) => {
      log.info('scheduler', 'fired', { ...ev });
      deps.emit('timers.fired', ev);
    },
    onJobFailed: (job, reason) => {
      log.warn('scheduler', 'job failed', { jobId: job.id, sessionId: job.sessionId, reason });
      monitor.onJobFailed(job, reason);
    },
    verifyMs: () => settings().autoResumeVerifyMs,
    minDelayMs: deps.e2e ? 0 : MIN_DELAY_MS,
    minIntervalMs: deps.e2e ? 0 : MIN_INTERVAL_MS,
  });
  monitor = createLimitMonitor({
    now: () => Date.now(),
    setTimer: (ms, fn) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    },
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    scheduler: timers,
    settings: () => settings(),
    sessionMode: (id) => mgr.get(id)?.autoResume,
    cliOf,
    isBusy: (id) => deps.attention.statusOf(id).busy,
    screen: async (id) => (await runtime.screen(id))?.lines ?? null,
    scanRules: (cli, rows, now) => matchLimitRules(rules.current(), cli, rows, now),
    setResumeIssue: (id, reason) => deps.attention.setResumeIssue(id, reason),
    onChange: () => {
      schedulePersist('timers');
      timersChanged();
    },
    log: schedulerLog,
  });
  const codexHome = deps.env.CODEX_HOME || join(deps.homeDir, '.codex');
  const metaCapWarned = new Set<string>();
  // see plan review B: transcript_path is agent-controlled, so the feed gap only reads under here
  const claudeHome = deps.env.CLAUDE_CONFIG_DIR || join(deps.homeDir, '.claude');
  const feedGap = createClaudeFeedGap<ReturnType<typeof setTimeout>>({
    readRange: readTranscriptRange,
    sizeOf: deps.transcriptSize ?? readTranscriptSize,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle),
    record: (sessionId, gap) => deps.observed.record(sessionId, 'claude', { gap }),
    warn: (msg, data) => log.warn('observed', msg, data && { ...data }),
  });
  // see plan T4.3: subagent calls are not in the main transcript the gap check reads
  const observeClaudePost = (sessionId: string, post: HookPost): void => {
    // A post that outlives its session's delete must not revive its gap state or write a row.
    if (!mgr.get(sessionId)) return;
    const payload = isRecord(post.payload) ? post.payload : {};
    if (post.event === 'Stop') {
      if (typeof payload.transcript_path === 'string') {
        const transcript = confineTranscriptPath(payload.transcript_path, claudeHome);
        if (transcript === null) {
          // the path is agent-supplied: log a bounded prefix, not the whole string
          log.warn(
            'observed',
            'transcript path outside the Claude projects dir; feed gap not checked',
            {
              sessionId,
              path: payload.transcript_path.slice(0, 200),
            },
          );
        } else {
          feedGap.stop(sessionId, transcript);
        }
      }
      return;
    }
    if (post.event !== 'PostToolUse' && post.event !== 'PostToolUseFailure') return;
    const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null;
    feedGap.post(sessionId, payload.agent_id !== undefined && payload.agent_id !== null, toolUseId);
    const failed = post.event === 'PostToolUseFailure';
    for (const action of claudeActionsFromPostToolUse(payload))
      deps.observed.record(sessionId, 'claude', { action, failed });
  };
  const codexWatch = deps.createCodexWatch({
    sessionsRoot: join(codexHome, 'sessions'),
    now: () => Date.now(),
    localDate: (ms) => {
      const d = new Date(ms);
      return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
    },
    watchDir,
    fs: createRolloutFs({
      onFirstLineTooLong: (file) => {
        if (metaCapWarned.has(file)) return;
        metaCapWarned.add(file);
        log.warn('scheduler', 'rollout first line over the read cap; not bound', { file });
      },
    }),
    samePath: (a, b) => folderKey(a) === folderKey(b),
    episodeOpen: (id) => monitor.episodes().some((e) => e.sessionId === id && e.state === 'open'),
    onSignal: (signal) => monitor.signal(signal),
    onPosture: (sessionId, ids) =>
      deps.observed.record(sessionId, 'codex', { postureChanged: ids }),
    onBound: (id) => monitor.onAdapterLive(id),
    onAction: (sessionId, action) => deps.observed.record(sessionId, 'codex', { action }),
    onFeed: (sessionId, state) => deps.observed.record(sessionId, 'codex', { feed: state }),
    log: schedulerLog,
  });
  const settingsAtLoad = settings();
  // With restore off, records wait for reconcile: only a live or unconfirmed one reopens (D40).
  let held: Session[] = [];
  let timersLoaded = false;
  const loadTimers = () => {
    // After the session set: a job whose session is gone is dropped at load. Episodes first, so
    // the pre-fire check of an overdue resume sees them (spec R1).
    monitor.load(schedulerParse.episodes.filter((e) => !!mgr.get(e.sessionId)));
    timers.load(schedulerParse.jobs);
    timersLoaded = true;
  };
  if (settingsAtLoad.restoreSessions) {
    mgr.restore(startup.sessions);
    loadTimers();
    for (const s of mgr.list()) void folders.check(s.id);
  } else held = startup.sessions;
  if (startup.writeSessions && sessionsWriteAllowed())
    writeSync('sessions.json', serializeSessions(persistedSessions()));

  mgr.onChange(() => changed());
  projectStore.onChange(() => {
    projectsDirty = true;
    schedulePersist('projects');
    deps.emit('data.changed', { store: 'projects', value: projectStore.list() });
  });

  // Called on every reconcile (start and each core reconnect); only the first decides what reopens.
  function adopted(terminals: readonly AdoptedTerminal[]) {
    if (!reconciled && !settingsAtLoad.restoreSessions) {
      const adoptedIds = new Set(terminals.map((t) => t.sessionId));
      const reopen = held.filter(
        (s) => adoptedIds.has(s.id) || factsOf(s.id).spawn !== 'none' || exitCodes.has(s.id),
      );
      held = [];
      mgr.restore(reopen);
      for (const s of reopen) if (exitCodes.has(s.id)) mgr.setStatus(s.id, 'exited');
      loadTimers();
      for (const s of reopen) void folders.check(s.id);
    }
    for (const t of terminals) {
      if (!mgr.get(t.sessionId)) continue;
      if (t.state === 'live') {
        setFacts(t.sessionId, {
          generation: t.generation,
          spawn: 'live',
          launchId: t.launchId,
          lastSize: t.size,
        });
        mgr.setStatus(t.sessionId, 'running');
        // A job loaded before reconcile saw no live PTY and is waiting: an adopted terminal is
        // its PTY coming back (spec §4 "Server restarted between arm and fire").
        timers.onPtyStart(t.sessionId);
        queueMicrotask(() => {
          const s = mgr.get(t.sessionId);
          if (!s || !isLive(t.sessionId) || factsOf(t.sessionId).generation !== t.generation)
            return;
          const plan = buildSessionLaunch(s, effectiveDef(s, registry), true);
          if (plan.ok) void identity.adopt(s, withServerEnv(plan.spec, deps.env, hostPlatform), t);
        });
      } else mgr.setStatus(t.sessionId, 'exited');
    }
    reconciled = true;
    markReconciled();
    comeBack.ready();
    changed();
  }

  const cwdGate = createCwdReportGate({
    stat: (p) =>
      fsp.stat(p).then(
        (st) => (st.isDirectory() ? 'dir' : 'file'),
        () => null,
      ),
    userRoots: (id) => {
      const s = mgr.get(id);
      return s ? userRootsOf(s, pathOpts) : null;
    },
    // Only `cwd`; the sub-repo follow is the app's, from this field (D39).
    accept: (id, cwd) => mgr.setCwd(id, cwd),
    ...pathOpts,
  });

  const endEpisode = (id: string) => {
    cwdScanners.delete(id);
    cwdGate.drop(id);
    pasteModes.delete(id);
  };

  const onData = (id: string, chunk: string) => {
    if (!mgr.get(id)) return;
    // see spec R2: every session, so a scheduled paste knows whether to bracket.
    pasteModes.set(id, trackBracketedPaste(pasteModes.get(id) ?? PASTE_MODE_OFF, chunk));
    if (scopes.tracks(id)) scopes.output(id, chunk);
    monitor.onData(id);
    if (settings().trackCwd) {
      let scanner = cwdScanners.get(id);
      if (!scanner) {
        scanner = new CwdScanner();
        cwdScanners.set(id, scanner);
      }
      const cwd = scanner.push(chunk);
      // Every report goes through the gate: it must supersede an older one still being stat'ed.
      if (cwd !== null) cwdGate.report(id, cwd);
    }
  };

  const current = (id: string, generation: number) => factsOf(id).generation === generation;
  const onRuntime = (e: RuntimeEvent) => {
    switch (e.type) {
      case 'data':
        if (current(e.sessionId, e.generation)) onData(e.sessionId, e.data);
        return;
      // hc's synthetic screen carries the program's modes: a CLI that switched bracketed paste
      // on at startup, or before a server restart, says so only here (spec R2).
      case 'paint':
        if (current(e.sessionId, e.generation))
          pasteModes.set(
            e.sessionId,
            // A paint is a full synthetic screen (terminal-runtime.ts): its modes are the truth.
            trackBracketedPaste(PASTE_MODE_OFF, e.data),
          );
        return;
      case 'spawned':
        noteRun(e.sessionId, 'ran');
        if (current(e.sessionId, e.generation)) identity.activate(e.sessionId);
        setFacts(e.sessionId, {
          generation: e.generation,
          spawn: 'live',
          lastSize: e.size,
          reportedStatus: null,
        });
        if (mgr.get(e.sessionId)?.status !== 'running') mgr.setStatus(e.sessionId, 'running');
        comeBack.running(e.sessionId, e.resumed === true);
        return;
      case 'unconfirmed':
        setFacts(e.sessionId, {
          generation: e.generation,
          spawn: 'unconfirmed',
          launchId: e.launchId,
        });
        return;
      case 'exit': {
        if (!current(e.sessionId, e.generation)) {
          const persisted = mgr.get(e.sessionId) ?? held.find((s) => s.id === e.sessionId);
          if (
            factsOf(e.sessionId).generation !== null ||
            !persisted ||
            lastGenerationOf(persisted) !== e.generation
          )
            return;
          setFacts(e.sessionId, { generation: e.generation });
        }
        if (e.reason === 'exited') noteRun(e.sessionId, 'ran');
        const resumeFailed = e.reason === 'exited' && identity.awaitingResume(e.sessionId);
        identity.close(e.sessionId);
        log.info('pty', 'exit', {
          sessionId: e.sessionId,
          code: e.code,
          reason: e.reason,
          ...(e.cause ? { cause: e.cause } : {}),
        });
        exitCodes.set(e.sessionId, e.code);
        setFacts(e.sessionId, { spawn: 'none', reportedStatus: null });
        const comesBack = comeBack.exit(e.sessionId, e);
        const shellMayHaveLostHolder =
          e.cause === 'signaled' &&
          returnEnabled() &&
          mgr.get(e.sessionId)?.agentId.startsWith('shell:');
        // A restored session stays stale (F1.4.5) unless its agent quit on its own: a leftover kill
        // from Conduit's own stop, or a vanished PTY, must not read as "the agent exited" (CON-138).
        if (resumeFailed) recordResumeRefusal(e.sessionId, 'resume-unconfirmed');
        // Never 'exited' then: the app closes an exited shell.
        else if (comesBack || shellMayHaveLostHolder) mgr.setStatus(e.sessionId, 'stale');
        else if (mgr.get(e.sessionId)?.status === 'running' || e.reason === 'exited') {
          mgr.setStatus(e.sessionId, 'exited');
        }
        endEpisode(e.sessionId);
        scopes.ended(e.sessionId);
        monitor.onPtyExit(e.sessionId, e.reason);
        if (e.reason === 'exited') codexWatch.untrack(e.sessionId);
        // Only a program that quit on its own: a kill from Conduit's own stop must not delete it.
        if (!resumeFailed && e.reason === 'exited' && mgr.get(e.sessionId)?.closeWhenDone) {
          deps.closeWhenDone(e.sessionId).catch((err: unknown) =>
            log.warn('session', 'closeWhenDone close failed', {
              sessionId: e.sessionId,
              error: err,
            }),
          );
        }
        return;
      }
      case 'status': {
        const before = factsOf(e.sessionId).reportedStatus;
        const after = e.status;
        // Attention publishes text on its own cadence, and nothing shows progress.
        const stateChanged =
          before?.state !== after?.state ||
          before?.app !== after?.app ||
          (before?.state === 'blocked' && before.kind) !==
            (after?.state === 'blocked' && after.kind);
        setFacts(e.sessionId, { reportedStatus: after }, stateChanged);
        return;
      }
      case 'size':
        setFacts(e.sessionId, { lastSize: e.size });
        return;
      case 'title':
        mgr.applyTitle(e.sessionId, e.title);
        return;
      default:
        return;
    }
  };
  const unsubscribe = runtime.on(onRuntime);
  // see spec R3 / R13: the monitor decides whether a busy edge counts as a resumed turn.
  const unwatchBusy = deps.attention.onChange(() => {
    for (const session of mgr.list())
      monitor.onBusy(session.id, deps.attention.statusOf(session.id).busy);
  });

  /** The single producer; persisted before the run, so a restart never reuses a generation. */
  function allocateLaunch(id: string, intent?: NativeLaunchIntent): LaunchIds {
    const s = mgr.get(id);
    if (!s) throw new RpcFault('not_found', 'Session no longer exists');
    if (!sessionsWriteAllowed()) throw new RpcFault('unavailable', 'sessions-unavailable');
    const persisted = s as StoredSession;
    const previous = persisted.lastGeneration;
    const previousNative = persisted.nativeLaunch;
    const counter: PersistedLaunchCounter = { lastGeneration: lastGenerationOf(s) + 1 };
    const ids = { generation: counter.lastGeneration, launchId: randomBytes(16).toString('hex') };
    Object.assign(s, counter);
    if (intent) {
      const evidence: NativeLaunchEvidence = { version: 1, ...ids, preparedAt: Date.now(), intent };
      persisted.nativeLaunch = evidence;
    }
    try {
      atomicWriteFileSync(file('sessions.json'), serializeSessions(persistedSessions()));
    } catch (e) {
      if (previous === undefined) delete persisted.lastGeneration;
      else persisted.lastGeneration = previous;
      if (previousNative === undefined) delete persisted.nativeLaunch;
      else persisted.nativeLaunch = previousNative;
      log.error('persist', 'write failed', { file: 'sessions.json', error: e });
      throw new RpcFault('unavailable', 'sessions-unavailable');
    }
    return ids;
  }

  /**
   * The ring before the live launch, then a screen of newlines: hc's history paint opens by
   * erasing the screen in place, which would wipe the replay's last screen otherwise.
   */
  const earlierRuns = (id: string): FirstPaint | undefined => {
    const before = settings().scrollbackPersistence ? scrollback.replayBeforeLaunch(id) : null;
    if (!before) return undefined;
    const rows = (requestedSizes.get(id) ?? deps.lastSizeOf(id))?.rows ?? HC_DEFAULT_ROWS;
    return composePrelude(before, scrollbackReplayPadding(rows));
  };

  const attachResult = (id: string): SessionStartResult | undefined => {
    const t = runtime.get(id);
    if (t?.state !== 'live') return undefined;
    const prelude = earlierRuns(id);
    return {
      ok: true,
      target: t.target,
      generation: t.generation,
      spawned: false,
      ...(prelude ? { prelude } : {}),
    };
  };

  /** What answers a start without spawning; run again after the first reconcile, which may change it. */
  const preflight = (id: string, retry: boolean): SessionStartResult | undefined => {
    // A live session still attaches while stopping: a restart's settle leaves it running.
    const live = attachResult(id);
    if (live) return live;
    if (deps.stopping()) return { ok: false, refusal: { reason: 'server_stopping' } };
    const f = factsOf(id);
    if (f.spawn === 'unconfirmed' && f.launchId && !retry)
      return { ok: false, refusal: { reason: 'spawn_unconfirmed', launchId: f.launchId } };
    return undefined;
  };

  function start(
    id: string,
    retry: boolean,
    startNew = false,
    beforeSpawn?: () => boolean,
    automatic = false,
  ): Promise<SessionStartResult> {
    if (closing.has(id))
      return Promise.reject(new RpcFault('not_found', 'Session no longer exists'));
    const inFlight = starts.get(id);
    if (inFlight) {
      const relaunching = pendingRelaunchMarker.has(id);
      return inFlight.then(
        (r) => attachResult(id) ?? r,
        (error: unknown) => {
          if (automatic || !(error instanceof ReturnCanceled)) throw error;
          // Canceling the automatic attempt cleared the marker before the manual retry.
          if (relaunching && mgr.get(id) && !closing.has(id)) pendingRelaunchMarker.add(id);
          return start(id, retry, startNew, beforeSpawn);
        },
      );
    }
    if (!mgr.get(id)) return Promise.reject(new RpcFault('not_found', 'Session no longer exists'));
    const early = preflight(id, retry);
    if (early) return Promise.resolve(early);
    const run = coldStart(id, retry, startNew, beforeSpawn, automatic).finally(() =>
      starts.delete(id),
    );
    starts.set(id, run);
    return run;
  }

  /** `mode: 'view'`: a live session attaches; any other is shown its stored output, never spawned. */
  async function view(id: string): Promise<SessionStartResult> {
    // Before the first reconcile, or under a start in flight, a live terminal isn't known yet.
    await reconciledReady;
    // Whoever asked for that start gets its error; here only its end counts.
    await starts.get(id)?.catch(() => undefined);
    if (!mgr.get(id)) throw new RpcFault('not_found', 'Session no longer exists');
    const live = attachResult(id);
    if (live) return live;
    const history = settings().scrollbackPersistence ? scrollback.replayForView(id) : null;
    return {
      ok: true,
      viewed: { exitCode: exitCodes.get(id) ?? null },
      prelude: history ?? { data: '', replay: [] },
    };
  }

  async function ended(id: string) {
    if (!mgr.get(id)) return null;
    const shown = await view(id);
    if (!shown.ok || !('viewed' in shown)) return null;
    const { data, replay } = shown.prelude;
    const { cols, rows } = replay.at(-1)?.geometry ?? deps.lastSizeOf(id) ?? { cols: 80, rows: 24 };
    return { screen: data, size: { cols, rows }, code: shown.viewed.exitCode };
  }

  const refuseStart = (id: string, text: string) => {
    scrollback.show(id, dim(text));
    pendingRelaunchMarker.delete(id);
    // Nothing runs, so never 'exited': the app auto-closes an exited shell.
    mgr.setStatus(id, 'stale');
  };

  function recordResumeRefusal(
    id: string,
    problem: ResumeRefusalReason,
  ): ConversationResumeRefusal {
    const existing = startRefusals.get(id);
    if (existing?.reason === 'conversation-resume' && existing.problem === problem) return existing;
    const refusal: ConversationResumeRefusal = {
      reason: 'conversation-resume',
      problem,
      refusalId: randomBytes(16).toString('hex'),
    };
    startRefusals.set(id, refusal);
    refuseStart(id, "Can't resume this conversation.");
    changed(false);
    return refusal;
  }

  const buildSessionLaunch = (
    session: Session,
    def: AgentDefinition | undefined,
    resume: boolean,
  ) => {
    const roots = presentRoots(session);
    const refCwd = resume ? session.conversationRef?.scope.cwd : undefined;
    const cwd =
      refCwd && isInsideAnyRealRoot(refCwd, [session.home, ...roots]) ? refCwd : session.cwd;
    return buildLaunchSpec({
      def,
      cwd,
      home: session.home,
      homeMissing: !!session.homeMissing,
      roots,
      exists: existsSync,
      resolveCommand,
      platform: hostPlatform,
    });
  };

  async function coldStart(
    id: string,
    retry: boolean,
    startNew: boolean,
    beforeSpawn?: () => boolean,
    automatic = false,
  ): Promise<SessionStartResult> {
    // Until the first reconcile a running terminal or an unconfirmed launch of this session is not
    // known yet, and spawning would start a second run of it.
    await reconciledReady;
    if (automatic && !returnWanted(id)) throw new ReturnCanceled();
    if (!mgr.get(id)) throw new RpcFault('not_found', 'Session no longer exists');
    const early = preflight(id, retry);
    if (early) return early;
    // A restored session's first health check may still be marking missing folders.
    await folders.pending(id);
    // A session restored at start launches before the MCP endpoint listens; it waits, bounded.
    const opening = mgr.get(id);
    const openingDef = opening && effectiveDef(opening, registry);
    await deps.launch.whenLaunchReady(
      !!opening &&
        !!openingDef &&
        identity.adapterFor(opening, openingDef.command)?.id === 'claude',
    );
    if (automatic && !returnWanted(id)) throw new ReturnCanceled();
    const s = mgr.get(id);
    if (!s) throw new RpcFault('not_found', 'Session no longer exists');
    const previousRefusal = startRefusals.get(id);
    if (previousRefusal?.reason === 'conversation-resume' && !retry && !startNew)
      return { ok: false, refusal: previousRefusal };
    if (startRefusals.delete(id)) changed(false);
    // Neutralized history of the previous process, before the plan check as today, so a refused
    // start still shows it. Once per start: each call records the replay's tail in the ring.
    const replay = settings().scrollbackPersistence ? scrollback.replayForColdStart(id) : null;
    const history = replay?.data ? replay : undefined;
    const refused = (
      refusal: Extract<SessionStartResult, { ok: false }>['refusal'],
      prelude: FirstPaint | undefined = history,
    ): SessionStartResult => ({ ok: false, refusal, ...(prelude ? { prelude } : {}) });
    if (s.agentId === COMMAND_AGENT_ID && !s.command) {
      refuseStart(id, "can't start: the saved command is invalid");
      log.warn('pty', 'refused', { sessionId: id, reason: 'command-invalid' });
      return refused({ reason: 'command-invalid' });
    }
    const def = effectiveDef(s, registry);
    const canResume = !!def && !!identity.adapterFor(s, def.command)?.capabilities.exactResume;
    const plan = buildSessionLaunch(s, def, !startNew && canResume);
    if (!plan.ok) {
      const why =
        plan.reason === 'unresolvable'
          ? `${plan.command} not found`
          : `home folder ${s.home} is missing`;
      refuseStart(id, `can't start: ${why}`);
      log.warn('pty', 'refused', { sessionId: id, reason: plan.reason, home: s.home });
      if (plan.reason === 'home-missing') {
        // Re-checks the folders, so a home that has come back clears and the next start works.
        void folders.check(id);
        return refused({ reason: 'home-missing' });
      }
      const refusal: StartRefusal = { reason: 'unresolvable', command: plan.command };
      startRefusals.set(id, refusal);
      changed(false);
      return refused(refusal);
    }
    for (const root of plan.skippedAddDirRoots)
      log.warn('pty', 'add-dir skipped', { sessionId: id, root });
    let spec = withServerEnv(plan.spec, deps.env, hostPlatform);
    if (settings().trackCwd) {
      const aug = cwdReportingAugmentation(def?.id ?? s.agentId, spec.args, spec.env);
      if (aug?.args) spec = { ...spec, args: [...spec.args, ...aug.args] };
      if (aug?.env) spec = { ...spec, env: { ...spec.env, ...aug.env } };
    }
    const refuseNative = (problem: NativeLaunchFailure): SessionStartResult => {
      startRefusals.set(id, { reason: 'native_permissions', problem });
      refuseStart(id, `can't start: ${NATIVE_LAUNCH_REFUSAL_MESSAGES[problem]}`);
      changed(false);
      return refused({ reason: 'native_permissions', problem });
    };
    const refuseResume = (problem: ResumeRefusalReason, paint = history) =>
      refused(recordResumeRefusal(id, problem), paint);
    const adapter = identity.adapterFor(s, spec.command);
    const launchPlan = planSessionLaunch({
      live: false,
      startNew,
      canResume: !!adapter?.capabilities.exactResume,
      ...(s.conversationRef ? { ref: s.conversationRef } : {}),
    });
    const ref = launchPlan.kind === 'resume' ? launchPlan.ref : undefined;
    const replacesPrevious = !ref && (lastGenerationOf(s) > 0 || restoredSessions.has(id));
    const codexBatch = adapter?.id === 'codex' && batchGuarded(hostPlatform, spec.command);
    if (ref && codexBatch) return refuseResume('resume-unsupported');
    const freshNamingIssue =
      !ref && adapter
        ? codexBatch
          ? 'Agent name sync is unavailable for this Windows batch launcher.'
          : identity.hasIdentityConflict(adapter, spec.args)
            ? 'Agent name sync is unavailable because this launcher sets its own conversation options.'
            : undefined
        : undefined;
    if (ref && adapter) {
      const problem = await identity.check(adapter, ref, spec);
      if (automatic && !returnWanted(id)) throw new ReturnCanceled();
      if (problem) return refuseResume(problem);
    }
    const native = def ? deps.launch.prepareNativeLaunch(id, def, spec) : undefined;
    if (native?.ok === false) return refuseNative(native.problem);

    let ids: LaunchIds;
    try {
      ids = allocateLaunch(id, native?.intent);
    } catch (error) {
      if (native?.intent && error instanceof RpcFault && error.kind === 'unavailable')
        return refuseNative('save-failed');
      throw error;
    }
    if (def && native) spec = deps.launch.prepareLaunch(id, def, native.spec, ids);
    // brief --add-dir is not a session root (role-brief spec §3.2)
    const scopeArgs = spec.args;
    const brief = ref ? undefined : roleBriefs.prepareSpawn(id, def, spec);
    if (brief) spec = brief.spec;
    if (freshNamingIssue) {
      identity.disable(id, freshNamingIssue);
    } else if (adapter) {
      try {
        const prepared = await identity.prepare(s, spec, ids, adapter, ref);
        const unsafeArgs =
          batchGuarded(hostPlatform, prepared.spec.command) &&
          prepared.spec.args.some((arg) => !spec.args.includes(arg) && firstCmdMetachar(arg));
        if (unsafeArgs) {
          if (ref) {
            identity.close(id);
            brief?.commit(false);
            return refuseResume('resume-argv-conflict');
          }
          identity.disable(id, 'Agent name sync could not pass this name to the Windows launcher.');
        } else {
          spec = prepared.spec;
        }
      } catch (error) {
        if (automatic && !returnWanted(id)) {
          identity.close(id);
          brief?.commit(false);
          throw new ReturnCanceled();
        }
        log.warn('session', 'agent launch preparation failed', {
          sessionId: id,
          error,
        });
        if (ref) {
          brief?.commit(false);
          return refuseResume('resume-check-unavailable');
        }
        identity.disable(id, 'Agent name sync could not start with this launcher.');
      }
    }
    const canceled = automatic && !returnWanted(id);
    const unavailable = closing.has(id) || !mgr.get(id);
    if (canceled || unavailable || deps.stopping()) {
      identity.close(id);
      brief?.commit(false);
      if (canceled) throw new ReturnCanceled();
      if (unavailable) throw new RpcFault('not_found', 'Session no longer exists');
      return refused({ reason: 'server_stopping' });
    }
    if (beforeSpawn && !beforeSpawn()) {
      identity.close(id);
      brief?.commit(false);
      throw new RpcFault('refused', 'Remote grant expired during preparation');
    }
    for (const banner of brief?.banners ?? []) scrollback.show(id, banner);
    log.info('pty', 'spawn', {
      sessionId: id,
      agentId: s.agentId,
      command: spec.command,
      cwd: spec.cwd,
    });
    const labels: ConduitLabels = {
      'conduit.session': id,
      'conduit.instance': deps.instance,
      'conduit.generation': String(ids.generation),
      'conduit.launch': ids.launchId,
      'conduit.role': 'session',
    };
    // From here the data subscribers read this generation's output, from a clean episode: its
    // first bytes may arrive before the spawn resolves.
    setFacts(id, { generation: ids.generation, launchId: ids.launchId });
    endEpisode(id);
    exitCodes.delete(id);
    // Claude's visible scope is read off the final args, so a user's own --add-dir counts.
    if (plan.addDir) scopes.captured(id, scopeFromSpawnArgs(spec.cwd, scopeArgs, resolve, s));
    // Composed before the spawn: the child's first output may reach the ring before the reply.
    const recordedRows = history?.replay.findLast((r) => r.geometry)?.geometry?.rows;
    const rows = (requestedSizes.get(id) ?? deps.lastSizeOf(id))?.rows ?? HC_DEFAULT_ROWS;
    const marker = spawnPrelude(rows, {
      relaunched: pendingRelaunchMarker.delete(id),
      replayed: !!history,
      ...(recordedRows === undefined ? {} : { recordedRows }),
    });
    const prelude = composePrelude(history, marker);
    // In the ring before the child's first output; the app writes it from the prelude, so no show.
    // A refused spawn leaves it there too, and every refusal below returns it in the prelude, so
    // ring and pane agree (lead decision, w4 round 3 SF2).
    if (marker) scrollback.record(id, marker);
    const launchAt = Date.now();
    const result = await runtime.spawn(id, spec, labels, ids).catch((error: unknown) => {
      identity.close(id);
      brief?.commit(false);
      throw error;
    });
    brief?.commit(result.ok && 'terminal' in result);
    if (!(result.ok && 'terminal' in result)) scopes.ended(id);
    if (!result.ok) {
      if (result.refusal.reason !== 'spawn_unconfirmed') identity.close(id);
      const { refusal } = result;
      if (!mgr.get(id)) {
        // Closed mid-spawn: the close found nothing to discard yet.
        if (refusal.reason === 'spawn_unconfirmed')
          await runtime.discardLaunch(id, refusal.launchId);
        facts.delete(id);
        throw new RpcFault('not_found', 'Session no longer exists');
      }
      if (ref && refusal.reason === 'spawn_unconfirmed') {
        identity.close(id);
        await runtime.discardLaunch(id, refusal.launchId);
        setFacts(id, { spawn: 'none' });
        return refuseResume('resume-unconfirmed', prelude);
      }
      if (refusal.reason === 'spawn_failed') {
        // hc refused the run: a can't-start like a missing command. C2 has no spawn_failed refusal,
        // so the result maps to `unresolvable`; the view's startRefusal stays unset, since its
        // panel reads "not found" and hc's message says what really failed.
        setFacts(id, { spawn: 'none' });
        endEpisode(id);
        if (ref) return refuseResume('resume-unconfirmed', prelude);
        refuseStart(id, `can't start: ${refusal.message}`);
        log.warn('pty', 'refused', {
          sessionId: id,
          reason: 'spawn_failed',
        });
        // The marker is already in the ring, so the pane is shown it too.
        return refused({ reason: 'unresolvable', command: spec.command }, prelude);
      }
      if (refusal.reason === 'spawn_unconfirmed')
        setFacts(id, { spawn: 'unconfirmed', launchId: refusal.launchId });
      scrollback.show(
        id,
        dim(
          refusal.reason === 'spawn_unconfirmed'
            ? 'launch unconfirmed: retry or discard it'
            : 'Conduit is stopping',
        ),
      );
      return refused(refusal, prelude);
    }
    if (replacesPrevious) freshReplacements.add(id);
    else freshReplacements.delete(id);
    if ('finished' in result) {
      identity.close(id);
      if (ref) return refuseResume('resume-unconfirmed', prelude);
      startRefusals.delete(id);
      exitCodes.set(id, result.finished.exitCode);
      setFacts(id, { spawn: 'none' });
      mgr.setStatus(id, 'exited');
      endEpisode(id);
      // W6 already put the output in the ring; a second replay would record the tail twice.
      const final = composePrelude(prelude, result.finished.output) ?? { data: '', replay: [] };
      return { ok: true, finished: result.finished, prelude: final };
    }
    const { terminal } = result;
    if (!mgr.get(id)) {
      await runtime.kill(id);
      throw new RpcFault('not_found', 'Session no longer exists');
    }
    identity.activate(id);
    const earlyExit = startRefusals.get(id);
    if (earlyExit?.reason === 'conversation-resume') return refused(earlyExit, prelude);
    setFacts(id, { generation: terminal.generation, spawn: 'live', lastSize: terminal.size });
    startRefusals.delete(id);
    mgr.setStatus(id, 'running');
    mgr.touch(id);
    // A message written into a shell that has not printed its prompt is lost: settle first.
    timers.onPtyStart(id);
    const cli = cliOf(id);
    if (cli === 'codex') {
      codexWatch.untrack(id);
      codexWatch.track(id, { cwd: spec.cwd, launchAt, ids });
    }
    // The host injected Claude's hooks for this launch (its own settings file, not a user's
    // --settings): they speak for the session (spec R13).
    monitor.onLaunch(id);
    const settingsAt = spec.args.indexOf('--settings');
    if (
      cli === 'claude' &&
      settingsAt >= 0 &&
      spec.args[settingsAt + 1] === claudeSettingsFileOf(join(userData, 'conduit-mcp'), id)
    )
      monitor.onAdapterLive(id);
    return {
      ok: true,
      target: terminal.target,
      generation: terminal.generation,
      spawned: true,
      ...(prelude ? { prelude } : {}),
    };
  }

  async function prepareOpen(rawHome: string, roots: unknown) {
    const home = await probeDeps.longName(rawHome);
    try {
      realKeys.set(folderKey(home), folderKey(await probeDeps.realpath(home)));
    } catch {
      // Gone again after the stat: its key stays lexical-only, like a folder first seen missing.
    }
    const initial = await sessionOps.resolveInitialRoots(home, roots);
    return { home, initial };
  }

  interface CreateInput {
    agentId: string;
    home: string;
    name?: string;
    roots?: unknown;
    projectId?: unknown;
    brief: BriefRequest | undefined;
    command?: SessionCommand;
    openedBy?: SessionOpener;
    lockTitle?: boolean;
    closeWhenDone?: boolean;
    model?: string;
    reserved?: StartReservation;
    ownersOnly?: boolean;
    opener: { sessionId?: string; focus: boolean };
  }

  async function create(
    i: CreateInput,
    prepared?: Awaited<ReturnType<typeof prepareOpen>>,
  ): Promise<{ sessionId: string; droppedRoots: DroppedRoot[] } | { error: string }> {
    const def = effectiveDef({ agentId: i.agentId, command: i.command }, registry);
    if (!def) return { error: 'unknown_agent' };
    const { home, initial } = prepared ?? (await prepareOpen(i.home, i.roots));
    const projectId =
      typeof i.projectId === 'string' && projectStore.has(i.projectId) ? i.projectId : undefined;
    // The caller may lose access during folder and message checks.
    if (i.reserved) {
      if (!i.reserved.guard() || deps.stopping()) throw new RpcFault('refused', 'access-ended');
      if (mgr.get(i.reserved.sessionId))
        throw new RpcFault('conflict', 'Session ID already in use');
      if (i.projectId && !projectId) throw new RpcFault('not_found', 'space-missing');
    }
    const c = roleBriefs.beginCreate({
      def,
      request: i.brief,
      dialog: true,
      ...optional('reservedId', i.reserved?.sessionId),
    });
    if (!c.ok) return { error: c.error };
    let id: string;
    try {
      id = mgr.create(def.id, home, {
        roots: initial.roots,
        missingRoots: initial.missing,
        ...(projectId ? { projectId } : {}),
        ...(i.name !== undefined ? { name: i.name } : {}),
        ...(i.command ? { command: i.command } : {}),
        ...(i.openedBy ? { openedBy: i.openedBy } : {}),
        ...(i.lockTitle ? { lockTitle: true } : {}),
        ...(i.closeWhenDone ? { closeWhenDone: true } : {}),
        ...(i.model !== undefined ? { model: i.model } : {}),
        id: c.id,
        ...(c.brief ? { brief: c.brief } : {}),
      }).id;
    } catch (err) {
      c.rollback();
      throw err;
    }
    const made: StoredSession | undefined = mgr.get(id);
    if (made && i.ownersOnly) made.ownersOnly = true;
    if (made && i.reserved) made.reservedRun = 'new';
    if (made && i.reserved?.sender) made.startedBy = i.reserved.sender.person;
    // A person's open counts as launcher usage; an MCP open never does. The app ranks the pills
    // from the last launchers push, so a bump is one.
    if (!i.openedBy && i.reserved?.sender?.via !== 'agent') {
      launcherHost.bump(def.id);
      deps.emit('data.changed', { store: 'launchers', value: launcherHost.dtos() });
    }
    // Synchronous with the create: the coalesced sessions.changed that lists it comes later.
    deps.emit('sessions.opened', {
      sessionId: id,
      ...(i.opener.sessionId ? { openerSessionId: i.opener.sessionId } : {}),
      focus: i.opener.focus,
    });
    void folders.check(id);
    return { sessionId: id, droppedRoots: initial.dropped };
  }

  function placementConfirmation(value: unknown): PlacementConfirm {
    if (value === undefined) return { guests: [], rules: [] };
    const ids = (input: unknown): input is string[] =>
      Array.isArray(input) && input.every((entry) => typeof entry === 'string');
    if (
      !value ||
      typeof value !== 'object' ||
      !('guests' in value) ||
      !ids(value.guests) ||
      !('rules' in value) ||
      !ids(value.rules)
    ) {
      throw new RpcFault('invalid', 'Expected confirmed person and rule ids');
    }
    return { guests: value.guests, rules: value.rules };
  }

  /** An agent here can start one through the network too; it is still a local parent. */
  function agentOpener({ device, session }: Extract<Principal, { via: 'agent' }>): SessionOpener {
    return device === deps.parents.here()
      ? { handle: mgr.get(session)?.mcpHandle ?? session, sessionId: session }
      : { handle: session, machineId: device };
  }

  async function createFromApp(
    p: Record<string, unknown>,
    /** Over this computer's pipe. Anyone else's message must name them, or the agent takes it for its owner's. */
    local = true,
    reserved?: StartReservation,
    ownersOnly = false,
  ): Promise<ServerMethods['sessions.create']['result']> {
    if (deps.stopping()) throw new RpcFault('server_stopping', 'Conduit is stopping');
    const asked = str(p, 'agentId');
    const home = str(p, 'home');
    // Another machine's client knows a CLI by name, not by this machine's launcher id.
    const registered = () => registeredIdFor(asked, (id) => registry.get(id)?.id);
    // A program installed since the last scan is already offered to others (agent-programs.ts).
    if (asked !== COMMAND_AGENT_ID && registered() === undefined && launcherHost.rescan())
      launchersChanged();
    const agentId = asked === COMMAND_AGENT_ID ? asked : registered();
    if (agentId === undefined) throw new RpcFault('invalid', 'unknown-agent');
    // Only existence is checked: a filesystem-root home stays openable.
    const kind = await probeDeps.kind(home);
    if (kind !== 'dir')
      throw new RpcFault('invalid', kind === 'missing' ? 'home-missing' : 'invalid-path');
    // A present but malformed brief is refused, not read as absent ("the agent's brief").
    const brief = parseBriefRequest(p.brief);
    if (p.brief !== undefined && brief === undefined)
      throw new RpcFault('invalid', 'brief-invalid');
    const canReceiveRefusal = p.confirm !== undefined;
    const confirmed = placementConfirmation(p.confirm);
    const prepared = await prepareOpen(home, p.roots);
    const projectId =
      typeof p.projectId === 'string' && projectStore.has(p.projectId) ? p.projectId : null;
    if (!local && typeof p.projectId === 'string' && projectId === null)
      throw new RpcFault('not_found', 'space-missing');
    const by = reserved?.sender;
    const refusal = deps.placementRefusal(null, projectId, confirmed, by);
    const agreed = refusal ? [] : deps.placementAgreed(null, projectId, confirmed, by);
    if (refusal) {
      if (canReceiveRefusal) return { refusal };
      if (refusal.reason === 'links-unavailable')
        throw new RpcFault('unavailable', refusal.message);
      throw new RpcFault('needs_confirmation', 'Confirm the change in space access first');
    }
    const command = coerceSessionCommand(p.command);
    const model = p.model === undefined ? undefined : coerceModel(p.model);
    if (p.model !== undefined) {
      const def = effectiveDef({ agentId, command }, registry);
      if (!model || !def || !modelFlagOf(def)) throw new RpcFault('invalid', 'model-unsupported');
    }
    const messageTo =
      p.firstMessage === undefined ? undefined : effectiveDef({ agentId, command }, registry);
    if (messageTo) {
      if (!local && !reserved) throw new RpcFault('refused', 'messaging-off');
      const refused = await deps.firstMessage.refusal(messageTo, p.firstMessage);
      if (refused) throw new RpcFault('refused', refused);
    }
    const placement = p.placement as { nearSessionId?: unknown; focus?: unknown } | undefined;
    const r = await create(
      {
        agentId,
        home,
        ...(typeof p.name === 'string' ? { name: p.name } : {}),
        roots: p.roots,
        projectId,
        brief,
        ...optional('command', command),
        ...optional('model', model),
        // The app's opener is always local: only the server's routed-call path names a remote one.
        ...optional(
          'openedBy',
          reserved?.sender?.via === 'agent'
            ? agentOpener(reserved.sender)
            : reserved?.remote
              ? undefined
              : coerceLocalOpenedBy(p.openedBy),
        ),
        ...optional('reserved', reserved),
        ownersOnly,
        opener: {
          ...(typeof placement?.nearSessionId === 'string'
            ? { sessionId: placement.nearSessionId }
            : {}),
          focus: placement?.focus !== false,
        },
      },
      prepared,
    );
    if ('error' in r)
      throw new RpcFault(r.error === 'unknown_agent' ? 'invalid' : 'refused', r.error);
    if (projectId !== null)
      deps.placed(r.sessionId, projectId, agreed, by?.via === 'client' ? [] : confirmed.guests);
    if (!messageTo) return r;
    const messageError = await deps.firstMessage.send(
      r.sessionId,
      messageTo,
      str(p, 'firstMessage'),
      reserved?.sender,
    );
    return messageError === null ? r : { ...r, messageError };
  }

  async function openSession(req: McpOpenRequest): Promise<DomainOpenOutcome> {
    if (deps.stopping())
      return { ok: false, code: 'server_stopping', message: 'Conduit is stopping' };
    // A remote lead has no session here, so there is no caller session to place beside.
    const caller = req.callerSessionId === null ? undefined : mgr.get(req.callerSessionId);
    const command = req.launch.kind === 'command' ? req.launch.command : undefined;
    const agentId = req.launch.kind === 'agent' ? req.launch.agentId : COMMAND_AGENT_ID;
    const r = await create({
      agentId,
      home: req.home,
      ...(req.label !== undefined ? { name: req.label } : {}),
      projectId: caller?.projectId,
      // A command has no brief to deliver; an agent gets its definition's default.
      brief: command ? { kind: 'none' } : undefined,
      ...(command ? { command } : {}),
      openedBy: req.openedBy,
      lockTitle: req.lockTitle,
      closeWhenDone: req.closeWhenDone,
      ...(req.model !== undefined ? { model: req.model } : {}),
      opener: {
        ...(req.callerSessionId === null ? {} : { sessionId: req.callerSessionId }),
        focus: req.focus,
      },
    });
    if ('error' in r) {
      return r.error === 'unknown_agent'
        ? { ok: false, code: 'unknown_agent', message: `unknown agent: ${agentId}` }
        : { ok: false, code: 'brief_unavailable', message: r.error };
    }
    // It gets no more than whoever opened it.
    mgr.setRulesFrom(r.sessionId, caller?.rulesFrom);
    if (caller?.projectId) deps.openedBeside(r.sessionId, caller.id, caller.projectId);
    // Windowless spawn (F3): hc's default size until an app asks for one.
    const started = await start(r.sessionId, false).catch((e: unknown) => {
      log.warn('session', 'MCP open start failed', { sessionId: r.sessionId, error: e });
      return undefined;
    });
    if (started && !started.ok) {
      if (started.refusal.reason === 'spawn_unconfirmed')
        return {
          ok: false,
          code: 'spawn_unconfirmed',
          message: 'The launch could not be confirmed; close this session before opening another',
          sessionId: r.sessionId,
        };
      if (started.refusal.reason === 'native_permissions')
        return {
          ok: false,
          code: 'open_failed',
          message: NATIVE_LAUNCH_REFUSAL_MESSAGES[started.refusal.problem],
          sessionId: r.sessionId,
        };
      if (started.refusal.reason === 'server_stopping')
        return { ok: false, code: 'server_stopping', message: 'Conduit is stopping' };
    }
    // The session exists either way: a start that threw or refused for its own reasons (a command
    // not found, a home gone) shows in the pane like an app open, and the caller can close it.
    return { ok: true, sessionId: r.sessionId, label: mgr.get(r.sessionId)?.name ?? '' };
  }

  function closeSession(id: string) {
    const pending = closing.get(id);
    if (pending) return pending;
    comeBack.closed(id);
    const close = Promise.resolve()
      .then(() => finishClose(id))
      .finally(() => closing.delete(id));
    closing.set(id, close);
    return close;
  }

  async function finishClose(
    id: string,
  ): Promise<{ ok: true } | { ok: false; code: 'unknown_session'; message: string }> {
    if (!mgr.get(id))
      return { ok: false, code: 'unknown_session', message: 'session no longer exists' };
    const heard = deps.launch.closeHeard(id);
    if (heard) {
      await heard;
      if (!mgr.get(id)) return { ok: true };
    }
    const f = factsOf(id);
    // A discarded launch that registers later matches no row and is killed on its created event.
    if (f.spawn === 'unconfirmed' && f.launchId) await runtime.discardLaunch(id, f.launchId);
    else if (isLive(id)) await runtime.kill(id);
    // Before the record goes: its unread messages are marked undelivered under its handle.
    await deps.launch.onSessionDeleted(id);
    void roleBriefs.onSessionDeleted(id);
    mgr.remove(id);
    comeBack.closed(id);
    scopes.ended(id);
    endEpisode(id);
    for (const m of [facts, restartSeq, startRefusals, requestedSizes, exitCodes]) m.delete(id);
    pendingRelaunchMarker.delete(id);
    restoredSessions.delete(id);
    freshReplacements.delete(id);
    identity.close(id);
    timers.onSessionDisposed(id);
    monitor.onSessionClosed(id);
    codexWatch.untrack(id);
    feedGap.forget(id);
    scrollback.forget(id);
    changed();
    return { ok: true };
  }

  async function restart(
    id: string,
    expectedGeneration: unknown,
    guard?: () => boolean,
  ): Promise<ServerMethods['sessions.restart']['result']> {
    await folders.pending(id);
    const s = mgr.get(id);
    if (!s || s.homeMissing) {
      const reason = s ? 'homeMissing' : 'noSession';
      log.info('agentScope', 'restart refused', { sessionId: id, reason });
      return { sessionId: id, ok: false, reason };
    }
    if (
      expectedGeneration !== undefined &&
      (expectedGeneration === null
        ? factsOf(id).spawn !== 'none' || isLive(id) || starts.has(id)
        : !Number.isSafeInteger(expectedGeneration) ||
          (expectedGeneration as number) < 1 ||
          !isLive(id) ||
          runtime.get(id)?.generation !== expectedGeneration)
    ) {
      return { sessionId: id, ok: false, reason: 'staleGeneration' };
    }
    const def = effectiveDef(s, registry);
    const adapter = def && identity.adapterFor(s, def.command);
    if (isLive(id) && adapter?.capabilities.exactResume && s.conversationRef) {
      const generation = runtime.get(id)?.generation;
      const base = buildSessionLaunch(s, def, true);
      if (
        !base.ok ||
        (adapter.id === 'codex' && batchGuarded(hostPlatform, base.spec.command)) ||
        (await identity.check(
          adapter,
          s.conversationRef,
          withServerEnv(base.spec, deps.env, hostPlatform),
        ))
      ) {
        return { sessionId: id, ok: false, reason: 'conversationResume' };
      }
      if (mgr.get(id) !== s || !isLive(id) || runtime.get(id)?.generation !== generation) {
        return { sessionId: id, ok: false, reason: 'staleGeneration' };
      }
    }
    if (guard && !guard()) throw new RpcFault('refused', 'access-ended');
    // No exit for this generation: the session stays, and the remounted pane's start spawns.
    if (isLive(id)) {
      const terminal = runtime.get(id);
      const retiredIds = terminal && {
        generation: terminal.generation,
        launchId: terminal.launchId,
      };
      await runtime.retire(id);
      identity.close(id);
      if (retiredIds) codexWatch.unlinkPosture(id, retiredIds);
      setFacts(id, { spawn: 'none' });
      endEpisode(id);
      monitor.onSessionClosed(id);
      scopes.ended(id);
      restartSeq.set(id, (restartSeq.get(id) ?? 0) + 1);
    }
    log.info('session', 'restart', { sessionId: id });
    mgr.setStatus(id, 'running');
    pendingRelaunchMarker.add(id);
    changed();
    return { sessionId: id, ok: true };
  }

  async function relaunchInBackground(id: string, guard?: () => boolean, automatic = false) {
    await folders.pending(id);
    const session = mgr.get(id);
    if (session?.status === 'running') return true;
    if (!session || session.homeMissing || closing.has(id)) return false;
    pendingRelaunchMarker.add(id);
    let launched = false;
    try {
      launched = (await start(id, false, false, guard, automatic)).ok;
      return launched;
    } catch (error) {
      if (automatic && error instanceof ReturnCanceled) return false;
      throw error;
    } finally {
      if (!launched) pendingRelaunchMarker.delete(id);
    }
  }

  async function relaunch(
    ids: unknown,
    background = false,
    guard?: () => boolean,
  ): Promise<{ relaunched: string[] }> {
    if (!isStringArray(ids)) throw new RpcFault('invalid', 'Expected sessionIds');
    if (background) {
      const targets = [...new Set(ids)];
      // A batch cannot depend on panes mounting or on one slow launch completing before another.
      const results = await Promise.allSettled(
        targets.map((id) => relaunchInBackground(id, guard)),
      );
      const relaunched = targets.filter((id, index) => {
        const result = results[index];
        if (result.status === 'fulfilled') return result.value;
        log.warn('session', 'bulk relaunch start failed', {
          sessionId: id,
          error: result.reason,
        });
        return false;
      });
      return { relaunched };
    }

    const relaunched: string[] = [];
    for (const id of ids) {
      await folders.pending(id);
      const s = mgr.get(id);
      if (!s || s.homeMissing || closing.has(id)) {
        log.info('session', 'relaunch refused', {
          sessionId: id,
          reason: s ? 'homeMissing' : 'noSession',
        });
        continue;
      }
      pendingRelaunchMarker.add(id);
      mgr.setStatus(id, 'running');
      relaunched.push(id);
    }
    return { relaunched };
  }

  function addDirs(id: string): ServerMethods['sessions.addDirs']['result'] {
    const generation = runtime.get(id)?.generation;
    const r = runAddDir({
      sessionExists: () => !!mgr.get(id),
      isAlive: () => isLive(id),
      isBusy: () => !!deps.attention.statusOf(id).busy,
      typeable: () => scopes.typeable(id),
      bracketedPaste: () => !!pasteModes.get(id)?.on,
      write: (d) => {
        // A paste the human still has to submit is a draft to the notice gate (F8).
        deps.drafts.noteHostInput(id, d);
        return deps.typing.write(id, d, generation === undefined ? {} : { generation });
      },
      onPasted: (p) => scopes.pasted(id, p),
    });
    if (r.ok) log.info('agentScope', 'add-dir pasted', { sessionId: id });
    else log.info('agentScope', 'add-dir not pasted', { sessionId: id, reason: r.reason });
    return r.ok ? { sessionId: id, ok: true } : { sessionId: id, ok: false, reason: r.reason };
  }

  async function mutate(
    id: string,
    m: SessionMutation,
  ): Promise<ServerMethods['sessions.mutate']['result']> {
    const op = (
      r:
        | { ok: true }
        | { ok: false; reason: NonNullable<ServerMethods['sessions.mutate']['result']['reason']> },
    ) => (r.ok ? { ok: true } : { ok: false, reason: r.reason });
    if (!mgr.get(id)) return { ok: false, reason: 'unknown-session' };
    switch (m?.op) {
      case 'rename':
        if (typeof m.name !== 'string' || !mgr.rename(id, m.name, false, writeSessionsNow))
          return { ok: false, reason: 'invalid-name' };
        identity.sendName(id);
        return { ok: true };
      case 'setHome':
        return op(await sessionOps.setHome(id, m.path, m.keepOldHome !== false));
      case 'addRoot':
        return op(await sessionOps.addRoot(id, m.path));
      case 'removeRoot':
        return op(sessionOps.removeRoot(id, m.path));
      case 'replaceRoot':
        if (typeof m.from !== 'string' || typeof m.to !== 'string')
          throw new RpcFault('invalid', 'Expected from/to');
        return op(await sessionOps.replaceRoot(id, m.from, m.to));
      case 'locate': {
        const { home, roots } = mgr.get(id) ?? { home: '', roots: [] };
        const has = (folder: string) =>
          [home, ...roots].some((one) => folderKey(one) === folderKey(folder));
        // Asked again after its answer was lost.
        if (!has(m.from) && has(m.to)) return { ok: true };
        return op(
          folderKey(m.from) === folderKey(home)
            ? await sessionOps.setHome(id, m.to, false)
            : await sessionOps.replaceRoot(id, m.from, m.to),
        );
      }
      case 'setProject': {
        const { projectId, confirmedGains, confirmedRules } = m;
        const confirmed = placementConfirmation({
          guests: confirmedGains,
          rules: confirmedRules === undefined ? [] : confirmedRules,
        });
        if (
          !mgr.get(id) ||
          !(projectId === null || (typeof projectId === 'string' && projectStore.has(projectId)))
        )
          return op(sessionOps.setProject(id, projectId));
        // Also for the space it is in already: that is how its owner agrees to who sees it there.
        const refusal = deps.placementRefusal(id, projectId, confirmed);
        if (refusal) return { ok: false, ...refusal };
        const agreed = deps.placementAgreed(id, projectId, confirmed);
        const moved = sessionOps.setProject(id, projectId);
        if (moved.ok) {
          mgr.setRulesFrom(id, undefined);
          deps.placed(id, projectId, agreed, confirmed.guests);
        }
        return op(moved);
      }
      default:
        throw new RpcFault('invalid', 'Unknown mutation');
    }
  }

  /** A blocked projects.json is re-read before each mutation; a clean read unblocks it. */
  const projectsAvailable = (): boolean => {
    if (projectsWritable) return true;
    const load = parseProjects(readFileState(file('projects.json')));
    if (load.kind !== 'ok' && load.kind !== 'absent') return false;
    const { book, filled } = bookOf(
      load.kind === 'ok' ? load : { projects: [], tombstones: [], peers: [] },
      { machineId: projectOptions.machineId(), newSharedId: projectOptions.newSharedId },
    );
    if (
      filled &&
      (!backupFile('projects.json', PROJECTS_PRE_IDS_BACKUP, false) ||
        !writeSync('projects.json', serializeProjects(book)))
    )
      return false;
    projectsWritable = true;
    projectsKnown = true;
    projectStore.replaceBook(book);
    return true;
  };

  const setSessionAutoResume = (sessionId: string, mode: SessionAutoResume): boolean => {
    if (!mgr.setAutoResume(sessionId, mode)) return false;
    monitor.onModeChanged();
    return true;
  };

  async function deleteProject(id: string): Promise<void> {
    // An older coalesced sessions write must land before the membership removal.
    while (pendingWrites.size > 0) await Promise.all(pendingWrites);
    if (!projectsAvailable()) throw new RpcFault('unavailable', 'store-unavailable');
    const candidate = new ProjectStore(projectStore.book(), projectOptions);
    if (candidate.delete(id)) await removeSpaces([id], candidate.book());
  }

  async function removeSpaces(ids: string[], next: ProjectBook): Promise<void> {
    const removing = new Set(ids);
    const originalSessions = persistedSessions();
    const sessions = originalSessions.map((session) =>
      session.projectId && removing.has(session.projectId)
        ? { ...session, projectId: undefined }
        : session,
    );
    // A folder-derived project could be restored from stale membership on the next launch.
    if (!sessionsWriteAllowed() || !writeSync('sessions.json', serializeSessions(sessions)))
      throw new RpcFault('unavailable', PROJECT_DELETE_ERRORS.saveSessions);
    if (!writeSync('projects.json', serializeProjects(next))) {
      if (writeSync('sessions.json', serializeSessions(originalSessions)))
        throw new RpcFault('unavailable', PROJECT_DELETE_ERRORS.restored);
      for (const id of ids) mgr.clearProject(id);
      throw new RpcFault('unavailable', PROJECT_DELETE_ERRORS.partial);
    }
    for (const id of ids) mgr.clearProject(id);
    held = held.map((session) =>
      session.projectId && removing.has(session.projectId)
        ? { ...session, projectId: undefined }
        : session,
    );
    projectStore.replaceBook(next);
    projectsDirty = false;
  }

  const methods: Handlers = {
    'sessions.create': (p) => createFromApp(p),
    'sessions.start': (p, guard) =>
      p.mode === 'view'
        ? view(str(p, 'sessionId'))
        : start(str(p, 'sessionId'), false, false, guard),
    'sessions.retryLaunch': (p, guard) => start(str(p, 'sessionId'), true, false, guard),
    'sessions.resolveConversationResume': (p, guard) => {
      const id = str(p, 'sessionId');
      const refusal = startRefusals.get(id);
      if (p.action !== 'retry' && p.action !== 'start-new')
        throw new RpcFault('invalid', 'Invalid conversation recovery action');
      if (
        refusal?.reason !== 'conversation-resume' ||
        p.refusalId !== refusal.refusalId ||
        starts.has(id)
      )
        throw new RpcFault('refused', 'The conversation recovery request is no longer current');
      return start(id, true, p.action === 'start-new', guard);
    },
    'sessions.discardLaunch': async (p) => {
      const id = str(p, 'sessionId');
      const f = factsOf(id);
      if (f.spawn === 'unconfirmed' && f.launchId) {
        await runtime.discardLaunch(id, f.launchId);
        identity.close(id);
        setFacts(id, { spawn: 'none' });
        mgr.setStatus(id, 'stale');
      }
      return {};
    },
    'sessions.restart': (p, guard) => restart(str(p, 'sessionId'), p.expectedGeneration, guard),
    'sessions.reparent': (p, _guard, sender) => {
      const { sessionIds, parentId, when } = p;
      if (
        !isStringArray(sessionIds) ||
        (parentId !== null && typeof parentId !== 'string') ||
        (when !== undefined && when !== 'now' && when !== 'finished')
      )
        return { ok: false, reason: 'invalid_selection' };
      return parentMoves.move(sessionIds, parentId, when, sender);
    },
    'sessions.cancelMove': (p) => {
      const { sessionIds } = p;
      if (!isStringArray(sessionIds)) return { ok: false, reason: 'invalid_selection' };
      parentMoves.cancel(sessionIds);
      return { ok: true };
    },
    'sessions.relaunch': (p, guard) => relaunch(p.sessionIds, p.background === true, guard),
    'sessions.remove': async (p) => {
      await closeSession(str(p, 'sessionId'));
      return {};
    },
    'sessions.duplicate': (p, guard, sender) => {
      if (guard && !guard()) throw new RpcFault('refused', 'access-ended');
      const id = str(p, 'sessionId');
      const d = roleBriefs.beginDuplicate(id);
      const dup: StoredSession | undefined = mgr.duplicate(id, {
        id: d.id,
        ...(d.brief ? { brief: d.brief } : {}),
      });
      if (!dup) {
        d.rollback();
        throw new RpcFault('not_found', 'Session no longer exists');
      }
      if (ownersOnly(id)) dup.ownersOnly = true;
      if (sender) dup.startedBy = sender.person;
      void folders.check(dup.id);
      return { sessionId: dup.id };
    },
    'sessions.mutate': (p) => mutate(str(p, 'sessionId'), p.mutation as SessionMutation),
    'sessions.reorder': (p) => {
      if (Array.isArray(p.order))
        mgr.reorder(p.order.filter((x): x is string => typeof x === 'string'));
      return {};
    },
    'sessions.addDirs': (p) => addDirs(str(p, 'sessionId')),
    'sessions.dismissScope': (p) => {
      scopes.dismiss(str(p, 'sessionId'));
      return {};
    },
    'sessions.probeFolders': async (p) => ({
      results: await probeFolders(Array.isArray(p.paths) ? p.paths : [], {
        probe: (raw) => probeFolder(raw, probeDeps),
        interrogate: (d) =>
          interrogateGit(d, { timeoutMs: FOLDER_PROBE_GIT_CALL_MS, skipDirty: true }),
      }),
    }),
    'projects.create': (p) => {
      if (!projectsAvailable()) throw new RpcFault('unavailable', 'store-unavailable');
      const created = projectStore.create(p.name);
      if (!created) throw new RpcFault('invalid', 'invalid-name');
      return { id: created.id };
    },
    'projects.rename': (p) => {
      if (!projectsAvailable()) throw new RpcFault('unavailable', 'store-unavailable');
      if (!projectStore.rename(str(p, 'id'), p.name)) throw new RpcFault('invalid', 'invalid-name');
      return {};
    },
    'projects.deletePreview': (p) => {
      const id = str(p, 'id');
      const rules = deps.spaceRuleChanges(id, null);
      if (rules === null) throw new RpcFault('unavailable', 'Space rules are unavailable');
      return { rules };
    },
    'projects.delete': async (p) => {
      await deleteProject(str(p, 'id'));
      return {};
    },
    'projects.reorder': (p) => {
      if (!projectsAvailable()) throw new RpcFault('unavailable', 'store-unavailable');
      if (!projectStore.reorder(p.ids)) throw new RpcFault('invalid', 'Bad project order');
      return {};
    },
    'launchers.rescan': () => {
      configLaunchers.rescan();
      return {};
    },
    'launchers.addCustom': (p) => {
      const result = configLaunchers.addCustom(p.commandLine, p.label);
      return result.ok ? { id: result.id } : { error: result.error };
    },
    'launchers.removeCustom': (p) => {
      configLaunchers.removeCustom(p.id);
      return {};
    },
    'launchers.preview': (p) =>
      previewLaunch(
        { agentId: p.agentId, home: p.home, roots: p.roots, brief: p.brief },
        {
          registry,
          probe: (raw) => probeFolder(raw, probeDeps),
          resolveInitialRoots: (h, r) => sessionOps.resolveInitialRoots(h, r),
          exists: existsSync,
          resolveCommand,
          platform: hostPlatform,
          userData,
          e2e: deps.e2e,
        },
      ),
    'briefs.probe': async (p) => {
      return roleBriefs.probe(p.path, p.includeText === true);
    },
    'briefs.agentPreview': (p) =>
      roleBriefs.agentPreview(typeof p.agentId === 'string' ? registry.get(p.agentId) : undefined),
    'timers.set': (p) => {
      const res = timers.set(p.schedule as Parameters<Scheduler['set']>[0]);
      return res.ok ? {} : { error: { message: res.error } };
    },
    'timers.offer': (p) => {
      // Resolved once, here: two windows answering one offer produce one schedule.
      monitor.answerOffer(str(p, 'sessionId'), p.action === 'arm' ? 'arm' : 'dismiss');
      timersChanged();
      return {};
    },
    'timers.cancel': (p) => {
      timers.cancel(str(p, 'id'), 'cancelled by the human');
      return {};
    },
    'scheduler.setSessionAutoResume': (p) => {
      const mode = p.mode;
      if (mode !== 'inherit' && mode !== 'on' && mode !== 'off')
        throw new RpcFault('refused', 'mode must be inherit, on or off');
      if (!setSessionAutoResume(str(p, 'sessionId'), mode as SessionAutoResume))
        throw new RpcFault('not_found', 'Session no longer exists');
      return {};
    },
    'scheduler.history': (p) => ({
      jobs: timers.history(str(p, 'sessionId')).map(({ setter: _setter, ...job }) => job),
      episodes: monitor.episodes().filter((e) => e.sessionId === str(p, 'sessionId')),
    }),
    'timers.renew': (p) => {
      const res = timers.renewSchedule(str(p, 'id'));
      if (!res.ok) throw new RpcFault('refused', res.error);
      return {};
    },
    'timers.sendNow': async (p) => {
      if (!(await timers.sendNow(str(p, 'id'))))
        throw new RpcFault('refused', "That session isn't running.");
      return {};
    },
    'timers.sendOnce': async (p) => {
      const sent = await timers.sendOnce(
        str(p, 'sessionId'),
        typeof p.message === 'string' ? p.message : '',
      );
      if (!sent) throw new RpcFault('refused', "Nothing sent — that session isn't running.");
      return {};
    },
    'timers.test': (p) => {
      if (!deps.e2e) throw new RpcFault('refused', 'timers.test needs --e2e');
      if (p.op === 'advance' && typeof p.ms === 'number') timers.advanceClock(p.ms);
      return {};
    },
    'serverSettings.patch': (p) => {
      if (settingsStore.patch(p.patch)) {
        deps.emit('serverSettings.changed', { settings: settings() });
        monitor.onModeChanged();
        // A setting decides what D40 writes.
        schedulePersist('sessions');
      }
      return { settings: settings() };
    },
    'folders.suspect': async (p) => {
      await folders.suspect(str(p, 'sessionId'), str(p, 'path'));
      return {};
    },
    'system.resumed': () => {
      // Timers armed before a suspend fire late or not at all; due schedules go out now.
      timers.evaluate();
      return {};
    },
  };

  function handle(
    request: RpcRequest,
    guard?: () => boolean,
    sender?: Principal,
  ): Promise<RpcAnswer> | undefined {
    const table: Record<string, Handler<unknown>> = methods;
    const method = Object.hasOwn(table, request.method) ? table[request.method] : undefined;
    if (!method) return undefined;
    const params =
      typeof request.params === 'object' &&
      request.params !== null &&
      !Array.isArray(request.params)
        ? (request.params as Record<string, unknown>)
        : {};
    return (async () => {
      try {
        return { result: await method(params, guard, sender) };
      } catch (error) {
        return { error };
      }
    })();
  }

  const sessions: SessionStorePort = {
    get: (id) => mgr.get(id),
    list: () => mgr.list(),
    setMcp: (id, patch) => mgr.setMcp(id, patch),
    touch: (id, minIntervalMs) => mgr.touch(id, minIntervalMs),
    setStatus: (id, value) => mgr.setStatus(id, value),
    onChange: (listener) => mgr.onChange(listener),
    nativeLaunchOf(id) {
      const session = mgr.get(id) as StoredSession | undefined;
      return parseNativeLaunchEvidence(session?.nativeLaunch);
    },
  };

  const ownersOnly = (id: string) =>
    (mgr.get(id) as StoredSession | undefined)?.ownersOnly === true;
  const agentSessions: SessionStorePort = {
    ...sessions,
    list: () => mgr.list().filter((session) => !ownersOnly(session.id)),
  };

  const domain: DomainPort = {
    contextRolePath: roleBriefs.pathForContext,
    sessionPolicyGeneration(id) {
      const session = mgr.get(id);
      return !session || closing.has(id) ? null : lastGenerationOf(session);
    },
    codexPosture: {
      link: (id, ids, threadId) => codexWatch.linkPosture(id, ids, threadId),
      get: (id, ids) => codexWatch.getPosture(id, ids),
    },
    bracketedPaste: (id) => !!pasteModes.get(id)?.on,
    limitRules: () => rules.current(),
    homeOf: (id) => mgr.get(id)?.home,
    resolvePath: (home, target) => resolve(home, target),
    kindOf: (target) =>
      fsp.stat(target).then(
        (st) => (st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other'),
        () => 'missing' as const,
      ),
    spaceNameOf(id) {
      const project = mgr.get(id)?.projectId;
      return projectStore.list().find((one) => one.id === project)?.name;
    },
    agentIds: () => registry.list().map((d) => d.id),
    agentCatalog: () => {
      const kinds = new Map(launcherHost.dtos().map((d) => [d.id, d.kind]));
      return registry.list().flatMap((def) => {
        const kind = kinds.get(def.id);
        return kind === undefined ? [] : [{ def, source: SOURCE_OF_LAUNCHER[kind] }];
      });
    },
    resolveCommand,
    foldersOf: (id) => {
      const s = mgr.get(id);
      return s ? { home: s.home, roots: [...s.roots] } : undefined;
    },
    addRoot: (id, target) => sessionOps.addRoot(id, target),
    git: (cwd, args) =>
      runGit(args, { cwd, timeoutMs: GIT_TIMEOUT.metadata }).then((r) => ({
        ok: r.ok,
        stdout: r.stdout,
        stderr: r.stderr,
      })),
    openSession,
    closeSession: (id, opts) => {
      log.info('session', 'close', { sessionId: id, closedBy: opts.closedBy });
      return closeSession(id);
    },
    defOf: (id) => {
      const s = mgr.get(id);
      return s ? effectiveDef(s, registry) : undefined;
    },
    agentDef: (id) => registry.get(id),
    projectName: (id) => (id ? (projectStore.list().find((p) => p.id === id)?.name ?? null) : null),
    installState: (cli) => deps.installState(cli),
    messagingOn: () => settings().conduitMcp,
    toolPolicy: () => ({
      global: settings().mcpToolPolicy,
      byCli: settings().mcpToolPolicyByCli,
      explicitGlobal: settingsStore.explicitGlobal,
      resolvedGlobal: settingsStore.resolvedGlobal,
    }),
    limit: {
      resumeNow: (id) => monitor.resumeNow(id),
      autoResumeOn: (id) => setSessionAutoResume(id, 'on'),
      dismissIssue: (id) => monitor.dismissIssue(id),
    },
  };

  const flush = (what: keyof typeof writers) => {
    clearTimeout(persistTimers.get(what));
    persistTimers.delete(what);
    const text = writers[what]();
    if (text !== null) writeSync(fileOf[what], text);
  };

  return {
    handle,
    sessions,
    localRepoPin: {
      get: (id) => mgr.get(id)?.localRepoPin,
      set: (id, root) => mgr.setLocalRepoPin(id, root, writeSessionsNow),
    },
    agentSessions,
    createReserved: (params, reservation) =>
      reservation.remote
        ? createFromApp({ ...params, placement: { focus: false } }, false, reservation)
        : createFromApp(params, true, reservation),
    createProject: (name, theirs) =>
      projectsAvailable() ? (projectStore.create(name, theirs)?.id ?? null) : null,
    claimProject(...claim) {
      if (projectsAvailable()) projectStore.claim(...claim);
    },
    removeProject(id) {
      void deleteProject(id).catch((error: unknown) =>
        log.warn('persist', 'Deleting the project of a deleted space failed', {
          error,
        }),
      );
    },
    renameProject(id, name) {
      if (projectsAvailable()) projectStore.rename(id, name);
    },
    moveSession(id, project) {
      const session = mgr.get(id);
      if (!session) return;
      const from =
        session.rulesFrom === undefined ? (session.projectId ?? null) : session.rulesFrom;
      const changes = deps.spaceRuleChanges(from, project);
      // Nobody was asked. What limits holds at once, and what allows more waits for the owner.
      const waits = changes === null || changes.length > 0;
      if (sessionOps.setProject(id, project).ok) mgr.setRulesFrom(id, waits ? from : undefined);
    },
    markedProjects: () => ({ list: projectStore.marked(), complete: projectsKnown }),
    createForOwner: (params) => createFromApp(params, false, undefined, true),
    ownersOnly,
    ended,
    reconciled: () => reconciled,
    startedBy(id) {
      const startedBy = (mgr.get(id) as StoredSession | undefined)?.startedBy;
      return typeof startedBy === 'string' ? startedBy : null;
    },
    async hasReserved(id) {
      await reconciledReady;
      return mgr.get(id) !== undefined;
    },
    async startReserved(id, guard) {
      const session = mgr.get(id);
      if (!session) return 'refused';
      const { reservedRun } = session as StoredSession;
      if (isLive(id) || reservedRun === 'ran') return 'started';
      const waiting = factsOf(id).spawn === 'unconfirmed' || starts.has(id);
      // Tried before a restart, and nobody heard how it went. It may have run and ended.
      if (lastGenerationOf(session) > 0 && !waiting && reservedRun !== 'refused')
        return 'unconfirmed';
      const refused = () => {
        noteRun(id, 'refused');
        return 'refused' as const;
      };
      try {
        const result = await start(id, false, false, guard);
        if (result.ok) return 'started';
        return result.refusal.reason === 'spawn_unconfirmed' ? 'unconfirmed' : refused();
      } catch (error) {
        if (isLive(id)) return 'started';
        if (!(error instanceof RpcFault && error.kind === 'refused'))
          log.error('session', 'reserved start failed', { sessionId: id, error });
        // A launch is written into the facts right before the terminal core is asked for it.
        const { generation, launchId } = factsOf(id);
        if (generation === null || !launchId || !mgr.get(id)) return refused();
        setFacts(id, { spawn: 'unconfirmed', launchId });
        return 'unconfirmed';
      }
    },
    agents: {
      create: (params) => createFromApp(params, false),
      start: (id) => start(id, false),
      close: async (id, onlyStopped) => {
        if (!onlyStopped) return closeSession(id);
        const session = mgr.get(id);
        if (!session || closing.has(id))
          return { ok: false, code: 'unknown_session', message: 'The agent no longer exists.' };
        if (
          session.status === 'running' ||
          isLive(id) ||
          starts.has(id) ||
          factsOf(id).spawn === 'unconfirmed'
        )
          return { ok: false, code: 'still_running', message: 'The agent is still running.' };
        return closeSession(id);
      },
    },
    domain,
    adopted,
    holder: comeBack.holder,
    presence: (windows) => {
      onScreen = new Set(windows.flatMap((window) => window.visibleSessionIds));
      folders.presence(windows);
    },
    reloadAgents,
    projectIds: () => ({
      ids: new Set(projectStore.list().map(({ id }) => id)),
      complete: projectsKnown,
    }),
    resized: (id, size) => {
      if (mgr.get(id)) requestedSizes.set(id, size);
    },
    snapshot: () => ({
      sessions: views(),
      settings: settings(),
      stores: {
        agents: registry.list(),
        launchers: launcherHost.dtos(),
        projects: projectStore.list(),
      },
      timers: timersState(),
    }),
    settings,
    config: {
      settings: {
        remoteView: () => settingsStore.remoteView(),
        setChecked: (baseRev, patch) => {
          const result = settingsStore.setChecked(baseRev, patch);
          if (result.ok && result.rev !== baseRev) {
            deps.emit('serverSettings.changed', { settings: settings() });
          }
          return result;
        },
      },
      launchers: configLaunchers,
    },
    // A verify window must outlive an idle shutdown too; a proposal waits on a human, not a timer.
    keepOwnerTimers: (person, allowed) => timers.keepOwnerTimers(person, allowed),
    recheckTimers: () => timers.evaluate(),
    timerSession: (id) => timers.list().find((job) => job.id === id)?.sessionId,
    timerSetterName: (id) => {
      const setter = timers.list().find((job) => job.id === id)?.setter;
      return setter ? deps.timerSetterName?.(setter) : undefined;
    },
    async editTimer(edit, setter) {
      if (edit.type === 'timer:set' || edit.type === 'timer:renew') {
        const result =
          edit.type === 'timer:set'
            ? timers.set(edit.schedule, setter)
            : timers.renewSchedule(edit.id, setter);
        if (!result.ok) throw new RpcFault('refused', result.error);
      } else if (edit.type === 'timer:cancel') {
        timers.cancel(edit.id, 'cancelled by the human');
      } else {
        const sent =
          edit.type === 'timer:sendNow'
            ? await timers.sendNow(edit.id, setter)
            : await timers.sendOnce(edit.sessionId, edit.message, setter);
        if (!sent) throw new RpcFault('refused', "The message couldn't be sent.");
      }
    },
    settleMoves: parentMoves.settle,
    unconfirmedSends: () =>
      timers.unconfirmed().map(({ id, sessionId, action }) => ({
        id,
        sessionId,
        name: mgr.get(sessionId)?.name ?? 'an agent',
        message: action.message,
      })),
    settleUnconfirmed: async (id: string, again: boolean) =>
      again ? timers.sendNow(id) : timers.dismissUnconfirmed(id),
    settleTimers: (deadline: Promise<unknown>) => timers.settleForStop(deadline),
    pendingTimers: () =>
      timers
        .list()
        .some(
          (j) =>
            ['armed', 'checking', 'sending', 'verifying'].includes(j.state) ||
            (j.state === 'waiting' && isLive(j.sessionId)),
        ),
    hookPost: (sessionId: string, post: HookPost) => {
      for (const signal of claudeSignalsFromHook(sessionId, post.event, post.payload, Date.now()))
        monitor.signal(signal);
      observeClaudePost(sessionId, post);
    },
    humanInput: (sessionId: string) => monitor.onHumanInput(sessionId),
    persist: async () => {
      flush('sessions');
      flush('timers');
      flush('projects');
      const launchers = launcherHost.pendingFlush();
      if (launchers !== null) writeSync('launchers.json', launchers);
    },
    dispose: async () => {
      disposed = true;
      comeBack.dispose();
      unsubscribe();
      identity.dispose();
      timers.stop();
      monitor.dispose();
      codexWatch.dispose();
      feedGap.dispose();
      rules.dispose();
      unwatchBusy();
      folders.dispose();
      clearTimeout(timersChangedTimer);
      for (const t of persistTimers.values()) clearTimeout(t);
      persistTimers.clear();
      await Promise.all(pendingWrites);
    },
  };
}

const optional = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>);
