// One language-server process and its JSON-RPC connection. Knows nothing about docs, clients or
// restarts — that is lsp-manager's. See docs/adr/0006-host-side-language-servers.md.
import type { EventEmitter } from 'node:events';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { LanguageServerSpec } from '@conduit/workspace/lsp-registry';
import {
  CancellationTokenSource,
  createMessageConnection,
  ErrorCodes,
  type MessageConnection,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-jsonrpc/node';
import { pathToFileUri } from './lsp-uri';
import { killTree, killTreeSync, type TreeKillDeps } from './process-tree';

export interface ChildLike extends EventEmitter {
  pid?: number;
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
}
export type SpawnFn = (
  file: string,
  args: readonly string[],
  opts: {
    cwd: string;
    env: Record<string, string | undefined>;
    shell: false;
    windowsHide: true;
    stdio: 'pipe';
    detached: boolean;
  },
) => ChildLike;
export type LspLog = Record<
  'info' | 'warn' | 'error',
  (scope: string, message: string, data?: Record<string, unknown>) => void
>;

export interface StartServerOptions {
  spec: LanguageServerSpec;
  binary: string;
  toolDir: string | null;
  /** The LEXICAL root (doc-path spelling). */
  root: string;
  hostEnv: Record<string, string | undefined>;
  platform: HostPlatform;
  spawn: SpawnFn;
  tree: TreeKillDeps;
  log: LspLog;
}

export class LspRequestError extends Error {
  constructor(
    readonly reason: 'timeout' | 'server-error' | 'cancelled',
    detail?: string,
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

export interface LspExit {
  code: number | null;
  signal: string | null;
  stderrTail: string[];
}

export interface LspServerHandle {
  readonly pid: number | null;
  /** `initialize` answered and `initialized` sent; rejects (server-error) on error or early exit. */
  readonly initialized: Promise<void>;
  /** Any `$/progress` begin token still open. Picks timeouts/state only — never gates a send. */
  readonly loading: boolean;
  readonly busy: boolean;
  readonly serverStatus?: {
    health: 'ok' | 'warning' | 'error';
    quiescent: boolean;
    message?: string;
  };
  onProgress(cb: (loading: boolean, title: string | undefined) => void): void;
  onExit(cb: (e: LspExit) => void): void;
  notify(method: string, params: unknown): void;
  /** Sends immediately. Rejects LspRequestError; an aborted signal also sends `$/cancelRequest`. */
  request<R>(
    method: string,
    params: unknown,
    opts: { timeoutMs: number; signal: AbortSignal },
  ): Promise<R>;
  /** Resolves once the process is gone (exit or spawn error). `stop()` resolving does not mean
   *  this has: taskkill returns before the tree is dead. */
  readonly exited: Promise<void>;
  /** `shutdown` → (reply | 2 s) → tree kill. No `exit` notification: see spec §2.4. */
  stop(): Promise<void>;
  killSync(): void;
}

const STDERR_LINES = 50;
const SHUTDOWN_WAIT_MS = 2_000;
const INITIALIZE_TIMEOUT_MS = 90_000;
const SCOPE = 'lsp';

function initializeParams(root: string, initializationOptions: unknown) {
  const uri = pathToFileUri(root);
  const nav = { dynamicRegistration: false, linkSupport: true };
  return {
    ...(initializationOptions === undefined ? {} : { initializationOptions }),
    processId: process.pid,
    clientInfo: { name: 'Conduit' },
    rootUri: uri,
    workspaceFolders: [{ uri, name: root }],
    capabilities: {
      experimental: { serverStatusNotification: true },
      general: { positionEncodings: ['utf-16'] },
      textDocument: {
        synchronization: { dynamicRegistration: false },
        definition: nav,
        typeDefinition: nav,
        implementation: nav,
        references: { dynamicRegistration: false },
        hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
        documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
      },
      window: { workDoneProgress: true },
      workspace: {
        didChangeWatchedFiles: { dynamicRegistration: false },
        configuration: true,
        workspaceFolders: true,
      },
    },
  };
}

export function startLanguageServer(opts: StartServerOptions): LspServerHandle {
  const { spec, binary, toolDir, root, hostEnv, platform, tree, log } = opts;
  const child = opts.spawn(binary, spec.args, {
    cwd: root,
    env: spec.childEnv(hostEnv, toolDir, platform),
    shell: false,
    windowsHide: true,
    stdio: 'pipe',
    detached: platform !== 'win32',
  });
  const pid = child.pid ?? null;
  const conn: MessageConnection = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );

  const stderrTail: string[] = [];
  let partial = '';
  child.stderr.on('data', (chunk: Buffer | string) => {
    const lines = (partial + chunk.toString()).split(/\r?\n/);
    partial = lines.pop() ?? '';
    stderrTail.push(...lines);
    if (stderrTail.length > STDERR_LINES) stderrTail.splice(0, stderrTail.length - STDERR_LINES);
  });

  const openTokens = new Set<string | number>();
  let serverBusy = false;
  let serverStatus: LspServerHandle['serverStatus'];
  const progressTitles = new Map<string | number, string>();
  const progressCbs: ((loading: boolean, title: string | undefined) => void)[] = [];
  const exitCbs: ((e: LspExit) => void)[] = [];
  let exited = false;
  /** Rejecters of in-flight requests, dropped as each settles — a per-request promise
   *  continuation on the exit would live until the process does. */
  const pendingOnExit = new Set<() => void>();
  let resolveExited: () => void = () => {};
  const exitedP = new Promise<void>((r) => {
    resolveExited = r;
  });

  const onChildGone = (code: number | null, signal: string | null) => {
    if (exited) return;
    exited = true;
    if (partial) stderrTail.push(partial);
    conn.dispose();
    resolveExited();
    for (const reject of [...pendingOnExit]) reject();
    const e = { code, signal, stderrTail: stderrTail.slice(-STDERR_LINES) };
    for (const cb of exitCbs) cb(e);
  };
  child.on('exit', (code: number | null, signal: string | null) => onChildGone(code, signal));
  child.on('error', (err: Error) => {
    log.warn(SCOPE, 'server process error', { binary: spec.binary, error: err });
    onChildGone(null, null);
  });

  const settings = spec.settings ?? {};
  conn.onRequest('workspace/configuration', (p: { items?: { section?: unknown }[] }) =>
    (p?.items ?? []).map((item) => {
      const section = item?.section;
      return typeof section === 'string' && Object.hasOwn(settings, section)
        ? settings[section]
        : null;
    }),
  );
  conn.onRequest('window/workDoneProgress/create', () => null);
  conn.onRequest('client/registerCapability', () => null);
  conn.onRequest(
    (method) => new ResponseError(ErrorCodes.MethodNotFound, `unsupported request ${method}`),
  );
  conn.onNotification(
    '$/progress',
    (p: { token: string | number; value?: { kind?: string; title?: string } }) => {
      const kind = p?.value?.kind;
      if (kind === 'begin') {
        openTokens.add(p.token);
        progressTitles.set(p.token, p.value?.title ?? '');
      } else if (kind === 'end') openTokens.delete(p.token);
      else return;
      log.info(SCOPE, 'server progress', {
        binary: spec.binary,
        kind,
        root,
        token: p.token,
        title: p.value?.title ?? progressTitles.get(p.token),
      });
      if (kind === 'end') progressTitles.delete(p.token);
      for (const cb of progressCbs) cb(openTokens.size > 0, p.value?.title);
    },
  );
  conn.onNotification(
    'experimental/serverStatus',
    (p: { quiescent?: boolean; health?: string; message?: string | null }) => {
      if (typeof p?.quiescent === 'boolean') serverBusy = !p.quiescent;
      if (
        typeof p?.quiescent === 'boolean' &&
        (p.health === 'ok' || p.health === 'warning' || p.health === 'error')
      ) {
        const next: NonNullable<LspServerHandle['serverStatus']> = {
          health: p.health,
          quiescent: p.quiescent,
          ...(typeof p.message === 'string' ? { message: p.message } : {}),
        };
        if (JSON.stringify(next) !== JSON.stringify(serverStatus))
          // Not its `message`: that is the server's own error text.
          log.info(SCOPE, 'server status', {
            binary: spec.binary,
            root,
            health: next.health,
            quiescent: next.quiescent,
          });
        serverStatus = next;
      }
    },
  );
  // The type only: the text is the server's own, errors included.
  conn.onNotification('window/showMessage', (p: { type?: number }) =>
    log.info(SCOPE, 'server message', { binary: spec.binary, type: p?.type }),
  );
  conn.onNotification('window/logMessage', (p: { type?: number }) =>
    log.info(SCOPE, 'server log line', { binary: spec.binary, type: p?.type }),
  );
  conn.onNotification('textDocument/publishDiagnostics', () => {});
  conn.onError(([err]) =>
    log.warn(SCOPE, 'server connection error', { binary: spec.binary, error: err }),
  );
  conn.listen();

  const initialized = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        conn.sendRequest('initialize', initializeParams(root, spec.initializationOptions)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('initialize timed out')),
            INITIALIZE_TIMEOUT_MS,
          );
        }),
        exitedP.then(() => {
          throw new Error('exited before initialize');
        }),
      ]);
      await conn.sendNotification('initialized', {});
    } catch (err) {
      throw new LspRequestError('server-error', String(err instanceof Error ? err.message : err));
    } finally {
      clearTimeout(timer);
    }
  })();
  // Whoever waits for it gets the failure, and nobody may be waiting yet.
  initialized.catch(() => {});

  const request = <R>(
    method: string,
    params: unknown,
    o: { timeoutMs: number; signal: AbortSignal },
  ): Promise<R> => {
    if (exited) return Promise.reject(new LspRequestError('server-error', 'server exited'));
    if (o.signal.aborted) return Promise.reject(new LspRequestError('cancelled'));
    const cts = new CancellationTokenSource();
    return new Promise<R>((resolve, reject) => {
      let settled = false;
      const onServerGone = () =>
        done(() => reject(new LspRequestError('server-error', 'server exited')));
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        pendingOnExit.delete(onServerGone);
        clearTimeout(timer);
        o.signal.removeEventListener('abort', onAbort);
        cts.dispose();
        fn();
      };
      const onAbort = () => {
        cts.cancel();
        done(() => reject(new LspRequestError('cancelled')));
      };
      const timer = setTimeout(() => {
        cts.cancel();
        done(() => reject(new LspRequestError('timeout')));
      }, o.timeoutMs);
      o.signal.addEventListener('abort', onAbort);
      pendingOnExit.add(onServerGone);
      conn.sendRequest<R>(method, params, cts.token).then(
        (r) => done(() => resolve(r)),
        (err: unknown) =>
          done(() =>
            reject(
              new LspRequestError('server-error', err instanceof Error ? err.message : String(err)),
            ),
          ),
      );
    });
  };

  const killNow = () => {
    if (pid !== null && !exited) killTreeSync(pid, tree);
  };

  return {
    pid,
    initialized,
    exited: exitedP,
    get serverStatus() {
      return serverStatus;
    },
    get busy() {
      return openTokens.size > 0 || serverBusy;
    },
    get loading() {
      return openTokens.size > 0;
    },
    onProgress: (cb) => {
      progressCbs.push(cb);
    },
    onExit: (cb) => {
      exitCbs.push(cb);
    },
    notify: (method, params) => {
      if (exited) return;
      // The server is gone, and `onExit` tells.
      conn.sendNotification(method, params).catch(() => {});
    },
    request,
    async stop() {
      if (exited) return;
      await Promise.race([
        // The process is ended below either way.
        conn.sendRequest('shutdown').catch(() => {}),
        exitedP,
        new Promise((r) => setTimeout(r, SHUTDOWN_WAIT_MS)),
      ]);
      if (pid !== null && !exited) await killTree(pid, tree);
    },
    killSync: killNow,
  };
}
