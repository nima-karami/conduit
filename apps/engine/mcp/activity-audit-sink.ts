import { stripUnprintable } from '@conduit/workspace/network/addresses';
import type { ActivityNote } from '../conduit-mcp/host';
import { type AuditSink, auditTarget } from '../network/audit-log';

// Copy only Activity fields so audit detail cannot disclose message contents or link fingerprints.
// see plan m5: the peer's own strings are shown in a log row, so they lose their control characters
const keptText = (s: string | null | undefined): string | null => {
  if (s === null || s === undefined) return null;
  const kept = stripUnprintable(s);
  return kept.trim() === '' ? null : kept;
};

export function activityAuditSink(write: (note: ActivityNote) => void): AuditSink {
  return {
    record(e) {
      write({
        action: e.kind,
        machineId: keptText(e.peer),
        handle: keptText(e.principal),
        ...(e.target === undefined ? {} : { target: keptText(auditTarget(e.target)) }),
        ...(e.kind === 'share.add' && e.detail?.via === 'space' ? { via: 'space' } : {}),
      });
    },
  };
}
