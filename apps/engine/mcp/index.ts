import * as path from 'node:path';
import type { AttachmentSnapshot } from '@conduit/workspace/conduit-mcp/attachments';
import type {
  AgentCli,
  McpInstallResult,
  McpInstallStatus,
} from '@conduit/workspace/conduit-mcp/install-types';
import type { PolicyTarget } from '@conduit/workspace/conduit-mcp/policy-types';
import type { AskAnswer, McpUiState, QuietState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { MarkMessage } from '@conduit/workspace/contracts/attention';
import type { LibraryPort } from '@conduit/workspace/contracts/library';
import type {
  PendingAsk,
  ServerEvent,
  ServerEvents,
  ServerNotifications,
  WindowPresence,
} from '@conduit/workspace/contracts/server-protocol';
import type { AdoptedTerminal, LaunchIds } from '@conduit/workspace/contracts/terminal-runtime';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { NO_OWNER_WINDOW, UI_TIMEOUT_MS } from '../conduit-mcp/call-flow';
import {
  type ActivityNote,
  type ConduitMcpHost,
  type ConduitMcpHostDeps,
  createConduitMcpHost,
  type McpRendererMessage,
} from '../conduit-mcp/host';
import type { GateRow, McpInstallDeps } from '../conduit-mcp/install/install';
import type { McpNetworkPort } from '../conduit-mcp/remote-routing';
import type { HookPost } from '../contracts/hook-protocol';
import type {
  DraftPort,
  LaunchPort,
  McpHostDeps,
  ObservedEntry,
  ServerEventSink,
  TokenStorePort,
} from '../contracts/server-ports';
import { RpcFault } from '../transport/pipe';
import type { ClientWindow } from '../workbench/window-part';
import { createBindingStore } from './bindings-file';
import { createShimEndpoint } from './endpoint';
import { createServerInstall, type PreviousShim } from './install';
import { type AppConnection, createPresenceMirror } from './presence';
import { createPersistentTokenStore, type PersistentTokenStoreOptions } from './token-file';
import { createViewers, type Viewer, wantedFor } from './viewers';

export type { AppConnection } from './presence';

/** As main.ts today: input fires per keystroke, a touch per keystroke would write per character. */
const INPUT_TOUCH_INTERVAL_MS = 30_000;

/** One app connection's event stream; the transport sends it to that peer only. */
export type AppEventSink = <E extends ServerEvent>(
  conn: AppConnection,
  type: E,
  data: ServerEvents[E],
) => void;

type HostTestSeams = Pick<
  ConduitMcpHostDeps,
  | 'now'
  | 'sleep'
  | 'storeIo'
  | 'listen'
  | 'tickMs'
  | 'detectGraceMs'
  | 'newAskId'
  | 'setTimer'
  | 'clearTimer'
>;

export interface McpServerDeps extends Omit<McpHostDeps, 'tokens'> {
  /** userData/conduit-mcp: tokens.json, handles.json, messages.log, per-launch configs. */
  dir: string;
  endpointPath: string;
  /** The write-once runtime/shim/ node and script every CLI entry and launch argv points at (D2b). */
  shim: { execPath: string; shimPath: string };
  /** The copied Claude hook client; null = no hooks injected (spec 2026-11-13 §3). */
  hookClientPath: string | null;
  hookLauncher?: string;
  library?: LibraryPort;
  taskParents?: ConduitMcpHostDeps['taskParents'];
  networkLibrary?: ConduitMcpHostDeps['networkLibrary'];
  networkAgents?: ConduitMcpHostDeps['networkAgents'];
  guidePath?: string;
  machineLabel?: () => string;
  onConfigRulesChange?(): void;
  gitBashPath: () => string | undefined;
  /** A hook post the endpoint authenticated. */
  onHook: (sessionId: string, post: HookPost, ids: LaunchIds) => void;
  homeDir: string;
  platform: HostPlatform;
  e2e: boolean;
  log: ConduitMcpHostDeps['log'];
  install: Pick<McpInstallDeps, 'env' | 'userDataDir' | 'onPath' | 'knownHome' | 'io'>;
  host?: HostTestSeams;
  randomToken?: PersistentTokenStoreOptions['randomToken'];
  /**
   * Window-routed ui.post goes to the window's own app connection, under its own window id.
   * Compose provides it from the transport's per-peer send (PipeTransport.emitTo).
   */
  emitTo: AppEventSink;
  /** Who holds Control of an agent's terminal from another device, or here. */
  controller(sessionId: string): { person: string; device: string } | null;
}

export interface ServerMcp {
  /** For W6's spawn and reconcile; W5 alone writes tokens.json. */
  tokens: TokenStorePort;
  /** For W4. */
  launch: LaunchPort;
  /** For W4's runAddDir. */
  draft: DraftPort;
  libraryRoleOf: ConduitMcpHost['libraryRoleOf'];
  /** For the network's remote directory and monitor snapshot (Slice 5). */
  networkPort(): McpNetworkPort;
  agentPort: ConduitMcpHost['agentPort'];
  configPort: ConduitMcpHost['configPort'];
  /** NET's onRevoked: that peer's grants end. */
  /** NET's audit tap: one Activity note row. */
  recordNote(note: ActivityNote): void;
  recordObserved(sessionId: string, cli: AgentCli, entry: ObservedEntry): void;
  tell(sessionId: string, text: string): Promise<void>;
  /** DomainDeps.closeWhenDone: a closeWhenDone program exited; see ConduitMcpHost.closeWhenDone. */
  closeWhenDone(sessionId: string): Promise<void>;
  /** DomainDeps.firstMessage. */
  firstMessage: ConduitMcpHost['firstMessage'];
  /** Startup ordering: see docs/specs/archive/2026-11-01-three-process-architecture.md F1.4.5-6. */
  start(): Promise<void>;
  resumeAdopted(terminals: readonly AdoptedTerminal[]): void;
  stop(): Promise<void>;
  tick(): Promise<void>;
  /** C2 `term.input`: the host's bookkeeping runs before the TypingPort write (F8). */
  /** false when the write was dropped (a stale generation): the bytes never reached the program. */
  termInput(n: ServerNotifications['term.input']): boolean;
  /** Windows and tabs on other devices, each over its own workbench channel. */
  viewers: { add(viewer: Viewer): ClientWindow };
  /** C2 `ui.presence` from one app connection. */
  presence(conn: AppConnection, windows: readonly WindowPresence[]): void;
  appDisconnected(conn: AppConnection): void;
  /** C2 `mcp.fromRenderer`. */
  fromRenderer(
    conn: AppConnection,
    params: {
      windowId: number;
      message: McpRendererMessage;
      pickedAttachments?: AttachmentSnapshot[];
    },
  ): Promise<{ reply?: HostToWebview }>;
  /**
   * An answer from a person on another device, whose access to the session the caller has checked. False when another
   * answer was first, or nothing waits any more.
   */
  answerAsk(askId: string, answer: AskAnswer, device: string): Promise<boolean>;
  /** The sessions and files that request acts on. Null when nothing waits under that id. */
  askTargets(askId: string): readonly PolicyTarget[] | null;
  /** For the snapshot: answerable, not only displayable (F7). */
  pendingAsks(): PendingAsk[];
  uiState(): McpUiState;
  quiet(): QuietState;
  silenced(sessionId: string): void;
  /** The bell's calls from another device of the owner, whom the workbench has checked. */
  mark(message: MarkMessage, reply: (message: HostToWebview) => void): Promise<void>;
  /** After a server-settings change: tool lists and waiting asks re-resolve. */
  refresh(): void;
  setup: Pick<
    ReturnType<typeof createServerInstall>['setup'],
    'status' | 'apply' | 'plan' | 'refresh'
  >;
  prepareProject: ReturnType<typeof createServerInstall>['prepareProject'];
  installStatus(projectPath: string | null): McpInstallStatus;
  /** C2 `mcp.installAct`; the request is coerced here, the renderer is never load-bearing. */
  installAct(request: unknown): McpInstallResult;
  /** For DomainPort.installState. */
  installState: ReturnType<typeof createServerInstall>['userState'];
  /** The packaged startup pass: CLI-entry migration, repair, the one-time gate rules. */
  installStartup(opts: { previous: readonly PreviousShim[]; gateMigrated: boolean }): {
    gateMigrated: boolean;
    rows: GateRow[];
  };
}

/**
 * W5: the W0b host (apps/engine/conduit-mcp/host.ts) inside the server, over C7. Everything here is the
 * server-side wiring the host leaves to its embedder: the persistent token store, the C6 endpoint,
 * the presence mirror and its window events, the C2 window-id namespace, the pending-ask list, and
 * the term.input path.
 */
export function createMcp(deps: McpServerDeps): ServerMcp {
  const now = deps.host?.now ?? Date.now;
  const tokens = createPersistentTokenStore({
    file: path.join(deps.dir, 'tokens.json'),
    now,
    randomToken: deps.randomToken,
    warn: (message, data) => deps.log.warn('conduit-mcp', message, data),
  });
  const bindings = createBindingStore({
    file: path.join(deps.dir, 'bindings.json'),
    warn: (message, data) => deps.log.warn('conduit-mcp', message, data),
  });
  let host: ConduitMcpHost | undefined;
  const presence = createPresenceMirror({
    attention: deps.attention,
    onSessionMoved: (s) => host?.onSessionMoved(s),
    onWindowReset: (w) => host?.onWindowReset(w),
  });

  const asks = new Map<string, PendingAsk>();
  /** Each open app-control UI step, with its window and caller; none outlives UI_TIMEOUT_MS. */
  const uiWaits = new Map<string, { sessionId: string; windowId: number; at: number }>();
  const viewers = createViewers({
    now,
    controller: deps.controller,
    local: (sessionId) => showing(sessionId),
    removed: (id) => host?.onWindowReset(id),
  });
  /** The window that can show this session's question now. */
  const showing = (sessionId: string) => {
    const owner = presence.ownerWindowOf(sessionId);
    return owner !== null && presence.windowReady(owner) ? owner : null;
  };
  const approvalsChanged = () => deps.emit('approvals.changed', { pending: [...asks.values()] });

  const track = (post: ServerEvents['ui.post']) => {
    const m = post.message;
    if (m.type === 'mcp:ask') {
      const { type: _type, ...ask } = m;
      asks.set(m.askId, ask);
      approvalsChanged();
    } else if (m.type === 'mcp:askClosed') {
      if (asks.delete(m.askId)) approvalsChanged();
    } else if (m.type === 'mcp:ui' && post.route.kind === 'window') {
      const t = now();
      // The flow never says when an unanswered step ends; its own bound does.
      for (const [id, w] of uiWaits) if (t - w.at > UI_TIMEOUT_MS) uiWaits.delete(id);
      uiWaits.set(m.requestId, { sessionId: m.sessionId, windowId: post.route.windowId, at: t });
    }
  };

  const emit: ServerEventSink = (type, data) => {
    if (type !== 'ui.post') return deps.emit(type, data);
    // The sink's generic doesn't narrow `data` with `type`; this is that narrowing.
    const post = data as ServerEvents['ui.post'];
    track(post);
    if (post.route.kind !== 'window') return deps.emit('ui.post', post);
    if (post.route.windowId < 0) return toViewer(post.route.windowId, post);
    const local = presence.localOf(post.route.windowId);
    // Thrown, not dropped: the host's UI step then answers window_not_ready instead of timing out.
    if (!local) throw new Error(`window ${post.route.windowId} is gone`);
    deps.emitTo(local.conn, 'ui.post', {
      ...post,
      route: { kind: 'window', windowId: local.windowId },
    });
  };

  /** Asked again as it leaves. What a right was lost for is not sent, and another window is chosen. */
  const toViewer = (id: number, post: ServerEvents['ui.post']): void => {
    const viewer = viewers.get(id);
    const m = post.message;
    if (m.type !== 'mcp:ui' && m.type !== 'openFileInEditor' && m.type !== 'activateSession')
      throw new Error(`${m.type} is not shown in a window on another device`);
    const wanted = wantedFor(m);
    if (!viewer?.may(wanted)) throw new Error(`window ${id} is gone`);
    viewer.send(m, () => {
      // A question waits for this window only, so it ends and the agent asks again.
      if (m.type === 'mcp:ui') return host?.onWindowReset(id);
      const next = viewers.choose(wanted);
      if (next !== null && next < 0) toViewer(next, post);
      else if (next !== null)
        emit('ui.post', { ...post, route: { kind: 'window', windowId: next } });
    });
  };

  /**
   * F7 step 4: a wait answers to its session's owner window in the latest presence, so an app that
   * reconnected (new connection, new namespaced ids) can answer what the old one was shown.
   */
  const answeringWindow = (bound: number, sessionId: string, sender: number): number =>
    // Never for a window on another device: only its own channel answers for it.
    bound > 0 &&
    sender !== bound &&
    presence.ownerWindowOf(sessionId) === sender &&
    presence.windowReady(sender)
      ? bound
      : sender;

  const install = createServerInstall({
    ...deps.install,
    homeDir: deps.homeDir,
    platform: deps.platform,
    execPath: deps.shim.execPath,
    shimPath: deps.shim.shimPath,
    log: deps.log,
  });

  /** The generation each session last launched or was adopted at; any other `spawned` is an adopt. */
  const prepared = new Map<string, number>();
  const resumeAdopted = (
    terminals: readonly Pick<AdoptedTerminal, 'sessionId' | 'generation' | 'launchId'>[],
  ) => {
    for (const t of terminals) {
      if (prepared.get(t.sessionId) === t.generation) continue;
      const def = deps.domain.defOf(t.sessionId);
      if (!def || !host) continue;
      host.resumeLaunch(t.sessionId, def, t, bindings.get(t.sessionId) ?? null);
      prepared.set(t.sessionId, t.generation);
    }
  };
  // Subscribed before the host, so the adopted session's state exists when its spawned handler runs.
  const stopAdopt = deps.runtime.on((e) => {
    // An older generation's late exit must not make the live one's next `spawned` read as an adopt.
    if (e.type === 'exit' && prepared.get(e.sessionId) === e.generation)
      prepared.delete(e.sessionId);
    if (e.type === 'exit' && bindings.get(e.sessionId)?.generation === e.generation)
      bindings.delete(e.sessionId);
    if (e.type !== 'spawned' || prepared.get(e.sessionId) === e.generation) return;
    const terminal = deps.runtime.get(e.sessionId);
    if (terminal) resumeAdopted([terminal]);
  });

  const h = createConduitMcpHost({
    sessions: deps.sessions,
    domain: deps.domain,
    attention: deps.attention,
    typing: deps.typing,
    screens: deps.screens,
    runtime: deps.runtime,
    tokens,
    emit,
    machineId: deps.machineId,
    network: deps.network,
    library: deps.library,
    networkLibrary: deps.networkLibrary,
    networkAgents: deps.networkAgents,
    dir: deps.dir,
    endpointPath: deps.endpointPath,
    execPath: deps.shim.execPath,
    shimPath: deps.shim.shimPath,
    hookClientPath: deps.hookClientPath,
    hookLauncher: deps.hookLauncher,
    guidePath: deps.guidePath,
    machineLabel: deps.machineLabel,
    onConfigRulesChange: deps.onConfigRulesChange,
    gitBashPath: deps.gitBashPath,
    homeDir: deps.homeDir,
    platform: deps.platform,
    e2e: deps.e2e,
    log: deps.log,
    ownerWindowOf: presence.ownerWindowOf,
    windowReady: (id) => (id < 0 ? viewers.get(id) !== undefined : presence.windowReady(id)),
    showWindow: viewers.choose,
    sessionShown: presence.sessionShown,
    onScreen: (id, sessionId) =>
      id < 0 ? (viewers.get(id)?.shows(sessionId) ?? false) : presence.onScreen(id, sessionId),
    createEndpoint: (o) =>
      createShimEndpoint({
        ...o,
        tokens,
        onHook: deps.onHook,
        onSessionContext: (row, request) => {
          const context = o.onSessionContext(row, request);
          if (request.cli === 'claude' && request.mode === 'launch') {
            deps.onHook(
              row.sessionId,
              {
                conduitHook: 1,
                token: request.token,
                event: 'SessionStart',
                payload: request.payload,
              },
              { generation: row.generation, launchId: row.launchId },
            );
          }
          return context;
        },
      }),
    onBindingChanged: (sessionId, binding) => {
      if (binding) bindings.set({ sessionId, ...binding });
      else bindings.delete(sessionId);
    },
    ...deps.host,
  });
  host = h;

  return {
    tokens,
    launch: {
      whenLaunchReady: () => h.whenLaunchReady(),
      prepareNativeLaunch: (sessionId, def, spec) => h.prepareNativeLaunch(sessionId, def, spec),
      prepareLaunch(sessionId, def, spec, ids) {
        prepared.set(sessionId, ids.generation);
        // D28: a binding belongs to one generation.
        bindings.delete(sessionId);
        return h.prepareLaunch(sessionId, def, spec, ids);
      },
      closeHeard: (sessionId) => h.closeHeard(sessionId),
      async onSessionDeleted(sessionId) {
        await h.onSessionDeleted(sessionId);
        bindings.delete(sessionId);
        prepared.delete(sessionId);
      },
    },
    draft: { noteHostInput: (sessionId, data) => h.noteHostInput(sessionId, data) },
    closeWhenDone: (sessionId) => h.closeWhenDone(sessionId),
    firstMessage: h.firstMessage,
    libraryRoleOf: (caller) => h.libraryRoleOf(caller),
    networkPort: () => h.networkPort(),
    agentPort: h.agentPort,
    tell: h.tell,
    configPort: () => h.configPort(),
    recordNote: (note) => h.recordNote(note),
    recordObserved: (sessionId, cli, entry) => h.recordObserved(sessionId, cli, entry),
    start: () => h.start(),
    resumeAdopted,
    async stop() {
      stopAdopt();
      await h.stop();
    },
    tick: () => h.tick(),

    termInput({ sessionId, generation, data }) {
      // A stale generation's write is dropped, so its bytes never reached this program.
      if (deps.runtime.get(sessionId)?.generation !== generation) return false;
      h.onRendererInput(sessionId, data);
      deps.attention.recordInput(sessionId, now());
      deps.sessions.touch(sessionId, INPUT_TOUCH_INTERVAL_MS);
      return deps.typing.write(sessionId, data, { generation });
    },

    viewers: {
      add(viewer) {
        const window = viewers.add(viewer);
        return {
          focus: window.focus,
          remove: window.remove,
          async answer(result) {
            await h.handleRenderer(result, () => {}, window.id);
            uiWaits.delete(result.requestId);
          },
        };
      },
    },

    presence(conn, windows) {
      const before = [...asks.values()].map((ask) => [ask, showing(ask.callerSessionId)] as const);
      presence.update(conn, windows);
      // The app places questions in its windows only when it hears of them.
      const moved = before.some(([{ askId, callerSessionId }, was]) => {
        const now = showing(callerSessionId);
        return asks.has(askId) && now !== null && now !== was;
      });
      if (moved) approvalsChanged();
    },
    appDisconnected(conn) {
      presence.disconnect(conn);
    },

    async fromRenderer(conn, { windowId, message, pickedAttachments }) {
      // Looked up, never allocated: a window no presence named answers nothing.
      let sender = presence.windowIdOf(conn, windowId) ?? NO_OWNER_WINDOW;
      const ask = message.type === 'mcp:askAnswer' ? asks.get(message.askId) : undefined;
      const shown = ask !== undefined && showing(ask.callerSessionId) === sender;
      if (ask && !shown) return {};
      if (message.type === 'mcp:uiResult') {
        const wait = uiWaits.get(message.requestId);
        if (wait) sender = answeringWindow(wait.windowId, wait.sessionId, sender);
      }
      let reply: HostToWebview | undefined;
      await h.handleRenderer(
        message,
        (m) => {
          reply ??= m;
        },
        sender,
        pickedAttachments,
      );
      if (message.type === 'mcp:uiResult') uiWaits.delete(message.requestId);
      // The flow ends an answered ask silently; every other end posts mcp:askClosed.
      if (
        message.type === 'mcp:askAnswer' &&
        shown &&
        (message.answer === 'approve' ||
          message.answer === 'deny' ||
          message.answer === 'always') &&
        asks.delete(message.askId)
      )
        approvalsChanged();
      return reply ? { reply } : {};
    },

    async answerAsk(askId, answer, device) {
      const result = await h.answerAsk(askId, answer, device);
      if (result.ok) return true;
      if (result.reason === 'already_ended') return false;
      throw new RpcFault('unavailable', 'The answer did not count');
    },
    askTargets: h.askTargets,
    pendingAsks: () => [...asks.values()],
    uiState: () => h.uiState(),
    quiet: () => h.quiet(),
    silenced: (sessionId) => h.silenced(sessionId),
    mark: (message, reply) => h.handleRenderer(message, reply, NO_OWNER_WINDOW),
    refresh: () => h.refresh(),

    setup: {
      ...install.setup,
      apply(id) {
        const result = install.setup.apply(id);
        h.onInstallChanged();
        return result;
      },
    },
    prepareProject(request) {
      const plan = install.prepareProject(request);
      return (
        plan && {
          ...plan,
          apply() {
            const result = plan.apply();
            if (result !== 'stale' && result.ok) h.onInstallChanged();
            return result;
          },
        }
      );
    },
    installStatus: (projectPath) => install.status(projectPath),
    installAct(request) {
      const r = install.act(request);
      if (r.ok) h.onInstallChanged();
      return r;
    },
    installState: (cli) => install.userState(cli),
    installStartup(opts) {
      const r = install.startup(opts);
      h.onInstallChanged();
      return r;
    },
  };
}
