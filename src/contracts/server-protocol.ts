import type { TerminalImageWire } from '../terminal-attachments';
import type {
  LibraryConfig,
  LibraryOutcome,
  LibraryUiState,
  PreviewEntry,
  SaveResult,
  SourceCheck,
} from './library';
import type { ConfigOp, ConfigReply } from './machine-config';
// C2 — app ↔ Conduit server: JSON-RPC 2.0, one message per line, on \\.\pipe\conduit-server-<h>.
// Requests and the `term.*` notifications go app → server; event notifications go server → app. Of
// this protocol only `hello`, `server.restart` and `server.stopAll` are frozen (D12): a version
// mismatch restarts the server, unless the app is the older side (D26). Within a generation their
// fields may only grow by optional ones, and readers ignore fields they don't know. The other
// cross-version edges are shim ↔ server (shim-protocol.ts), app/server ↔ hc core (hc.ts) and the
// server's persisted files (session-identity.ts SERVER_FILE_VERSION).
// Most methods carry the renderer's own message payload (src/protocol.ts) unchanged, so a change to
// those payload types is a C2 change; the per-message ownership map is
// docs/runs/2026-11-01-three-process-design/main-ts-ownership.md.

import type {
  AgentCli,
  McpInstallRequest,
  McpInstallResult,
  McpInstallStatus,
} from '../conduit-mcp/install-types';
import type { RequestKind } from '../conduit-mcp/request-types';
import type { SetupPlan, SetupResult, SetupStatus } from '../conduit-mcp/setup-types';
import type { McpUiState } from '../conduit-mcp/ui-types';
import type { DroppedRoot } from '../folder-validation';
import type { LauncherDTO } from '../launchers';
import type { PlacementConfirm, SpaceRuleChange } from '../placement';
import type {
  DirEntryDTO,
  FileContentDTO,
  HostToWebview,
  ProjectMoveRefusal,
  RemoteWriteResult,
  TermGeometry,
  TermStartMode,
  WebviewToHost,
  WindowsPtyInfo,
} from '../protocol';
import type { AppSettings } from '../settings';
import type {
  AgentDefinition,
  AgentStatusFacts,
  BriefRequest,
  Project,
  Session,
  SessionAttentionFacts,
  SessionCommand,
  SessionOpener,
} from '../types';
import type { ConversationRecoveryMethods } from './agent-identity';
import type { DisplayFacts } from './frames';
import type { AgentOp, Capability, GitOp, GitReqArgs, GitResult, LinkFrame } from './link-protocol';
import type {
  AgentSetupStep,
  ConnectMachineResult,
  DisconnectMachineResult,
  MachineMode,
} from './machines';
import type {
  GuestAccessLevel,
  GuestSessionLevel,
  InviteAddress,
  NetworkState,
} from './network-state';
import type { LinkTrust } from './remote-principal';
import type { Job, LimitEpisode, SessionAutoResume } from './scheduler';
import type { SessionRuntime } from './session-identity';
import type { AddSshPeerResult, BootstrapResult, SshEndpoint } from './ssh-link';
import type { AttachTarget, FirstPaint } from './terminal-link';
import {
  LAUNCH_SETTLE_ON_STOP_MS,
  type ServerStopping,
  type SpawnFinished,
  type SpawnUnconfirmed,
} from './terminal-runtime';
import type { SizeOwnerState } from './terminal-size';

export const SERVER_PROTOCOL_GENERATION = 1;

/**
 * `hello` is answered at once and carries no readiness: the server binds its pipe before any slow
 * work, so this bounds only that the server is up (D17).
 */
export const APP_HELLO_TIMEOUT_MS = 20_000;
/**
 * The server's own bound on leaving `runtime: starting`. Past it: `unavailable: 'startup timeout'`,
 * still trying in the background; it never restarts itself, and the app only shows it (D17).
 */
export const SERVER_STARTUP_DEADLINE_MS = 30_000;
/**
 * F6: after `server.restart`, how long the app waits for the supervisor's terminal (its unique name
 * and the address `hello.supervisor` reported) to finish.
 */
export const SERVER_RESTART_EXIT_WAIT_MS = 30_000;
/**
 * Uninstall's `--stop-all` (F12): no connection or no `hello` answer within this, and it works
 * against hc directly. Only this, or the connection closing before the reply, starts that fallback.
 */
export const STOP_ALL_CONNECT_TIMEOUT_MS = 5_000;
/** The stopping transition's kill and persist steps after the settle (D32). */
export const STOP_KILL_PERSIST_BUDGET_MS = 5_000;
/** The whole stopping transition: settle, then kill and persist. */
export const STOP_TRANSITION_BUDGET_MS = LAUNCH_SETTLE_ON_STOP_MS + STOP_KILL_PERSIST_BUDGET_MS;
/**
 * How long `--stop-all` waits for the reply once `server.stopAll` is written on a live connection;
 * longer than STOP_TRANSITION_BUDGET_MS. Past it, still connected, it reports the stop as failed and
 * never touches hc: the direct-hc fallback would race a server still running its own cleanup.
 */
export const STOP_ALL_ANSWER_TIMEOUT_MS = 20_000;

type Msg<T extends WebviewToHost['type']> = Omit<
  Extract<WebviewToHost, { type: T }>,
  'type' | 'requestId'
>;
type Reply<T extends HostToWebview['type']> = Omit<
  Extract<HostToWebview, { type: T }>,
  'type' | 'requestId'
>;
type Empty = Record<string, never>;

/** An open approval request; answerable from a snapshot, not only displayable (F7). */
export type PendingAsk = Reply<'mcp:ask'>;

/**
 * Session fields the app derives and owns (W7): repo detection, git info, the manual pin, the editor
 * context's auto-follow and the active repo they resolve to (src/active-repo.ts). All runtime-only,
 * never persisted. The server never sets them; the app derives `autoRepoRoot` from the server's
 * `cwd` (hc `foreground`, D38) and from its own `repo:context`.
 */
export const APP_SESSION_FIELDS = [
  'repos',
  'repoGit',
  'activeRepoRoot',
  'repoPinned',
  'pinnedRepoRoot',
  'autoRepoRoot',
] as const satisfies readonly (keyof Session)[];
export type AppSessionField = (typeof APP_SESSION_FIELDS)[number];
/** The app-local overlay; the app keys it by sessionId. */
export type AppSessionOverlay = Partial<Pick<Session, AppSessionField>>;

/** What the server sends for a session: its record plus runtime facts, never the app's fields. */
export type SessionView = Omit<Session, AppSessionField | keyof AgentStatusFacts> &
  Omit<SessionAttentionFacts, keyof AgentStatusFacts> & {
    runtime: SessionRuntime;
    /** The last run's exit code, set with the transition to `exited` (the pane's exit line reads it). */
    exitCode?: number | null;
  };
/** What the app renders: a server view with the app's overlay merged on. */
export type AppSessionView = SessionView & AppSessionOverlay & AgentStatusFacts;

/**
 * The app's merge on every `sessions.changed` and snapshot: the overlay always wins, so a server
 * snapshot never clobbers repo state. The app drops the overlay of a session the list no longer has.
 */
export function mergeAppOverlay(
  view: SessionView,
  overlay: AppSessionOverlay | undefined,
): AppSessionView {
  const { statusText, blockedStatusText, finishedMessage } = view.runtime;
  const merged: AppSessionView = {
    ...view,
    ...(statusText ? { statusText } : {}),
    ...(blockedStatusText ? { blockedStatusText } : {}),
    ...(finishedMessage ? { finishedMessage } : {}),
  };
  for (const k of APP_SESSION_FIELDS) delete merged[k];
  return overlay ? Object.assign(merged, overlay) : merged;
}

/** Where a renderer-bound message goes; the app resolves `owner` with its own session→window map. */
export type UiRoute =
  | { kind: 'owner'; sessionId: string }
  | { kind: 'window'; windowId: number }
  | { kind: 'broadcast' };

/**
 * Visibility and ownership only; typing never depends on it (D19). Window ids are resolved against the
 * latest presence: within the 5 s grace a pending ask rebinds to its session's owner there (D8). The
 * server keys the mirror by C2 connection, so ids are namespaced per app.
 */
export interface WindowPresence {
  windowId: number;
  focused: boolean;
  ready: boolean;
  visibleSessionIds: string[];
  /** Sessions this window owns. The server's ownerWindowOf/windowReady read this mirror and fail closed. */
  ownedSessionIds: string[];
}

/** Server-owned lists the app renders; each changes as a whole. */
export interface DataStores {
  agents: AgentDefinition[];
  launchers: LauncherDTO[];
  projects: Project[];
}
export type DataStore = keyof DataStores;

/**
 * `starting`: C2 is served but hc isn't ready; the app shows terminals as unavailable, not an error.
 * Bounded by SERVER_STARTUP_DEADLINE_MS, past which it is `unavailable: 'startup timeout'`.
 * `degraded`: `core replaced` = the core's hello.version ≠ the pinned one, e.g. after an app
 * update preserves the running core or after reconnecting to a core updated in a pane (D24).
 * `token store unreadable` = reconcile adopted and killed nothing
 * (D21); while it lasts the MCP endpoint welcomes every hello with `draining`, so shims keep retrying
 * instead of falling back for good. Shown to the user; terminals keep working.
 */
export type RuntimeHealth =
  | { state: 'starting' }
  | { state: 'ready'; hcVersion: string }
  | {
      state: 'degraded';
      reason: 'core replaced' | 'token store unreadable';
      hcVersion: string;
    }
  | { state: 'unavailable'; reason: string; logPath: string };

/**
 * The AppSettings keys the server reads (D7). Every other key is UI and the app's alone: osAttention
 * gates only the app's OS notifications, and logging/logLevel reach the server as `server.setLogging`.
 * The app reads these keys only from its own settings.json mirror (v0.51's values on the first
 * launch), then from the snapshot and `serverSettings.changed`; the server's own file is private to it.
 */
export const SERVER_SETTINGS_KEYS = [
  'conduitMcp',
  'mcpToolPolicy',
  'mcpToolPolicyByCli',
  'mcpGateMigrated',
  'autoResume',
  'autoResumeMarginMs',
  'autoResumeMaxAttempts',
  'autoResumeMessage',
  'autoResumeVerifyMs',
  'autoRelaunchStale',
  'restoreSessions',
  'scrollbackPersistence',
  'trackCwd',
  'networkBindHost',
  'networkPort',
  'networkSelfName',
  'defaultAgentId',
] as const satisfies readonly (keyof AppSettings)[];
export type ServerSettings = Pick<AppSettings, (typeof SERVER_SETTINGS_KEYS)[number]>;

/** App-owned UI keys the server needs; it logs with the defaults until the first push. */
export type ServerLogging = Pick<AppSettings, 'logging' | 'logLevel'>;

export type SessionMutation =
  | { op: 'rename'; name: string }
  | { op: 'setIconOverride'; icon: string | null }
  /** `keepOldHome: false` is Locate-home: the missing old home is replaced, not kept as a root. */
  | { op: 'setHome'; path: string; keepOldHome?: boolean }
  | { op: 'addRoot'; path: string }
  | { op: 'removeRoot'; path: string }
  | { op: 'replaceRoot'; from: string; to: string }
  | {
      op: 'setProject';
      projectId: string | null;
      confirmedGains: string[];
      confirmedRules?: string[];
    };

export interface ServerSnapshot {
  seq: number;
  sessions: SessionView[];
  settings: ServerSettings;
  stores: DataStores;
  runtime: RuntimeHealth;
  timers: Reply<'timer:state'>;
  mcp: McpUiState;
  /** Asks still open, so an app that (re)connects mid-ask can answer them (F7). */
  pendingAsks: PendingAsk[];
}

/**
 * One error channel per method: `sessions.start` and `sessions.retryLaunch` refuse in this result,
 * never as an RPC error; `sessions.create` refuses as an RPC error (ServerErrorKind). MCP opens are
 * not C2 calls: they refuse in MCP's tool-result envelope (C7 DomainOpenOutcome → ToolError).
 */
export { NATIVE_LAUNCH_REFUSAL_MESSAGES } from './native-launch';

import type { NativeLaunchFailure } from './native-launch';

export type SessionStartResult =
  | {
      ok: true;
      target: AttachTarget;
      generation: number;
      /**
       * false: the session was already live (today's attach path). No second `terminal.run`; the
       * app writes `prelude`, if any, then attaches as an observer with `history: 2000`.
       */
      spawned: boolean;
      /**
       * Written before attaching. Spawned: the stored scrollback when a stale session cold-spawns
       * (D18). Not spawned: the ring recorded before the live launch (ScrollbackPort
       * replayBeforeLaunch) and a screen of padding, since hc's history paint covers only the
       * live terminal and opens by clearing the screen.
       */
      prelude?: FirstPaint;
    }
  | {
      /**
       * The program ended before the server's attach: the app shows an exited session with this
       * output and attaches nothing (C1 SpawnFinished).
       */
      ok: true;
      finished: SpawnFinished;
      prelude: FirstPaint;
    }
  | {
      /**
       * `mode: 'view'` on a session that isn't live: nothing spawned, recorded or changed. `prelude`
       * is the stored history with the cold replay's mode neutralizer (empty with none); the app
       * writes it, then the exit line for `exitCode`, and attaches nothing.
       */
      ok: true;
      viewed: { exitCode: number | null };
      prelude: FirstPaint;
    }
  | {
      /**
       * Nothing spawned. The pane's text for it (today's can't-start line) arrives as `term.show`
       * before this reply, through ScrollbackPort.show, so it is in the ring too.
       */
      ok: false;
      refusal:
        | NonNullable<Session['startRefusal']>
        /** The session's home folder is gone; today's can't-start line, status `stale`. */
        | { reason: 'home-missing' }
        /** The saved command failed coercion; today's can't-start line, status `stale`. */
        | { reason: 'command-invalid' }
        | { reason: 'native_permissions'; problem: NativeLaunchFailure }
        | SpawnUnconfirmed
        | ServerStopping;
      /** The stored history, written before the can't-start line as today, when there is one. */
      prelude?: FirstPaint;
    };

/** The supervisor as the server knows it: its unique hc name and the address hc gave it (D17). */
export interface SupervisorIdentity {
  name: string;
  terminal: string;
}

/** Which side of `hello` is newer: generation first, then semver. */
export type VersionOrder = 'same' | 'appNewer' | 'appOlder';

const semverParts = (v: string): { core: number[]; pre: string[] | null } => {
  const plain = v.split('+')[0] ?? '';
  const dash = plain.indexOf('-');
  const core = (dash < 0 ? plain : plain.slice(0, dash)).split('.');
  return {
    core: core.map((n) => Number.parseInt(n, 10) || 0),
    pre: dash < 0 ? null : plain.slice(dash + 1).split('.'),
  };
};

const NUMERIC_ID = /^\d+$/;

/** semver §11: numeric ids compare numerically and below alphanumeric ones; a prefix is lower. */
function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] ?? '';
    const y = b[i] ?? '';
    if (x === y) continue;
    const xNum = NUMERIC_ID.test(x);
    const yNum = NUMERIC_ID.test(y);
    if (xNum && yNum) return Number(x) - Number(y);
    if (xNum !== yNum) return xNum ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * F6 and D26: compare SERVER_PROTOCOL_GENERATION first, then the semver of the app and server
 * versions. A release outranks its own pre-release; pre-releases order by semver's identifier rules.
 */
export function versionOrder(
  app: { generation: number; version: string },
  server: { generation: number; version: string },
): VersionOrder {
  if (app.generation !== server.generation)
    return app.generation > server.generation ? 'appNewer' : 'appOlder';
  const a = semverParts(app.version);
  const s = semverParts(server.version);
  for (let i = 0; i < 3; i++) {
    const d = (a.core[i] ?? 0) - (s.core[i] ?? 0);
    if (d !== 0) return d > 0 ? 'appNewer' : 'appOlder';
  }
  if (a.pre === null && s.pre === null) return 'same';
  if (a.pre === null) return 'appNewer';
  if (s.pre === null) return 'appOlder';
  const d = comparePrerelease(a.pre, s.pre);
  if (d === 0) return 'same';
  return d > 0 ? 'appNewer' : 'appOlder';
}

export interface PickedAttachmentBytes {
  name: string;
  base64: string;
}

export interface ServerMethods extends ConversationRecoveryMethods {
  'library.get': { params: Record<string, never>; result: LibraryUiState };
  'library.save': { params: { next: LibraryConfig }; result: SaveResult };
  'library.checkSource': { params: { absPath: string }; result: SourceCheck };
  'library.preview': {
    params: { collectionId: string; sourceId: string; rel: string };
    result: LibraryOutcome<PreviewEntry[]>;
  };
  // ── frozen across versions ──
  hello: {
    params: {
      appVersion: string;
      generation: number;
      /** The per-start secret from `<userData>/server-secret`; required before any other method. */
      auth?: string;
    };
    result: {
      serverVersion: string;
      generation: number;
      instance: string;
      pid: number;
      /** Absent when hc couldn't start and the supervisor runs as a plain spawn. */
      supervisor?: SupervisorIdentity;
    };
  };
  /**
   * The stopping transition (D32): refuse new starts with `server_stopping`, settle in-flight launches
   * (C1 beginStopping('restart')), persist, reply, exit. The supervisor exits too, and the app waits
   * for its unique-named terminal to finish (F6); the replacement adopts or late-confirms any launch
   * left unconfirmed (D21).
   */
  'server.restart': { params: { reason: 'update' | 'user' }; result: Empty };
  /**
   * F12, and an older app's way out (D26), as the stopping transition (D32): refuse new starts, settle
   * in-flight launches (C1 beginStopping('stopAll'): still pending, and earlier `unconfirmed` rows,
   * become `superseded`), kill every role=session terminal (never the supervisor) and delete their
   * token rows and bindings, persist, reply, exit SERVER_EXIT.doneCoreIdle. The supervisor runs
   * `hc server stop` only on that code and with no other terminal live, then exits (D17).
   */
  'server.stopAll': { params: Empty; result: { killed: number } };

  // ── lifecycle ──
  'events.subscribe': { params: Empty; result: ServerSnapshot };
  /** On connect and on every change of either key (D7). */
  'server.setLogging': { params: ServerLogging; result: Empty };

  // ── sessions ──
  /**
   * Also the server-internal create behind MCP open_session/open_terminal. Refuses as an RPC error
   * (`server_stopping` while stopping); the MCP opens refuse in their tool result instead (C7
   * DomainOpenOutcome). Emits `sessions.opened` before the `sessions.changed` that
   * first lists the session, so the app applies `focus: false` before it shows it.
   */
  'sessions.create': {
    params: {
      confirm?: PlacementConfirm;
      agentId: string;
      home: string;
      name?: string;
      roots?: string[];
      projectId?: string;
      brief?: BriefRequest;
      /** An `open_terminal` session's argv. */
      command?: SessionCommand;
      openedBy?: SessionOpener;
      /** Without it the session goes to the focused window. */
      placement?: { nearSessionId?: string; focus: boolean };
      cardId?: string;
    };
    /** Requested roots that were dropped, with why (today's openRepo:result toast). */
    result:
      | { sessionId: string; droppedRoots?: DroppedRoot[]; refusal?: never }
      | { refusal: ProjectMoveRefusal; sessionId?: never; droppedRoots?: never };
  };
  /**
   * Spawns if not live; concurrent calls for one session share one spawn (F2). Resolves on hc's
   * reply or a core connection loss, never a clock; the loss is a `spawn_unconfirmed` refusal and the
   * session shows `unconfirmed` until it registers late or a person retries or discards it (D21).
   * `prelude` comes from C7 ScrollbackPort. `mode: 'view'` never spawns: a live session attaches,
   * any other answers `viewed`. Absent or unknown = 'run', so an older app's start is unchanged.
   */
  'sessions.start': {
    params: { sessionId: string; mode?: TermStartMode };
    result: SessionStartResult;
  };
  /**
   * A person's Retry launch on an unconfirmed session: a new launch with new ids and a new token; the
   * old row becomes `superseded`, and a late registration of it is killed and logged (D21).
   */
  'sessions.retryLaunch': { params: { sessionId: string }; result: SessionStartResult };
  /** A person's Discard: revokes the unconfirmed row (C1 `discardLaunch`); the session goes `none`. */
  'sessions.discardLaunch': { params: { sessionId: string }; result: Empty };
  /**
   * In place: C1 `retire` (no exit), status stays `running`, restartSeq bumps; the remounted pane's
   * `sessions.start` is the spawn.
   */
  'sessions.restart': {
    params: { sessionId: string; expectedGeneration?: number | null };
    result: Reply<'agentScope:result'>;
  };
  'sessions.reparent': {
    params: { sessionIds: string[]; parentId: string | null };
    result: import('../session-manager').ReparentResult;
  };
  'sessions.relaunch': {
    params: { sessionIds: string[]; background?: true };
    result: { relaunched: string[] };
  };
  /** The same server-local close as C7 DomainPort.closeSession. */
  'sessions.remove': { params: { sessionId: string }; result: Empty };
  'sessions.duplicate': { params: { sessionId: string }; result: { sessionId: string } };
  'sessions.mutate': {
    params: { sessionId: string; mutation: SessionMutation };
    result: Reply<'session:opResult'>;
  };
  'sessions.reorder': { params: Msg<'reorderSessions'>; result: Empty };
  'sessions.addDirs': { params: Msg<'session:addDirsToAgent'>; result: Reply<'agentScope:result'> };
  'sessions.dismissScope': { params: Msg<'session:dismissAgentScope'>; result: Empty };
  'sessions.probeFolders': { params: Msg<'folder:probe'>; result: Reply<'folder:probeResult'> };

  // ── stores owned by the server ──
  'projects.create': { params: Msg<'project:create'>; result: Reply<'project:created'> };
  /** Failures are RPC errors, as for projects.delete and projects.reorder. */
  'projects.rename': { params: Msg<'project:rename'>; result: Empty };
  'projects.deletePreview': { params: { id: string }; result: { rules: SpaceRuleChange[] } };
  'projects.delete': { params: { id: string }; result: Empty };
  'projects.reorder': { params: Msg<'project:reorder'>; result: Empty };
  'launchers.rescan': { params: Empty; result: Empty };
  'launchers.addCustom': { params: Msg<'launcher:addCustom'>; result: Reply<'launcher:added'> };
  'launchers.removeCustom': { params: Msg<'launcher:removeCustom'>; result: Empty };
  'launchers.preview': { params: Msg<'launch:preview'>; result: Reply<'launch:previewResult'> };
  'briefs.probe': { params: Msg<'brief:probe'>; result: Reply<'brief:probed'> };
  'briefs.agentPreview': {
    params: Msg<'brief:agentPreview'>;
    result: Reply<'brief:agentPreviewed'>;
  };
  'timers.set': { params: Msg<'timer:set'>; result: { error?: Reply<'timer:error'> } };
  'timers.offer': { params: Msg<'timer:offer'>; result: Empty };
  'timers.cancel': { params: Msg<'timer:cancel'>; result: Empty };
  'timers.renew': { params: Msg<'timer:renew'>; result: Empty };
  'timers.sendNow': { params: Msg<'timer:sendNow'>; result: Empty };
  'timers.sendOnce': { params: Msg<'timer:sendOnce'>; result: Empty };
  /** e2e-only clock seam; refused unless the server was started with --e2e. */
  'timers.test': { params: Msg<'timer:test'>; result: Empty };
  /** Per-session auto-resume override (spec 2026-11-13-scheduler-auto-resume §3 "Server protocol"). */
  'scheduler.setSessionAutoResume': {
    params: { sessionId: string; mode: SessionAutoResume };
    result: Empty;
  };
  'scheduler.history': {
    params: { sessionId: string };
    result: { jobs: Job[]; episodes: LimitEpisode[] };
  };
  /**
   * From the renderer's key-scoped `updateServerSettings{patch}`, never from a whole-object
   * `updateSettings`, so a stale window can't revert another's change (D7). Coerced server-side; the
   * reply is the whole stored object.
   */
  'serverSettings.patch': {
    params: { patch: Partial<ServerSettings> };
    result: { settings: ServerSettings };
  };
  // Linked machines (docs/plans/2026-11-14-conduit-network-machinery.plan.md "C2 additions").
  /** The inviter sets trust. Omitted for existing own-pairing callers. */
  'pairing.start': {
    params: { trust?: LinkTrust };
    result: {
      pairingId: string;
      code: [string, string, string];
      inviteAddresses?: InviteAddress[];
      addresses: string[];
      expiresAt: string;
    };
  };
  'pairing.join': {
    params: { code: string; addresses: InviteAddress[]; expectedTrust?: LinkTrust };
    result: { pairingId: string };
  };
  /** Both sides confirm the fingerprint. A guest confirmation includes a local name for the peer. */
  'pairing.confirm': { params: { pairingId: string; peerName?: string }; result: Empty };
  'pairing.decline': { params: { pairingId: string }; result: Record<string, never> };
  'pairing.cancel': { params: { pairingId: string }; result: Record<string, never> };
  'link.setAlertsMuted': { params: { machineId: string; muted: boolean }; result: Empty };
  'link.list': { params: Record<string, never>; result: NetworkState };
  /** Dials an ssh target and links it; the interim producer until the machine registry (slice 4). */
  'link.sshAdd': { params: { ssh: SshEndpoint }; result: AddSshPeerResult };
  'link.sshBootstrap': { params: { target: string }; result: BootstrapResult };
  /** Revoke a guest link and remove its local shares. */
  'link.remove': { params: { linkId: string }; result: Empty };
  'shares.setSessionLevel': {
    params: { linkId: string; sessionId: string; level: GuestSessionLevel };
    result: Empty;
  };
  'shares.setSpaceLevel': {
    params: { linkId: string; spaceId: string; level: GuestAccessLevel; confirmed: boolean };
    result: Empty;
  };
  'shares.setLabel': {
    params: { linkId: string; sessionId: string; label: string | null };
    result: Empty;
  };
  'link.renameGuest': { params: { linkId: string; name: string }; result: Empty };
  'link.revoke': { params: { machineId: string }; result: Record<string, never> };
  /** The owner's needs-person pane: a visible ssh terminal on the dialer's control dir (spec 4.2). */
  'machines.openNeedsPerson': { params: { target: string }; result: { sessionId: string } };
  /** The owner's Machines UI runs the same code as the MCP tools (spec 9.1; plan CON-41). */
  'machines.connect': { params: { machine: string }; result: ConnectMachineResult };
  'machines.disconnect': { params: { machine: string }; result: DisconnectMachineResult };
  'machines.rename': { params: { machineId: string; name: string }; result: Record<string, never> };
  /** Local only: forgets the record without a tombstone, so B's sessions and pin survive (spec 4.2). */
  'machines.remove': { params: { machineId: string }; result: Record<string, never> };
  'machines.sshHosts': { params: Record<string, never>; result: { hosts: string[] } };
  // Owner-only agent setup (plan CON-47): no MCP tool reaches these, so agents can't install (RS-D12).
  'machines.setMode': {
    params: { machineId: string; mode: MachineMode };
    result: Record<string, never>;
  };
  'machines.openSetupPane': {
    params: { machineId: string; cli: AgentCli; step: AgentSetupStep };
    result: { sessionId: string };
  };
  'machines.probeAgents': { params: { machineId: string }; result: { agents: string[] } };
  'link.setCapability': {
    params: { machineId: string; capability: Capability; on: boolean; expectedToken: string };
    result: Record<string, never>;
  };
  'link.setAddresses': {
    params: { machineId: string; addresses: string[] };
    result: Record<string, never>;
  };

  'remote.config': { params: { machineId: string; op: ConfigOp }; result: ConfigReply };
  'remote.attach': {
    params: { machineId: string; sessionId: string };
    result: {
      viewId: string;
      firstPaint: string;
      size: TermGeometry;
      windowsPty: WindowsPtyInfo | null;
      drive: boolean;
    };
  };
  'remote.detach': { params: { viewId: string }; result: Empty };
  'remote.stageImages': {
    params: { machineId: string; sessionId: string; images: TerminalImageWire[] };
    result: { batchId: string; paths: string[]; windows: boolean };
  };
  'remote.discardImages': {
    params: { machineId: string; sessionId: string; batchId: string };
    result: Empty;
  };
  'remote.agent': {
    params: { machineId: string; requestId: string; op: AgentOp };
    result: RemoteAgentReply;
  };
  'remote.input': { params: { machineId: string; sessionId: string; data: string }; result: Empty };
  'remote.resize': {
    params: {
      machineId: string;
      sessionId: string;
      cols: number;
      rows: number;
      viewId?: string;
      claim?: boolean;
    };
    result: Empty;
  };
  'remote.open': {
    params: { machineId: string; agentId: string; folder: string };
    result: { sessionId: string };
  };
  'remote.close': { params: { machineId: string; sessionId: string }; result: Empty };
  /** Files in a remote session's folders, served and confined by B (plan CON-43). */
  'remote.fs.list': {
    params: { machineId: string; sessionId: string; path: string };
    result: { path: string; entries: DirEntryDTO[] };
  };
  'remote.fs.read': {
    params: { machineId: string; sessionId: string; path: string };
    result: FileContentDTO;
  };
  /** A save, written by B only if the file still hashes to `expect` (plan CON-44). */
  'remote.fs.write': {
    params: {
      machineId: string;
      sessionId: string;
      path: string;
      data: string;
      expect: string | null;
    };
    result: RemoteWriteResult;
  };
  'remote.fs.stat': {
    params: { machineId: string; sessionId: string; path: string };
    result: { kind: 'file' | 'dir'; size: number; mtimeMs: number };
  };
  'remote.fs.watch': {
    params: { machineId: string; sessionId: string; path: string };
    result: { watchId: string };
  };
  'remote.fs.unwatch': { params: { watchId: string }; result: Empty };
  /** A read of B's git state for a remote session's repo, served and confined by B (plan CON-45). */
  'remote.git': {
    params: { machineId: string; sessionId: string; root: string; op: GitOp; args: GitReqArgs };
    result: GitResult;
  };

  // ── UI facts from the app ──
  'ui.presence': { params: { windows: WindowPresence[] }; result: Empty };

  // ── MCP ──
  /** Renderer `mcp:*` messages tunnelled unchanged, with the sender window, checked for ask ownership. */
  'mcp.fromRenderer': {
    params: {
      windowId: number;
      message: Extract<WebviewToHost, { type: `mcp:${string}` }>;
      pickedAttachments?: PickedAttachmentBytes[];
    };
    result: { reply?: HostToWebview };
  };
  'mcp.installStatus': { params: { projectPath: string | null }; result: McpInstallStatus };
  'mcp.setupStatus': { params: Record<string, never>; result: SetupStatus };
  'mcp.setupPlan': { params: { request: unknown }; result: SetupPlan };
  'mcp.setupApply': { params: { id: unknown }; result: SetupResult[] };
  'mcp.installAct': { params: { request: McpInstallRequest }; result: McpInstallResult };
}
export type ServerMethod = keyof ServerMethods;

/**
 * App → server notifications, no reply. The server's attach is the only active viewer (D19): it
 * applies the app's requested size, so PTY size = xterm size still holds, and every byte into a PTY
 * goes through its PtyWriter. They share the one ordered pipe, so a resize and facts sent before
 * `sessions.start` shape the first attach.
 */
export interface ServerNotifications {
  /**
   * Keystrokes, and xterm's own focus reports, the only focus producer as today: the server never
   * sends FOCUS frames. `onRendererInput` (typed tracker, draft state, attention) runs before the
   * write. While C2 is down the app drops them and shows input paused; a late keystroke could answer
   * a prompt (D29).
   */
  'term.input': { sessionId: string; generation: number; data: string };
  'term.resize': { sessionId: string; claim?: boolean } & TermGeometry;
  /**
   * From the renderer's `term:facts` (lead-owned, W7 implements). The server keeps the last per
   * session and passes it as `display` on every attach, so hc answers display queries.
   */
  'term.facts': { sessionId: string; facts: DisplayFacts };
  /**
   * The app's watcher lost or renamed a watched folder (today's SessionFolderRuntime `suspect`). The
   * health poll only rechecks folders already marked missing, so this is the only signal for a
   * healthy one. The server rechecks it only if `path` is one of that session's own folders (home or
   * a root), else ignores it. W7 sends it, W4 consumes it.
   */
  'folders.suspect': { sessionId: string; path: string };
  /**
   * The OS resumed from suspend or unlocked (Electron powerMonitor, which the server can't see): the
   * server re-evaluates due timers at once, as main.ts does today. W7 sends it, W4 consumes it.
   */
  'system.resumed': Empty;
}
export type ServerNotification = keyof ServerNotifications;

export const CONFIG_OP_MS = 15_000;

export interface ServerEvents {
  /**
   * Coalesced (≤ every 150 ms) full list; the session count is small enough that deltas don't pay.
   * The only source of session status: an observer link's CLOSE is never read as an exit.
   */
  'sessions.changed': { sessions: SessionView[] };
  /**
   * A created session to place: near the opener, focused or not. Sessions created with no app
   * running go to the focused (else first) window at launch.
   */
  'sessions.opened': { sessionId: string; openerSessionId?: string; focus: boolean };
  /**
   * Host-composed bytes for the pane (C7 ScrollbackPort.show), already in the ring. The app writes
   * them into the xterm the way it writes `prelude`; mid-stream ones come framed ESC7…ESC8.
   */
  'term.show': { sessionId: string; data: string };
  'term.size': { sessionId: string; size: TermGeometry; owner: SizeOwnerState };
  /**
   * A message for a renderer: mcp:state/ask/askClosed/ui/thread, openFileInEditor, activateSession.
   * `raise` brings the routed window to the front: today's focus_session raises only when the target
   * window differs from the caller's, and only the server knows both owners.
   */
  'ui.post': { route: UiRoute; message: HostToWebview; raise?: boolean };
  'approvals.changed': { pending: PendingAsk[] };
  /** The app decides whether to show an OS notification (D9). */
  'attention.edge': {
    sessionId: string;
    kind: 'run-end' | 'bell' | 'urgent-message' | 'ask' | 'request';
    requestKind?: RequestKind;
    count?: number;
  };
  'attention.flash': { sessionId: string };
  'serverSettings.changed': { settings: ServerSettings };
  'data.changed': { [K in DataStore]: { store: K; value: DataStores[K] } }[DataStore];
  'runtime.changed': RuntimeHealth;
  /**
   * One fire, with today's `timer:fired` payload, emitted before the coalesced `timers.changed`:
   * `timer:state` can't tell a fire from an edit, and the renderer's late/missed/failed toasts read
   * this pre-fire record.
   */
  'timers.fired': Reply<'timer:fired'>;
  'timers.changed': Reply<'timer:state'>;
  'server.stopping': { reason: 'update' | 'user' | 'idle' | 'stopAll' };
  'library.changed': LibraryUiState;
  'network.changed': NetworkState;
  'remote.configChanged': {
    machineId: string;
    revs: Extract<LinkFrame, { t: 'config.changed' }>['revs'];
  };
  'remote.attention': {
    machineId: string;
    sessionId: string;
    machineName: string;
    label: string;
    kind: 'run-end' | 'needs-you';
    requestKind?: RequestKind;
    count?: number;
  };
  'remote.data': { viewId: string; data: string };
  'remote.owner': { viewId: string; owner: SizeOwnerState };
  'remote.fs.changed': { watchId: string; paths: string[] };
  'remote.state': {
    viewId: string;
    state: 'live' | 'frozen' | 'exited' | 'resyncing';
    since: string | null;
    size: TermGeometry | null;
  };
  /**
   * The app fell behind; call events.subscribe again. `seq` is the first event this peer did not get,
   * and nothing more arrives on this connection until it re-subscribes.
   */
  missed: { seq: number };
}
export type ServerEvent = keyof ServerEvents;

export interface ServerEventEnvelope<E extends ServerEvent = ServerEvent> {
  seq: number;
  type: E;
  data: ServerEvents[E];
}

/**
 * `server_stopping`: a `sessions.create` during the stopping transition (D32). Starts refuse in
 * SessionStartResult instead, MCP opens in their tool result (C7 DomainOpenOutcome). A stale
 * `term.input` generation is dropped silently, so no error kind exists for it.
 */
type RemoteAgentSuccess = Omit<Extract<LinkFrame, { t: 'agent.res'; ok: true }>, 't' | 'id'>;
type RemoteAgentRefusal = Omit<Extract<LinkFrame, { t: 'agent.res'; ok: false }>, 't' | 'id'>;
export type RemoteAgentReply =
  | RemoteAgentSuccess
  | RemoteAgentRefusal
  | {
      ok: false;
      error: 'peer_unreachable' | 'peer_incompatible' | 'peer_revoked' | 'no_answer';
      message: string;
    };

export type ServerErrorKind =
  | 'not_found'
  | 'conflict'
  | 'refused'
  | 'unavailable'
  | 'invalid'
  | 'invalid_value'
  | 'server_stopping'
  | 'peer_unreachable'
  | 'peer_revoked'
  | 'capability_off'
  | 'needs_confirmation'
  | 'pairing_failed'
  // A remote file request (plan CON-43): the peer is too old to serve it, or the answer exceeds a frame.
  | 'peer_incompatible'
  | 'too_large';

/**
 * Every server event travels as one JSON-RPC notification method, so a reader dispatches on
 * `params.type` and orders on `params.seq` without a method table per event.
 */
export const SERVER_EVENT_METHOD = 'event';
export interface ServerEventNotification<E extends ServerEvent = ServerEvent> {
  jsonrpc: '2.0';
  method: typeof SERVER_EVENT_METHOD;
  params: ServerEventEnvelope<E>;
}

/**
 * Domain refusals share one JSON-RPC code; the kind is in `data`. Parse/invalid-request/
 * method-not-found keep the standard JSON-RPC codes.
 */
export const SERVER_ERROR_RPC_CODE = -32000;
export interface ServerRpcError {
  code: typeof SERVER_ERROR_RPC_CODE;
  message: string;
  data: { kind: ServerErrorKind };
}

/**
 * The frozen calls' required field names; contracts.test.ts fails if they change within a
 * generation. Optional fields may be added beside them.
 */
export const FROZEN_SHAPES = {
  hello: {
    params: ['appVersion', 'generation'],
    result: ['serverVersion', 'generation', 'instance', 'pid'],
  },
  'server.restart': { params: ['reason'], result: [] },
  'server.stopAll': { params: [], result: ['killed'] },
} as const satisfies Partial<
  Record<ServerMethod, { params: readonly string[]; result: readonly string[] }>
>;

/**
 * Longest single JSON-RPC line either end accepts before dropping the connection. The channel
 * carries snapshots and events, not file content (the 25 MB image / 50 MB PDF DTOs go over the
 * app's own IPC), so this sits far above any legitimate message and only bounds a runaway peer.
 */
export const SERVER_LINE_MAX_BYTES = 64 * 1024 * 1024;
