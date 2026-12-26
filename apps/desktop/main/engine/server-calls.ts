import {
  AGENT_CLIS,
  type McpInstallRequest,
  type McpInstallResult,
  type McpInstallStatus,
} from '@conduit/workspace/conduit-mcp/install-types';
import {
  APP_HELLO_TIMEOUT_MS,
  type ServerMethod,
  type ServerMethods,
} from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { openRepoLost } from './open-repo';
import { ServerCallError, type ServerCallOptions, type ServerClient } from './server-client';
import type { createServerLifecycle } from './server-lifecycle';

type Lifecycle = Pick<ReturnType<typeof createServerLifecycle>, 'current' | 'onState'>;
type ConnectionLifecycle = Pick<ReturnType<typeof createServerLifecycle>, 'current' | 'client'>;
const terminalState = (state: string) =>
  state === 'unavailable' || state === 'stopped' || state === 'downgrade';
export const SERVER_DOWN_MESSAGE = "Conduit's background service is not connected";
const disconnected = () => new ServerCallError('disconnected', SERVER_DOWN_MESSAGE);
export const isServerDown = (error: unknown): error is ServerCallError =>
  error instanceof ServerCallError && (error.kind === 'disconnected' || error.kind === 'timeout');

export function serverDownReply(m: WebviewToHost, error: unknown): HostToWebview | undefined {
  if (!isServerDown(error) || !('requestId' in m) || typeof m.requestId !== 'number')
    return undefined;
  const { requestId } = m;
  switch (m.type) {
    case 'brief:probe':
      return { type: 'brief:probed', requestId, ok: false, error: 'brief-io' };
    case 'brief:agentPreview':
      return {
        type: 'brief:agentPreviewed',
        requestId,
        supported: false,
        has: false,
        error: 'brief-io',
      };
    case 'launch:preview':
      return {
        type: 'launch:previewResult',
        requestId,
        skippedAddDirRoots: [],
        error: 'unresolvable',
      };
    case 'session:addDirsToAgent':
    case 'session:restart':
      return {
        type: 'agentScope:result',
        requestId,
        sessionId: m.sessionId,
        ok: false,
        reason: 'notReady',
      };
    case 'launcher:addCustom':
      return { type: 'launcher:added', requestId, error: error.message };
    case 'project:create':
      return { type: 'project:opResult', requestId, ok: false, reason: 'store-unavailable' };
    case 'openRepo':
      return { type: 'openRepo:result', requestId, droppedRoots: [], ...openRepoLost(error) };
    case 'folder:probe':
      return { type: 'folder:probeResult', requestId, results: [], error: 'server-unavailable' };
    case 'session:addRoot':
    case 'session:removeRoot':
    case 'session:setHome':
    case 'session:setProject':
      return { type: 'session:opResult', requestId, ok: false, reason: 'server-unavailable' };
    case 'session:locateFolder':
      return { type: 'session:locateResult', requestId, ok: false, reason: 'server-unavailable' };
    default:
      return undefined;
  }
}

export function installDownStatus(error: unknown): McpInstallStatus {
  if (!isServerDown(error)) throw error;
  return {
    clis: AGENT_CLIS.map((cli) => ({
      cli,
      found: false,
      user: { state: 'error', path: '', errorCode: error.kind },
      project: null,
    })),
  };
}

export function installDownResult(request: McpInstallRequest, error: unknown): McpInstallResult {
  const status = installDownStatus(error).clis.find((s) => s.cli === request.cli);
  if (!status) throw error;
  return {
    ok: false,
    status,
    errorCode: error instanceof ServerCallError ? error.kind : 'disconnected',
  };
}

export function waitForServerSnapshot(
  snapshot: Promise<void>,
  lifecycle: Lifecycle,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      off();
      if (error) reject(error);
      else resolve();
    };
    const off = lifecycle.onState((s) => {
      if (terminalState(s.state)) finish(disconnected());
    });
    if (terminalState(lifecycle.current().state)) finish(disconnected());
    void snapshot.then(
      () => finish(),
      (error: unknown) => finish(error),
    );
  });
}

/** A person's action can wait for reconnect; terminal input continues to be dropped (D29). */
export function createServerCalls(lifecycle: () => ConnectionLifecycle | null) {
  const waiters = new Set<{ settle(c: ServerClient | null): void }>();
  let readyClient: ServerClient | null = null;
  const client = (): ServerClient | null => {
    const current = lifecycle()?.client();
    return current && current === readyClient ? current : null;
  };
  const settle = (client: ServerClient | null) => {
    for (const waiter of [...waiters]) waiter.settle(client);
  };
  const whenConnected = (timeoutMs = APP_HELLO_TIMEOUT_MS): Promise<ServerClient> => {
    const connection = client();
    if (connection) return Promise.resolve(connection);
    const state = lifecycle()?.current().state ?? 'connecting';
    if (terminalState(state)) return Promise.reject(disconnected());
    return new Promise((resolve, reject) => {
      const waiter = {
        settle: (connection: ServerClient | null) => {
          clearTimeout(timer);
          waiters.delete(waiter);
          if (connection) resolve(connection);
          else reject(disconnected());
        },
      };
      const timer = setTimeout(() => waiter.settle(null), timeoutMs);
      waiters.add(waiter);
    });
  };
  return {
    client,
    whenConnected,
    connected: (connection: ServerClient) => {
      if (!connection.subscribedOnce || lifecycle()?.client() !== connection) return;
      readyClient = connection;
      settle(connection);
    },
    stateChanged: (s: ReturnType<Lifecycle['current']>) => {
      if (s.state !== 'connected') readyClient = null;
      if (terminalState(s.state)) settle(null);
    },
    call: async <M extends ServerMethod>(
      method: M,
      params: ServerMethods[M]['params'],
      opts?: ServerCallOptions,
    ): Promise<ServerMethods[M]['result']> => (await whenConnected()).call(method, params, opts),
  };
}

/** The fault code a renderer reply carries: the C2 kind, or `failed` for an error with none. */
export function faultCode(error: unknown): string {
  return error instanceof ServerCallError ? error.kind : 'failed';
}
