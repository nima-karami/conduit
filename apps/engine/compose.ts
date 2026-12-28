import type { LogLevel, LogRecord } from '@conduit/protocol/log-record';
import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import {
  SERVER_PROTOCOL_GENERATION,
  SERVER_SETTINGS_KEYS,
  type ServerLogging,
  type ServerMethods,
  type ServerSettings,
  type ServerSnapshot,
} from '@conduit/workspace/contracts/server-protocol';
import { versionOrder } from '@conduit/workspace/contracts/version-order';
import { levelEnabled } from '@conduit/workspace/logging';
import { AUTH_REQUIRED_MESSAGE, secretMatches } from '@conduit/workspace/server-secret';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { ServerLifecycle, type ShellCore } from './lifecycle/shell';
import {
  type Peer,
  type PipeTransport,
  type RpcAnswer,
  RpcFault,
  type RpcHandler,
  RpcProtocolFault,
} from './transport/pipe';

/** Keyed by LogLevel so a level added to packages/protocol/log-record.ts fails to compile here instead of being refused. */
const LOG_LEVELS = {
  off: true,
  error: true,
  warn: true,
  info: true,
  debug: true,
  trace: true,
} as const satisfies Record<LogLevel, true>;

export function emptySnapshot(): Omit<ServerSnapshot, 'seq' | 'runtime'> {
  return {
    sessions: [],
    settings: Object.fromEntries(
      SERVER_SETTINGS_KEYS.map((key) => [key, DEFAULT_SETTINGS[key]]),
    ) as ServerSettings,
    stores: { agents: [], launchers: [], projects: [] },
    timers: { schedules: [], offer: null },
    mcp: {
      enabled: false,
      storeError: null,
      native: {},
      loading: false,
      sessions: {},
      threads: [],
      attention: [],
      youUnread: 0,
      youUrgent: 0,
      youUnreadByThread: [],
      switchable: [],
      notConnected: {},
      awaitingApproval: [],
      waitingAsks: 0,
      policy: emptyPolicyUi(),
      requests: { open: [], ended: [] },
    },
    pendingAsks: [],
  };
}

export type ShellStopAll =
  | { kind: 'ok'; killed: number; afterReply(): Promise<void> }
  | { kind: 'late' }
  | { kind: 'failed'; error: unknown; afterReply(): Promise<void> };

export interface ComposeOptions {
  transport: PipeTransport;
  core: ShellCore;
  version: string;
  instance: string;
  logPath: string;
  supervisor?: { name: string; terminal: string };
  exit(code: number): Promise<void> | void;
  dispatch?: RpcHandler;
  /** A peer's connection closed: MCP's presence mirror and ask grace key on it (F7). */
  disconnected?: (peer: Peer) => void;
  /** A peer completed hello. */
  connected?: (peer: Peer) => void;
  writeLog?: (record: LogRecord) => void;
  /** The per-start secret every peer must present in `hello.auth` before any other method. */
  secret: string;
}

export function compose(options: ComposeOptions) {
  const logging: ServerLogging = {
    logging: DEFAULT_SETTINGS.logging,
    logLevel: DEFAULT_SETTINGS.logLevel,
  };
  const record = (
    level: LogRecord['level'],
    scope: string,
    msg: string,
    data?: Record<string, unknown>,
  ) => {
    if (logging.logging && levelEnabled(logging.logLevel, level)) {
      options.writeLog?.({ ts: Date.now(), level, scope, msg, ...(data ? { data } : {}) });
    }
  };
  const log = (level: Exclude<LogLevel, 'off'>, message: string, data?: Record<string, unknown>) =>
    record(level, 'server', message, data);
  const lifecycle = new ServerLifecycle({
    ...options,
    emit: options.transport.emit,
    onError: (error) => log('error', 'server lifecycle error', { error }),
  });
  options.transport.onFailed = (method, error) =>
    log('warn', 'request failed', {
      // A peer chooses it, so only the shape of a method's name is written.
      method: /^[A-Za-z][\w.]{0,63}$/.test(method) ? method : undefined,
      error,
    });
  options.transport.onConnect = () => lifecycle.connected();
  options.transport.onDisconnect = (peer) => {
    lifecycle.disconnected();
    options.disconnected?.(peer);
  };
  // One stop transition for the C2 route and the tray channel (spec §7).
  const stopAll = async (): Promise<ShellStopAll> => {
    const stopped = await lifecycle.stop('stopAll', 'stopAll');
    if (stopped.kind === 'late') return stopped;
    if (stopped.kind === 'failed') {
      log('error', 'server.stopAll failed', { error: stopped.error });
      return stopped;
    }
    return { kind: 'ok', killed: stopped.killed, afterReply: stopped.afterReply };
  };
  const handle: RpcHandler = (request, peer) => {
    const params = request.params;
    if (typeof params !== 'object' || params === null || Array.isArray(params))
      throw new RpcFault('invalid', 'Expected object params');
    const p = params as Record<string, unknown>;
    if (request.method === 'hello') {
      if (typeof p.appVersion !== 'string' || typeof p.generation !== 'number')
        throw new RpcFault('invalid', 'Invalid hello');
      peer.order = versionOrder(
        { generation: p.generation, version: p.appVersion },
        { generation: SERVER_PROTOCOL_GENERATION, version: options.version },
      );
      // The answer stays auth-free so an app of another version still learns the order (decision 2).
      peer.authed = secretMatches(options.secret, p.auth);
      // A peer that fails auth now must stop receiving events it subscribed to earlier.
      if (!peer.authed) peer.subscribed = false;
      const result: ServerMethods['hello']['result'] = {
        serverVersion: options.version,
        form: options.core.form,
        ...(peer.authed && options.core.cloudOrigin
          ? { cloudOrigin: options.core.cloudOrigin }
          : {}),
        generation: SERVER_PROTOCOL_GENERATION,
        instance: options.instance,
        pid: process.pid,
        ...(options.supervisor ? { supervisor: options.supervisor } : {}),
      };
      if (peer.authed) options.connected?.(peer);
      return { result };
    }
    if (!peer.order) throw new RpcFault('invalid', 'hello required');
    if (!peer.authed) throw new RpcFault('refused', AUTH_REQUIRED_MESSAGE);
    if (request.method === 'events.subscribe') {
      if (p.only !== undefined && p.only !== 'workbench')
        throw new RpcFault('invalid', 'Unknown subscription');
      const result: ServerSnapshot = {
        ...options.core.snapshot(),
        seq: options.transport.seq,
        runtime: lifecycle.runtime,
      };
      peer.only = p.only;
      peer.subscribed = true;
      return { result };
    }
    if (request.method === 'server.setLogging') {
      if (
        typeof p.logging !== 'boolean' ||
        typeof p.logLevel !== 'string' ||
        !Object.hasOwn(LOG_LEVELS, p.logLevel)
      )
        throw new RpcFault('invalid', 'Invalid logging settings');
      logging.logging = p.logging;
      logging.logLevel = p.logLevel as ServerLogging['logLevel'];
      return { result: {} };
    }
    if (request.method === 'server.stopAll') {
      return stopAll().then((stopped): RpcAnswer => {
        if (stopped.kind === 'late') return { reply: false };
        if (stopped.kind === 'failed')
          return { error: stopped.error, afterReply: stopped.afterReply };
        return { result: { killed: stopped.killed }, afterReply: stopped.afterReply };
      });
    }
    if (request.method === 'server.restart') {
      if (peer.order === 'appOlder')
        throw new RpcFault('refused', 'A newer Conduit is running its agents');
      if (p.reason !== 'update' && p.reason !== 'user')
        throw new RpcFault('invalid', 'Invalid restart reason');
      return lifecycle.stop('restart', p.reason).then((stopped): RpcAnswer => {
        if (stopped.kind === 'late') return { reply: false };
        if (stopped.kind === 'failed') {
          log('error', 'server.restart failed', { error: stopped.error });
          return { error: stopped.error, afterReply: stopped.afterReply };
        }
        return { result: {}, afterReply: stopped.afterReply };
      });
    }
    if (lifecycle.stopping) {
      if (request.method === 'sessions.create')
        throw new RpcFault('server_stopping', 'Conduit is stopping');
      if (
        request.method === 'sessions.start' ||
        request.method === 'sessions.retryLaunch' ||
        request.method === 'sessions.resolveConversationResume'
      ) {
        return { result: { ok: false, refusal: { reason: 'server_stopping' } } };
      }
    }
    if (options.dispatch) return options.dispatch(request, peer);
    throw new RpcProtocolFault(-32601, 'Method not found');
  };
  return { lifecycle, handle, logging, log, record, stopAll };
}
