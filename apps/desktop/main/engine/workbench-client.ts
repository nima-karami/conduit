import type { HostCallName, LocalCallName } from '@conduit/workspace/contracts/client-host';
import { givenArguments } from '@conduit/workspace/contracts/given-arguments';
import { documentReadKey, noAnswer } from '@conduit/workspace/contracts/no-answer';
import {
  APP_HELLO_TIMEOUT_MS,
  type ServerEventEnvelope,
  type ServerEvents,
  type ServerMethods,
  type WorkbenchHoldPoint,
} from '@conduit/workspace/contracts/server-protocol';
import { reviewWriteId } from '@conduit/workspace/contracts/workbench-replies';
import type { LspCallType, LspResult } from '@conduit/workspace/lsp-protocol';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { faultCode, isServerDown, SERVER_DOWN_MESSAGE } from './server-calls';
import { ServerCallError, type ServerClient } from './server-client';
import { createWindowLanguages } from './window-languages';

export interface WorkbenchClientDeps {
  /** The app's own connection is up, so the engine is one this app can talk to. */
  whenReady(): Promise<unknown>;
  connect(): ServerClient;
  /** Folders opened here before. The engine knows only those of its sessions. */
  folders(): string[];
  repos(windowId: number, sessions: ServerEvents['workbench.repos']['sessions']): void;
  deliver(windowId: number, message: HostToWebview): void;
  /** Work nobody waits for went wrong. The code only: a message can hold a path. */
  failed(code: string): void;
}
/** `subscribe` types an event's data by its name only this way. */
type AnyEvent = { [E in keyof ServerEvents]: ServerEventEnvelope<E> }[keyof ServerEvents];
interface Window {
  /** Null until the window says which files it has open. */
  watched: string[] | null;
  visible?: string[];
  /** The engine was away while this window was open: changes and reads may have been lost. */
  missed: boolean;
  /** Folders asked for and not answered yet. */
  folders: Set<string>;
  /** Files whose leave to save went with an old connection: only reading one gives it. */
  unread: Set<string>;
  /** What it shows and the engine keeps up to date for it, in the order it asked. */
  shown: Map<string, WebviewToHost>;
  linkRetries: Map<string, WebviewToHost>;
  languages: ReturnType<typeof createWindowLanguages>;
}
type Connection = { server: ServerClient; opened: Map<number, Promise<unknown>> };

function shownBy(message: WebviewToHost): string | null {
  switch (message.type) {
    case 'changes:subscribe':
    case 'requestProject':
      return message.type;
    case 'review:loadNotes':
      return JSON.stringify([message.type, message.root]);
    default:
      return documentReadKey(message);
  }
}
function show({ shown }: Window, message: WebviewToHost): boolean {
  const key = shownBy(message);
  if (key === null) return false;
  shown.delete(key);
  shown.set(key, message);
  return true;
}

/**
 * This app's windows as clients of the engine's workbench. They have a connection of their own: terminals share the
 * app's other one, and a key must not wait behind a large file.
 */
export function createWorkbenchClient(d: WorkbenchClientDeps) {
  const windows = new Map<number, Window>();
  const minimized = new Set<number>();
  /** A window's last messages can arrive after it closed. Electron never uses an id again. */
  const gone = new Set<number>();
  let current: Promise<Connection> | null = null;

  function deliver(windowId: number, message: HostToWebview): void {
    if (message.type === 'dirEntries') windows.get(windowId)?.folders.delete(message.path);
    windows.get(windowId)?.languages.delivered(message);
    d.deliver(windowId, message);
  }

  async function connect(): Promise<Connection> {
    await d.whenReady();
    const server = d.connect();
    const parts = new Map<string, string[]>();
    const join = ({ client, id, more, body }: ServerEvents['workbench.part']) => {
      const key = `${client} ${id}`;
      const bodies = [...(parts.get(key) ?? []), body];
      if (more) return void parts.set(key, bodies);
      parts.delete(key);
      deliver(Number(client), JSON.parse(bodies.join('')));
    };
    await server.open();
    server.onClose(() => {
      current = null;
      for (const window of windows.values()) {
        window.missed = true;
        window.languages.disconnected();
      }
      restoreAgain();
    });
    try {
      await server.subscribe(
        {
          snapshot() {},
          event(e: AnyEvent) {
            if (e.type === 'workbench.message') deliver(Number(e.data.client), e.data.message);
            else if (e.type === 'workbench.part') join(e.data);
            else if (e.type === 'workbench.repos') {
              const id = Number(e.data.client);
              if (windows.has(id)) d.repos(id, e.data.sessions);
            }
          },
        },
        APP_HELLO_TIMEOUT_MS,
        'workbench',
      );
    } catch (error) {
      server.close();
      throw error;
    }
    return { server, opened: new Map() };
  }

  function connection(): Promise<Connection> {
    if (current) return current;
    const made = connect();
    current = made;
    made.catch(() => {
      if (current === made) current = null;
    });
    return made;
  }

  const open = ({ server }: Connection, windowId: number) =>
    server.call('workbench.open', { client: String(windowId), folders: d.folders() });

  function windowOf(windowId: number): Window {
    if (gone.has(windowId)) throw new ServerCallError('not_found', 'This window is closed');
    const window = windows.get(windowId) ?? {
      watched: null,
      missed: false,
      folders: new Set(),
      unread: new Set(),
      shown: new Map(),
      linkRetries: new Map(),
      languages: createWindowLanguages({
        ready: () => opened(windowId),
        minimized: () => minimized.has(windowId),
        deliver: (message) => d.deliver(windowId, message),
        failed: (error) => d.failed(faultCode(error)),
      }),
    };
    windows.set(windowId, window);
    return window;
  }

  /**
   * A new connection knows none of the windows. Their files may have changed meanwhile, and the leave to save one from
   * outside the project went with the old connection: reading them again settles both.
   */
  async function reopen(c: Connection, windowId: number): Promise<void> {
    await open(c, windowId);
    const window = windows.get(windowId);
    if (!window) return;
    window.languages.connected(
      (message) =>
        c.server.call('workbench.call', {
          client: String(windowId),
          call: message.type,
          args: [message],
        }) as Promise<LspResult<LspCallType>>,
    );
    const { missed, watched, folders } = window;
    const ask = (message: WebviewToHost) =>
      c.server.call('workbench.post', { client: String(windowId), message });
    if (missed && window.visible) await ask(visibility(windowId, window.visible));
    for (const path of folders) await ask({ type: 'readDir', path });
    for (const message of [...window.shown.values()]) await ask(message);
    for (const [key, message] of window.linkRetries) {
      await ask(message);
      window.linkRetries.delete(key);
    }
    if (missed && watched) {
      window.unread = new Set(watched);
      await ask(watching(windowId, watched));
      for (const path of watched) d.deliver(windowId, { type: 'fileChanged', path });
    }
    // Only now: when one of these fails, the next connection has to be told all of it.
    window.missed = false;
  }

  const visibility = (id: number, ids: string[]): WebviewToHost => ({
    type: 'visible',
    ids: minimized.has(id) ? [] : ids,
  });
  const watching = (windowId: number, watched: string[]): WebviewToHost => ({
    type: 'watchFiles',
    paths: minimized.has(windowId) ? [] : watched,
  });

  async function opened(windowId: number): Promise<ServerClient> {
    windowOf(windowId);
    const c = await connection();
    // It can have closed meanwhile, and nobody would close it in the engine again.
    windowOf(windowId);
    const ready = c.opened.get(windowId) ?? reopen(c, windowId);
    c.opened.set(windowId, ready);
    try {
      await ready;
    } catch (error) {
      if (c.opened.get(windowId) === ready) c.opened.delete(windowId);
      throw error;
    }
    return c.server;
  }

  async function call(
    windowId: number,
    name: HostCallName | LocalCallName,
    args: unknown[],
  ): Promise<unknown> {
    const server = await opened(windowId);
    const [file] = args;
    if (name === 'writeFile' && typeof file === 'string' && windowOf(windowId).unread.has(file))
      await send(windowId, { type: 'readFile', path: file });
    return server.call('workbench.call', {
      client: String(windowId),
      call: name,
      args: givenArguments(args),
    });
  }

  async function send(windowId: number, message: WebviewToHost): Promise<void> {
    const server = await opened(windowId);
    const window = windowOf(windowId);
    const { folders, unread } = window;
    if (message.type === 'readDir') folders.add(message.path);
    show(window, message);
    try {
      await server.call('workbench.post', { client: String(windowId), message });
    } catch (error) {
      if (message.type === 'readDir' && !isServerDown(error)) folders.delete(message.path);
      throw error;
    }
    if (message.type === 'readFile') unread.delete(message.path);
  }

  async function watch(windowId: number): Promise<void> {
    const window = windows.get(windowId);
    if (window?.watched) await send(windowId, watching(windowId, window.watched));
  }

  async function restore(): Promise<void> {
    await Promise.all([...windows.keys()].map(opened));
  }

  let restoring: ReturnType<typeof setTimeout> | undefined;
  /** Without it a window's file watches stay dead until the page happens to ask for something. */
  function restoreAgain(delay = 500): void {
    clearTimeout(restoring);
    later(
      restore().catch((error: unknown) => {
        clearTimeout(restoring);
        if (windows.size)
          restoring = setTimeout(() => restoreAgain(Math.min(delay * 2, 30_000)), delay);
        // Once is enough to say it.
        if (delay === 500) throw error;
      }),
    );
  }

  /** The engine being away is not a fault: `restoreAgain` does it all again. */
  function later(work: Promise<unknown>): void {
    void work.catch((error: unknown) => {
      if (!isServerDown(error)) d.failed(faultCode(error));
    });
  }

  /** A call the page waits for is answered, not failed, while the engine is away. */
  async function answeredWhileDown(error: string, work: () => Promise<unknown>): Promise<unknown> {
    try {
      return await work();
    } catch (failure) {
      if (isServerDown(failure)) return { ok: false, error };
      throw failure;
    }
  }

  async function inspect(params: ServerMethods['workbench.inspect']['params']) {
    const { server } = await connection();
    return server.call('workbench.inspect', params);
  }
  return {
    call,
    async importFiles(
      windowId: number,
      sources: string[],
      targetDir: string,
      opts?: ServerMethods['workbench.import']['params']['opts'],
    ) {
      const server = await opened(windowId);
      return server.call('workbench.import', {
        client: String(windowId),
        sources,
        targetDir,
        opts,
      });
    },
    inspection: {
      observe: (root: string) => inspect({ op: 'observe', root }),
      counts: (root: string, folders?: string[]) => inspect({ op: 'counts', root, folders }),
      resetCounts: () => inspect({ op: 'resetCounts' }),
      hold: (at: WorkbenchHoldPoint) => inspect({ op: 'hold', at }),
      release: (at: WorkbenchHoldPoint) => inspect({ op: 'release', at }),
      heldCount: (at: WorkbenchHoldPoint) => inspect({ op: 'heldCount', at }),
      indexState: () => inspect({ op: 'indexState' }),
      backgroundRepoRefresh: (id: string, root: string) =>
        inspect({ op: 'backgroundRepoRefresh', id, root }),
    },
    focused(windowId: number) {
      if (!windows.has(windowId)) return;
      later(
        opened(windowId).then((server) =>
          server.call('workbench.open', {
            client: String(windowId),
            folders: d.folders(),
            focused: true,
          }),
        ),
      );
    },

    /** The page's language server channel, which carries the id of its load beside the message. */
    async languages(windowId: number, raw: unknown): Promise<unknown> {
      return windowOf(windowId).languages.handle(raw);
    },

    async folders(windowId: number, name: HostCallName, args: unknown[]): Promise<unknown> {
      return answeredWhileDown('offline', () => call(windowId, name, args));
    },

    /** A change to files. The person keeps their text and sees why. */
    async change(windowId: number, name: HostCallName, args: unknown[]): Promise<unknown> {
      return answeredWhileDown(SERVER_DOWN_MESSAGE, () => call(windowId, name, args));
    },

    async post(windowId: number, message: WebviewToHost): Promise<void> {
      if (gone.has(windowId)) return;
      try {
        if (message.type === 'visible') {
          windowOf(windowId).visible = message.ids;
          return await send(windowId, visibility(windowId, message.ids));
        }
        if (message.type !== 'watchFiles') return await send(windowId, message);
        windowOf(windowId).watched = message.paths;
        await watch(windowId);
      } catch (error) {
        // Nobody is left to tell.
        if (gone.has(windowId)) return;
        const down = isServerDown(error);
        const review = reviewWriteId(message);
        if (review !== undefined) {
          if (down) windowOf(windowId).missed = true;
          else
            d.deliver(windowId, {
              type: 'review:writeResult',
              requestId: review,
              status: 'failed',
            });
          return;
        }
        // Without an answer these would wait for ever.
        // A folder waits instead: the engine of this computer comes back, and it is asked for again.
        const failure =
          message.type === 'readDir'
            ? null
            : noAnswer(message, down ? SERVER_DOWN_MESSAGE : 'This could not be opened.');
        if (failure) d.deliver(windowId, failure);
        if (!down) throw error;
        const window = windowOf(windowId);
        window.missed = true;
        if (
          message.type === 'pathExists' ||
          message.type === 'resolvePathToken' ||
          message.type === 'validateCommits'
        ) {
          const key = JSON.stringify(message);
          window.linkRetries.set(key, message);
          if (window.linkRetries.size > 256) {
            const oldest = window.linkRetries.keys().next();
            if (!oldest.done) window.linkRetries.delete(oldest.value);
          }
        }
        if (message.type === 'visible') return;
        if (message.type === 'readDir') windowOf(windowId).folders.add(message.path);
        else if (message.type !== 'watchFiles' && !show(windowOf(windowId), message) && !failure)
          throw error;
      }
    },

    /** Which file a preview address stands for. The page shows the refusal, so this never rejects. */
    async preview(
      address: ServerMethods['workbench.preview']['params'],
    ): Promise<ServerMethods['workbench.preview']['result']> {
      try {
        const { server } = await connection();
        return await server.call('workbench.preview', address);
      } catch (error) {
        if (!isServerDown(error)) d.failed(faultCode(error));
        return { ok: false, reason: 'unreadable', status: 500 };
      }
    },

    /** A minimized window's files are not worth a watch. */
    suspend(windowId: number, suspended: boolean): void {
      if (gone.has(windowId)) return;
      if (suspended) minimized.add(windowId);
      else minimized.delete(windowId);
      windows.get(windowId)?.languages.minimized();
      later(watch(windowId));
      const ids = windows.get(windowId)?.visible;
      if (ids) later(send(windowId, visibility(windowId, ids)));
    },

    foldersChanged(): void {
      if (!current) return;
      later(current.then((c) => Promise.all([...c.opened.keys()].map((id) => open(c, id)))));
    },

    /** The app's own connection is back. */
    reconnected: () => restoreAgain(),

    close(windowId: number): void {
      gone.add(windowId);
      windows.get(windowId)?.languages.close();
      windows.delete(windowId);
      minimized.delete(windowId);
      if (!current) return;
      const closing = current.then(async (c) => {
        if (!c.opened.delete(windowId)) return;
        await c.server.call('workbench.close', { client: String(windowId) });
      });
      later(closing);
    },

    stop(): void {
      for (const { languages } of windows.values()) languages.close();
      windows.clear();
      clearTimeout(restoring);
      later(current?.then((c) => c.server.close()) ?? Promise.resolve());
    },
  };
}
