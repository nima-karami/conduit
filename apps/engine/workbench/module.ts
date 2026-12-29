import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { Channel } from '@conduit/protocol/network/channel';
import { type FolderError, folderRequests } from '@conduit/protocol/network/folders';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { ConfigArea } from '@conduit/workspace/contracts/machine-config';
import {
  LOCAL_PATH_BATCH,
  type PendingAsk,
  type ServerEvents,
} from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import {
  createTerminalAttachmentStore,
  terminalAttachmentRoot,
} from '@conduit/workspace/terminal-attachments';
import { fsImport } from '@conduit/workspace/workbench/fs-import';
import { deletingIn } from '@conduit/workspace/workbench/fs-mutations';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { z } from 'zod';
import type { EngineModule, SessionReader } from '../compose/module';
import type { PermissionPort } from '../conduit-mcp/permissions/permission-port';
import type { RequestService } from '../conduit-mcp/requests/request-service';
import { machineKey } from '../machine-key';
import type { ChannelHandler } from '../network/session/accept';
import { RpcFault } from '../transport/pipe';
import type { AsksDeps } from './asks-part';
import { openWorkbenchChannel } from './channel';
import { type ConfigDeps, createConfigService } from './config/config-service';
import { createLinksReplaced } from './config/links-replaced';
import { describePaths } from './describe-paths';
import { createTerminalSearch, type TerminalHistory } from './find/find-terminals';
import { createFolderRunner, type FolderRunner } from './folders/folder-runner';
import { createFolderService, OWNER } from './folders/folder-service';
import { createRecentFolders } from './folders/recent-folders';
import { createHost, type HostDeps, type WorkbenchClient } from './host';
import { createInspection } from './inspection';
import type { LibraryFor } from './library-part';
import type { MarkHandler } from './marks-part';
import { createOutbox } from './outbox';
import { parsed } from './part';
import type { PersonMessageHandler } from './person-message-part';
import {
  createPreviewTokens,
  previewRealPath,
  previewStat,
  previewVerdictForRequest,
} from './preview/confine';
import { createResources } from './resources';
import type { SessionEditsDeps } from './sessions/session-edits';
import type { Shown } from './sessions/shown-state';
import type { TimersDeps } from './timers-part';

export interface WorkbenchDeps {
  localRepoPin?: import('./project-part').LocalPinStore;
  mayPaste?(session: string, who: Principal): boolean;
  e2e?: boolean;
  /** Null while this engine has no access check: then only this computer may call. */
  access: AccessCheck | null;
  /** This machine's id in the network, or null while signed out. */
  machine(): string | null;
  /** The person signed in on this computer, known also while the Cloud can't be reached. */
  person(): Promise<string | null>;
  sessions: Pick<SessionReader, 'running' | 'all' | 'roots' | 'space'>;
  /** The sessions, agents and projects as they are now. */
  shown(): Shown;
  userData: string;
  /** Where the engine's bundles are, the folder process among them. */
  serverDir: string;
  log: {
    info(scope: string, message: string, data: Record<string, unknown>): void;
    warn(scope: string, message: string, data?: Record<string, unknown>): void;
  };
  /** To one connection. True once it has left, false when that connection is gone. */
  emit<E extends 'workbench.message' | 'workbench.part' | 'workbench.repos'>(
    connection: number,
    type: E,
    data: ServerEvents[E],
  ): Promise<boolean>;
  trash(path: string): Promise<void>;
  suspect(session: string, folder: string): void;
  terminalFacts?: HostDeps['terminalFacts'];
  terminalHistory?: TerminalHistory;
  run?: SessionEditsDeps['run'];
  timers?: TimersDeps;
  editSession: SessionEditsDeps['editSession'];
  projectOfSpace: SessionEditsDeps['projectOfSpace'];
  answerAsk: AsksDeps['answerAsk'];
  askTargets: AsksDeps['askTargets'];
  mcpState: { read(): McpUiState; answer: RequestService['answerFromDevice'] } | null;
  viewers?: HostDeps['viewers'];
  personMessage?: PersonMessageHandler;
  marks?: MarkHandler;
  permissions: PermissionPort;
  config: ConfigDeps;
  /** Null where this engine can't join a network. */
  library: LibraryFor | null;
  runner?: FolderRunner;
}
export interface WorkbenchModule extends EngineModule {
  folders: ReturnType<typeof createFolderService>;
  /** Something changed one of this machine's settings in another way than `config`. */
  configChanged(area: ConfigArea): void;
  /** A session, or something it shows, changed. */
  sessionsChanged(): void;
  stateChanged(): void;
  timersChanged(): void;
  timerFired(event: { type: 'timer:fired' } & ServerEvents['timers.fired']): void;
  /** The questions agents wait on changed. */
  asksChanged(pending: readonly PendingAsk[]): void;
  askClosed(message: Extract<HostToWebview, { type: 'mcp:askClosed' }>): void;
  /** Whoever started an agent here themselves. Null is this machine's owner. */
  folderUsed(person: string | null, path: string): void;
  /** Another device's client: what each of its messages touches, null for denied, and who answers it. */
  remote: Record<
    'workbench' | 'preview',
    {
      resolve: ReturnType<typeof createResources>;
      open(channel: Pick<Channel, 'name' | 'send' | 'close'>, who: Principal): ChannelHandler;
    }
  >;
  /** The real path of a folder this person may start an agent in. */
  openFolder(who: Principal, path: string): Promise<NetworkResult<string>>;
}

const client = z.string().min(1).max(128);
const windowParams = z.strictObject({ client });
const openParams = z.strictObject({
  client,
  folders: z.array(z.string()).optional(),
  focused: z.boolean().optional(),
});
const postParams = z.strictObject({ client, message: z.looseObject({ type: z.string() }) });
const previewParams = z.strictObject({
  token: z.string(),
  segments: z.array(z.string()).max(1024),
});
const describeParams = z.strictObject({
  paths: z.array(z.string().min(1)).max(LOCAL_PATH_BATCH),
  findRepos: z.boolean().optional(),
});
const importParams = z.strictObject({
  client,
  sources: z.array(z.string()),
  targetDir: z.string().min(1),
  opts: z
    .strictObject({ onConflict: z.enum(['error', 'replace', 'rename']).optional() })
    .optional(),
});
const callParams = z.strictObject({ client, call: z.string(), args: z.array(z.unknown()).max(8) });

const folderFailure: Record<FolderError, NetworkErrorCode> = {
  offline: 'machine_offline',
  denied: 'no_access',
  blocked: 'no_access',
  'not-found': 'not_found',
  'not-a-folder': 'invalid',
  timeout: 'timeout',
};

interface Window {
  focus(): void;
  client: WorkbenchClient;
  /** What Desktop remembers as opened here, beside the folders of the sessions. */
  remembered(): readonly string[];
  remember(folders: readonly string[]): void;
  close(): void;
}

export function createWorkbenchModule(d: WorkbenchDeps): WorkbenchModule {
  const runner =
    d.runner ?? createFolderRunner({ entry: path.join(d.serverDir, 'folder-process.js') });
  const recent = createRecentFolders(path.join(d.userData, 'recent-folders.json'), (code) =>
    d.log.warn('folders', 'recent folders failed', { code }),
  );
  const folders = createFolderService({
    profile: d.userData,
    runner,
    recent,
    access(who) {
      const id = d.machine();
      if (!d.access || !id) return { ok: false, error: 'no_access' };
      return d.access.decide(who, 'folders.browse', { kind: 'machine', id });
    },
    running: () => d.sessions.running().map((id) => d.sessions.roots(id)),
  });

  const moves = createUnfinishedMoves(path.join(d.userData, 'unfinished-moves'));
  void moves.recover().then(
    (count) => {
      if (count.restored + count.left) d.log.info('files', 'unfinished moves', count);
    },
    () => d.log.warn('files', 'unfinished moves could not be read'),
  );
  void rm(deletingIn(d.userData), { recursive: true, force: true }).catch(() =>
    d.log.warn('files', 'what is left of deleted items could not be removed'),
  );
  const connections = new Map<number, Map<string, Window>>();
  const inspections = new Map<number, ReturnType<typeof createInspection>>();
  function inspection(connection: number) {
    const current = inspections.get(connection) ?? createInspection();
    inspections.set(connection, current);
    return current;
  }
  const tokens = createPreviewTokens(machineKey(path.join(d.userData, 'preview.key')));
  const config = createConfigService(d.config);
  const links = createLinksReplaced(path.join(d.userData, 'network', 'links-replaced.json'));
  const watching = new Set<() => void>();
  const shown = {
    read: d.shown,
    onChanged(listener: () => void) {
      watching.add(listener);
      return () => void watching.delete(listener);
    },
  };
  const attachments =
    d.mayPaste &&
    createTerminalAttachmentStore(
      terminalAttachmentRoot(path.join(d.userData, 'workbench'), true),
      () => d.log.warn('terminal', 'Could not remove a staged image'),
    );
  const history = d.terminalHistory;
  const terminals = history && {
    history,
    search: createTerminalSearch({
      entry: path.join(d.serverDir, 'terminal-lines-worker.js'),
      failed: () => d.log.warn('find', 'The search of terminals stopped'),
    }),
  };
  history?.onForgotten((session) => terminals?.search.forget(session));
  const host = createHost({
    ...d,
    moves,
    folders,
    tokens,
    config,
    links,
    shown,
    attachments,
    terminals,
  });
  const previewRoot = (token: string) => tokens.rootOf(token, host.sessionRoots());
  const resolve = createResources({
    ...d,
    previewRoot,
    requestSession: (id) =>
      d.mcpState?.read().requests.open.find((r) => r.id === id && !r.remote)?.session ?? null,
    timerSession: d.timers?.timerSession,
    askedBy: (askId) =>
      host.asks.pending().find((ask) => ask.askId === askId)?.callerSessionId ?? null,
  });
  /** Only this computer's own Desktop reaches these: a remote client comes in through its sealed channel. */
  function openWindow(connection: number, client: string): Window {
    let remembered: readonly string[] = [];
    const outbox = createOutbox({
      whole: (message) => d.emit(connection, 'workbench.message', { client, message }),
      part: (part) => d.emit(connection, 'workbench.part', { client, ...part }),
    });
    const test = d.e2e ? inspection(connection) : undefined;
    let focus = () => {};
    const own = host.open('local', outbox.send, () => remembered, {
      repos(sessions) {
        void d
          .emit(connection, 'workbench.repos', { client, sessions })
          .catch(() => d.log.warn('workbench', 'Could not send repositories'));
      },
      onFocus(run) {
        focus = run;
      },
      pause: test?.pause,
      inspect: (project) => test?.projects.set(client, project),
    });
    return {
      client: own,
      focus: () => focus(),
      remembered: () => remembered,
      remember(folders) {
        remembered = folders;
        host.foldersChanged();
      },
      close() {
        test?.projects.delete(client);
        own.close();
        outbox.close();
      },
    };
  }

  /** The first window that opens the project of an item brings that item back. */
  async function settleMoves(connection: number, client: string) {
    const opened = () => [
      ...host.sessionRoots(),
      ...[...connections.values()].flatMap((windows) =>
        [...windows.values()].flatMap((window) => window.remembered()),
      ),
    ];
    try {
      for (const place of await moves.settle(opened))
        await d.emit(connection, 'workbench.message', {
          client,
          message: {
            type: 'error',
            message: `Conduit stopped while it was moving or copying an item. It is at ${place} now, and goes back once its project is open and its old name is free.`,
          },
        });
    } catch {
      d.log.warn('files', 'unfinished moves could not be read');
    }
  }

  async function handle(method: string, params: unknown, connection: number): Promise<unknown> {
    const windows = connections.get(connection) ?? new Map<string, Window>();
    if (d.e2e && method === 'workbench.inspect') return inspection(connection).handle(params);
    switch (method) {
      case 'workbench.open': {
        const { client, folders: remembered = [], focused } = parsed(openParams, params);
        const window = windows.get(client) ?? openWindow(connection, client);
        if (focused) window.focus();
        if (!focused || !windows.has(client)) window.remember(remembered);
        windows.set(client, window);
        connections.set(connection, windows);
        void settleMoves(connection, client);
        return {};
      }
      case 'workbench.preview': {
        const address = parsed(previewParams, params);
        const remembered = [...windows.values()].flatMap((window) => window.remembered());
        const roots = [...host.sessionRoots(), ...remembered];
        const verdict = await previewVerdictForRequest(
          tokens,
          address,
          roots,
          previewStat,
          previewRealPath,
        );
        if (verdict.ok) return verdict;
        return { ok: false, reason: verdict.reason, status: verdict.status };
      }
      case 'workbench.close': {
        const { client } = parsed(windowParams, params);
        windows.get(client)?.close();
        windows.delete(client);
        return {};
      }
      case 'workbench.post': {
        const { client, message } = parsed(postParams, params);
        await named(windows, client).client.post(message);
        return {};
      }
      case 'workbench.describePaths': {
        const { paths, findRepos } = parsed(describeParams, params);
        return describePaths(paths, findRepos);
      }
      case 'workbench.import': {
        const { client, sources, targetDir, opts } = parsed(importParams, params);
        const window = named(windows, client);
        const roots = () =>
          connections.get(connection)?.get(client) === window
            ? [...host.sessionRoots(), ...window.remembered()]
            : [];
        return fsImport(sources, targetDir, roots, { trash: d.trash, moves }, opts);
      }
      case 'workbench.call': {
        const { client, call, args } = parsed(callParams, params);
        return named(windows, client).client.call(call, args);
      }
      default:
        throw new RpcFault('invalid', 'Unknown workbench method');
    }
  }

  return {
    folders,
    remote: {
      workbench: {
        resolve,
        open: (channel, who) => openWorkbenchChannel(host, channel, who, d.log),
      },
      preview: { resolve, open: host.openPreview },
    },
    async openFolder(who, folder) {
      const q = folderRequests.list.safeParse({ path: folder, hidden: false });
      if (!q.success) return { ok: false, error: 'invalid' };
      const opened = await folders(who).list(q.data);
      return opened.ok
        ? { ok: true, value: opened.value.path }
        : { ok: false, error: folderFailure[opened.error] };
    },
    configChanged: config.changed,
    sessionsChanged() {
      const running = new Set(d.sessions.running());
      void attachments?.releaseMissing((session) => running.has(session));
      for (const listener of watching) listener();
    },
    stateChanged: host.stateChanged,
    timersChanged: host.timersChanged,
    timerFired: host.timerFired,
    asksChanged: host.asks.changed,
    askClosed: host.asks.closed,
    folderUsed: (person, folder) => recent.used(person ?? OWNER, folder),
    handle: (method, params, connection) =>
      method.startsWith('workbench.') ? handle(method, params, connection) : null,
    connectionClosed(connection) {
      for (const window of connections.get(connection)?.values() ?? []) window.close();
      inspections.get(connection)?.close();
      inspections.delete(connection);
      connections.delete(connection);
    },
    async start() {},
    async close() {
      for (const connection of [...connections.keys()]) this.connectionClosed(connection);
      for (const test of inspections.values()) test.close();
      inspections.clear();
      host.close();
      await attachments?.releaseMissing(() => false);
      config.stop();
      runner.close();
    },
  };
}

function named(windows: Map<string, Window>, client: string): Window {
  const window = windows.get(client);
  if (!window) throw new RpcFault('not_found', 'This window is not open');
  return window;
}
