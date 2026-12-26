import type { Principal, RemoteAction, Resource } from '@conduit/protocol/network/access';
import type { AuditSink } from '../audit-log';

const MINUTE = 60_000;
const MAX_KEYS = 4096;
export type AuditedRefusal =
  | 'no_access'
  | 'withheld'
  | 'controlled_by_other'
  | 'denied'
  | 'tool_disabled'
  | 'not_permitted';

const reasons = new Set<unknown>([
  'no_access',
  'withheld',
  'controlled_by_other',
  'denied',
  'tool_disabled',
  'not_permitted',
]);
export const isAuditedRefusal = (reason: unknown): reason is AuditedRefusal => reasons.has(reason);

export function createRefusedAudit(
  sink: AuditSink,
  owner: string,
  mayName: (who: Principal, resource: Resource) => boolean,
  clock = () => performance.now(),
) {
  const entries = new Map<string, { at: number; skipped: number }>();
  return (who: Principal, action: RemoteAction, reason: AuditedRefusal, resource?: Resource) => {
    if (who.person === owner) return;
    try {
      const visible = resource && mayName(who, resource);
      const target =
        visible && resource
          ? resource.kind === 'session'
            ? resource.session
            : resource.id
          : undefined;
      const key = JSON.stringify([who.person, action, resource?.kind, target]);
      const now = clock();
      const previous = entries.get(key);
      if (previous && now - previous.at < MINUTE) {
        previous.skipped = Math.min(Number.MAX_SAFE_INTEGER, previous.skipped + 1);
        return;
      }
      if (!previous && entries.size >= MAX_KEYS) {
        // Keep the meter bounded without allowing churn to evade an active throttle.
        const evict = [...entries].find(([, entry]) => now - entry.at >= MINUTE);
        if (!evict) return;
        entries.delete(evict[0]);
      }
      sink.record({
        kind: 'network.refused',
        peer: who.device,
        principal: who.person,
        ...(target !== undefined && { target }),
        detail: {
          action,
          reason,
          ...(resource && { targetKind: resource.kind }),
          ...(who.via === 'agent' && { agentSession: who.session }),
          ...(previous?.skipped && { suppressed: previous.skipped }),
        },
      });
      entries.delete(key);
      entries.set(key, { at: now, skipped: 0 });
    } catch {
      // The recipient still gets exactly the same refusal if its audit sink is unavailable.
    }
  };
}

export type RefusedAudit = ReturnType<typeof createRefusedAudit>;
