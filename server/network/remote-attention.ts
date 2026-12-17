import { createRequestNotices, type RequestNotices } from '../../src/conduit-mcp/request-notices';
import type { RequestKind, RequestPriority } from '../../src/conduit-mcp/request-types';
import type { MonitorSession, MonitorSnapshot } from '../../src/contracts/link-protocol';
import type { ServerEvents } from '../../src/contracts/server-protocol';

export const REMOTE_ATTENTION_MERGE_MS = 2000;
export interface RemoteAttention {
  snapshot(machineId: string, snapshot: Pick<MonitorSnapshot, 'sessions' | 'requests'>): void;
  linkChanged(machineId: string): void;
  forget(machineId: string): void;
  muted(machineId: string): void;
}

type Edge = ServerEvents['remote.attention'];
type Pending = ReturnType<typeof setTimeout>;
interface Baseline {
  sessions: Map<string, MonitorSession>;
  requests: Set<string>;
  recentRequests: Map<string, number>;
  pendingBlocks: Map<string, Pending>;
  notices: RequestNotices<RequestKind | undefined> | null;
}

function knownKind(type: string): RequestKind | undefined {
  switch (type) {
    case 'confirm':
    case 'choose':
    case 'text':
    case 'review':
    case 'attend':
    case 'permission':
      return type;
    default:
      return undefined;
  }
}

function needsPerson(session: MonitorSession | undefined): boolean {
  const reason = session?.attention.attentionReason;
  return reason === 'blocked' || reason === 'stuck';
}

function cancelBlock(state: Baseline, sessionId: string): void {
  clearTimeout(state.pendingBlocks.get(sessionId));
  state.pendingBlocks.delete(sessionId);
}

function timer(fn: () => void, ms: number): Pending {
  const pending = setTimeout(fn, ms);
  pending.unref();
  return pending;
}

export function createRemoteAttention(deps: {
  machine(machineId: string): { name: string; muted: boolean } | null;
  emit(e: Edge): void;
  now(): number;
  away(): boolean;
}): RemoteAttention {
  const baselines = new Map<string, Baseline>();

  const muted = (machineId: string): void => {
    const state = baselines.get(machineId);
    if (!state) return;
    for (const id of state.pendingBlocks.keys()) cancelBlock(state, id);
    state.notices?.dispose();
    state.notices = null;
  };

  const forget = (machineId: string): void => {
    muted(machineId);
    baselines.delete(machineId);
  };

  const emit = (
    machineId: string,
    session: MonitorSession,
    kind: Edge['kind'],
    requestKind?: RequestKind,
    count = 1,
  ) => {
    const machine = deps.machine(machineId);
    if (!machine || machine.muted) return;
    deps.emit({
      machineId,
      sessionId: session.sessionId,
      machineName: machine.name,
      label: session.label,
      kind,
      ...(requestKind ? { requestKind } : {}),
      ...(count > 1 ? { count } : {}),
    });
  };

  const notify = (
    machineId: string,
    state: Baseline,
    sessionId: string,
    kind: RequestKind | undefined,
    priority: RequestPriority,
  ) => {
    if (deps.machine(machineId)?.muted !== false) return;
    state.notices ??= createRequestNotices<RequestKind | undefined>({
      setTimer: timer,
      clearTimer: (pending) => clearTimeout(pending as Pending),
      away: deps.away,
      emit: ({ sessionId, requestKind, count }) => {
        const session = state.sessions.get(sessionId);
        if (session) emit(machineId, session, 'needs-you', requestKind, count);
      },
    });
    state.notices.added({ session: sessionId, kind, priority });
  };

  return {
    forget,
    linkChanged: forget,
    muted,
    snapshot(machineId, snapshot) {
      const machine = deps.machine(machineId);
      if (!machine) {
        forget(machineId);
        return;
      }
      const sessions = new Map(snapshot.sessions.map((session) => [session.sessionId, session]));
      const requests = new Set(snapshot.requests.map((request) => request.requestId));
      const state = baselines.get(machineId);
      if (!state) {
        baselines.set(machineId, {
          sessions,
          requests,
          recentRequests: new Map(),
          pendingBlocks: new Map(),
          notices: null,
        });
        return;
      }
      const previousSessions = state.sessions;
      const previousRequests = state.requests;
      state.sessions = sessions;
      state.requests = requests;
      if (machine.muted) muted(machineId);

      const now = deps.now();
      for (const [id, time] of state.recentRequests) {
        if (now - time > REMOTE_ATTENTION_MERGE_MS || !sessions.has(id))
          state.recentRequests.delete(id);
      }
      for (const id of state.pendingBlocks.keys()) {
        if (!needsPerson(sessions.get(id))) cancelBlock(state, id);
      }
      const byHandle = new Map(
        snapshot.sessions.flatMap((session) =>
          session.handle ? [[session.handle, session] as const] : [],
        ),
      );
      const openHandles = new Set(snapshot.requests.map((request) => request.sessionHandle));
      for (const request of snapshot.requests) {
        if (previousRequests.has(request.requestId) || !request.sessionHandle) continue;
        const session = byHandle.get(request.sessionHandle);
        if (!session) continue;
        state.recentRequests.set(session.sessionId, now);
        cancelBlock(state, session.sessionId);
        notify(
          machineId,
          state,
          session.sessionId,
          knownKind(request.type),
          request.priority ?? 'normal',
        );
      }

      for (const [id, session] of sessions) {
        const previous = previousSessions.get(id);
        if (previous && session.completions > previous.completions)
          emit(machineId, session, 'run-end');
        if (
          machine.muted ||
          !needsPerson(session) ||
          needsPerson(previous) ||
          state.recentRequests.has(id) ||
          (session.handle !== null && openHandles.has(session.handle))
        )
          continue;
        // The request can arrive in the next snapshot and carries the notification's wording.
        const pending = timer(() => {
          state.pendingBlocks.delete(id);
          notify(machineId, state, id, undefined, 'normal');
        }, REMOTE_ATTENTION_MERGE_MS);
        state.pendingBlocks.set(id, pending);
      }
    },
  };
}
