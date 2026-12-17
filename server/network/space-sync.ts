import { type LinkFrame, SPACE_SYNC_MIN_MINOR } from '../../src/contracts/link-protocol';
import { type SpacePort, type SpaceSyncBody, spaceDigest } from '../../src/space-sync';
import type { AuditSink } from './audit-log';

export const SPACE_SEND_MS = 100;
const FIRST_EXCHANGE_MS = 30_000;
const REFUSAL_MS = 60_000;

type SyncFrame = Extract<LinkFrame, { t: 'space.sync' }>;
type Peer = { machineId: string; own: boolean; ssh: boolean; minor: number | null; up: boolean };
type Cancel = () => void;

interface SpaceSyncDeps {
  spaces: SpacePort;
  machineId(): string;
  now(): number;
  peers(): Peer[];
  send(machineId: string, f: LinkFrame): boolean;
  audit: AuditSink;
  setTimer(cb: () => void, ms: number): Cancel;
  warn(message: string): void;
}

interface Connection {
  sent?: string;
  seen?: string;
  pending: SyncFrame | null;
  busy: boolean;
}

function canSync(peer: Peer | undefined): peer is Peer {
  return (
    !!peer &&
    peer.own &&
    peer.ssh &&
    peer.up &&
    peer.minor !== null &&
    peer.minor >= SPACE_SYNC_MIN_MINOR
  );
}

export function createSpaceSync(deps: SpaceSyncDeps) {
  const connections = new Map<string, Connection>();
  const denied = new Map<string, number>();
  let cancelBurst: Cancel | undefined;
  let exchange: { peer: string; cancel: Cancel } | null = null;
  let closed = false;

  const peerOf = (id: string) => deps.peers().find((peer) => peer.machineId === id);
  function connectionOf(id: string): Connection {
    const prior = connections.get(id);
    if (prior) return prior;
    const connection: Connection = { pending: null, busy: false };
    connections.set(id, connection);
    return connection;
  }

  function finishFirst(id: string): void {
    if (exchange?.peer !== id) return;
    exchange.cancel();
    exchange = null;
  }

  function beginFirst(id: string): void {
    if (exchange) return;
    exchange = {
      peer: id,
      cancel: deps.setTimer(() => {
        deps.warn(`Space sync first exchange timed out for ${id}`);
        finishFirst(id);
        pump();
      }, FIRST_EXCHANGE_MS),
    };
  }

  function send(id: string, connection: Connection, body: SpaceSyncBody, force = false): boolean {
    const digest = spaceDigest(body.records);
    if (!force && (digest === connection.seen || digest === connection.sent)) return false;
    if (!deps.send(id, { t: 'space.sync', ...body })) return false;
    connection.sent = digest;
    return true;
  }

  function audit(
    kind: 'space.sync' | 'space.refused',
    peer: string,
    target?: string,
    reason?: string,
  ) {
    deps.audit.record({
      kind,
      peer,
      ...(target ? { target } : {}),
      ...(reason ? { detail: { reason } } : {}),
    });
  }

  function refuse(id: string, reason: 'link-ineligible' | 'malformed'): void {
    if (closed) return;
    const now = deps.now();
    if (now - (denied.get(id) ?? -Infinity) < REFUSAL_MS) return;
    denied.set(id, now);
    audit('space.refused', id, undefined, reason);
  }

  async function apply(id: string, connection: Connection, frame: SyncFrame): Promise<void> {
    const { first, records } = frame;
    connection.seen = spaceDigest(records);
    try {
      const result = await deps.spaces.apply(id, { first, records });
      if (closed) return;
      if (!result.ok) {
        audit('space.refused', id, undefined, 'store-unavailable');
        return;
      }
      for (const change of result.changes) {
        audit(
          change.kind === 'held' ? 'space.refused' : 'space.sync',
          id,
          change.name,
          change.kind,
        );
      }
      for (const refused of result.refused)
        audit('space.refused', id, refused.name, refused.reason);
      if (closed || connections.get(id) !== connection || !canSync(peerOf(id))) return;
      const body = deps.spaces.frame(id);
      if (body) send(id, connection, body, first || records.some((record) => record.fresh));
    } catch (error) {
      deps.warn(`Space sync failed for ${id}: ${String(error)}`);
      audit('space.refused', id, undefined, 'apply-failed');
    } finally {
      connection.busy = false;
      if (connections.get(id) === connection) {
        finishFirst(id);
        pump();
      }
    }
  }

  function pump(): void {
    if (closed) return;
    for (const [id, connection] of connections) {
      const frame = connection.pending;
      if (connection.busy || !frame || !canSync(peerOf(id))) continue;
      const first = frame.first || deps.spaces.frame(id)?.first;
      if (first && exchange && exchange.peer !== id) continue;
      if (first) beginFirst(id);
      connection.pending = null;
      connection.busy = true;
      void apply(id, connection, frame);
    }
    for (const [id, connection] of connections) {
      if (connection.busy || connection.pending || !canSync(peerOf(id))) continue;
      const body = deps.spaces.frame(id);
      if (!body) continue;
      if (body.first) {
        if (exchange || deps.machineId() >= id || connection.sent !== undefined) continue;
        beginFirst(id);
      }
      const sent = send(id, connection, body);
      if (body.first && !sent) finishFirst(id);
    }
  }

  const unsubscribe = deps.spaces.onChange(() => {
    if (closed || cancelBurst) return;
    cancelBurst = deps.setTimer(() => {
      cancelBurst = undefined;
      pump();
    }, SPACE_SEND_MS);
  });

  return {
    linkUp(id: string): void {
      if (closed || !canSync(peerOf(id))) return;
      connectionOf(id);
      pump();
    },
    frame(id: string, frame: SyncFrame, supportedChannel = true): void {
      if (closed) return;
      const peer = peerOf(id);
      if (!supportedChannel || !canSync(peer)) {
        refuse(id, 'link-ineligible');
        return;
      }
      const connection = connectionOf(id);
      // Retain the first-exchange intent even when a newer full frame replaces the queued one.
      connection.pending = { ...frame, first: frame.first || connection.pending?.first === true };
      pump();
    },
    malformed(id: string): void {
      refuse(id, 'malformed');
    },
    forget(id: string): void {
      connections.delete(id);
      finishFirst(id);
      pump();
    },
    close(): void {
      closed = true;
      unsubscribe();
      cancelBurst?.();
      exchange?.cancel();
      connections.clear();
      denied.clear();
    },
  };
}
