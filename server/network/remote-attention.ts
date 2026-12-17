import type { RequestKind } from '../../src/conduit-mcp/request-types';
import type { MonitorSession, MonitorSnapshot } from '../../src/contracts/link-protocol';
import type { ServerEvents } from '../../src/contracts/server-protocol';

export const REMOTE_ATTENTION_MERGE_MS = 2000;
export interface RemoteAttention {
  snapshot(machineId: string, snapshot: Pick<MonitorSnapshot, 'sessions' | 'requests'>): void;
  linkChanged(machineId: string): void;
  forget(machineId: string): void;
}

type Edge = ServerEvents['remote.attention'];
type Pending = ReturnType<typeof setTimeout>;
interface Baseline {
  sessions: Map<string, MonitorSession>;
  requests: Set<string>;
  recentRequests: Map<string, number>;
  pendingBlocks: Map<string, Pending>;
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

function cancelBlock(state: Baseline, sessionId: string): void {
  clearTimeout(state.pendingBlocks.get(sessionId));
  state.pendingBlocks.delete(sessionId);
}

export function createRemoteAttention(deps: {
  machine(machineId: string): { name: string; muted: boolean } | null;
  emit(e: Edge): void;
  now(): number;
}): RemoteAttention {
  const baselines = new Map<string, Baseline>();

  const forget = (machineId: string): void => {
    const state = baselines.get(machineId);
    if (!state) return;
    for (const timer of state.pendingBlocks.values()) clearTimeout(timer);
    baselines.delete(machineId);
  };

  const emit = (
    machineId: string,
    session: MonitorSession,
    kind: Edge['kind'],
    requestKind?: RequestKind,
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
    });
  };

  return {
    forget,
    linkChanged: forget,
    snapshot(machineId, snapshot) {
      const machine = deps.machine(machineId);
      if (!machine) {
        forget(machineId);
        return;
      }
      const sessions = new Map(snapshot.sessions.map((session) => [session.sessionId, session]));
      const requests = new Set(snapshot.requests.map((request) => request.requestId));
      const before = baselines.get(machineId);
      const state = {
        sessions,
        requests,
        recentRequests: before?.recentRequests ?? new Map<string, number>(),
        pendingBlocks: before?.pendingBlocks ?? new Map<string, Pending>(),
      };
      baselines.set(machineId, state);
      if (!before) return;

      const now = deps.now();
      for (const [id, time] of state.recentRequests) {
        if (now - time > REMOTE_ATTENTION_MERGE_MS || !sessions.has(id))
          state.recentRequests.delete(id);
      }
      for (const id of state.pendingBlocks.keys()) {
        const session = sessions.get(id);
        if (machine.muted || session?.attention.attentionReason !== 'blocked')
          cancelBlock(state, id);
      }
      const byHandle = new Map(
        snapshot.sessions.flatMap((session) =>
          session.handle ? [[session.handle, session] as const] : [],
        ),
      );
      for (const request of snapshot.requests) {
        if (before.requests.has(request.requestId) || !request.sessionHandle) continue;
        const session = byHandle.get(request.sessionHandle);
        if (!session) continue;
        state.recentRequests.set(session.sessionId, now);
        cancelBlock(state, session.sessionId);
        emit(machineId, session, 'needs-you', knownKind(request.type));
      }

      for (const [id, session] of sessions) {
        const previous = before.sessions.get(id);
        if (previous && session.completions > previous.completions)
          emit(machineId, session, 'run-end');
        if (
          machine.muted ||
          session.attention.attentionReason !== 'blocked' ||
          previous?.attention.attentionReason === 'blocked' ||
          state.recentRequests.has(id)
        )
          continue;
        // The request can arrive in the next snapshot and carries the notification's wording.
        const timer = setTimeout(() => {
          state.pendingBlocks.delete(id);
          const current = baselines.get(machineId)?.sessions.get(id);
          if (current) emit(machineId, current, 'needs-you');
        }, REMOTE_ATTENTION_MERGE_MS);
        timer.unref();
        state.pendingBlocks.set(id, timer);
      }
    },
  };
}
