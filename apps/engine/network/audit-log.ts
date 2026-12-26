import * as fs from 'node:fs';
import * as path from 'node:path';
import { stripUnprintable } from '@conduit/workspace/network/addresses';

export type AuditKind =
  | 'pairing.linked'
  | 'pairing.failed'
  | 'link.state'
  | 'link.revoked'
  | 'link.capability'
  | 'link.refused'
  | 'share.add'
  | 'share.remove'
  | 'message.in'
  | 'message.out'
  | 'message.refused'
  | 'drive.stage'
  | 'drive.start'
  | 'drive.stop'
  | 'drive.refused'
  | 'network.refused'
  | 'call.refused'
  | 'request.refused'
  | 'fs.refused'
  | 'policy.pushed'
  | 'policy.refused'
  | 'bridge.refused'
  | 'space.sync'
  | 'space.refused'
  | 'config.set'
  | 'config.refused'
  | 'agent.manage'
  | 'agent.refused';

export interface AuditEvent {
  kind: AuditKind;
  peer: string | null;
  /** The owner's local label at the time of the crossing. */
  peerName?: string;
  attachments?: readonly { name: string; sha256: string }[];
  principal?: string;
  target?: string;
  detail?: Record<string, string | number | boolean | null>;
}

export interface AuditSink {
  record(e: AuditEvent): void;
}

/**
 * A peer's text reaches the log through detail and principal (CON-27 review M2), so each string
 * there is cut before any sink sees it; every sink gets one bounded event.
 */
const AUDIT_STRING_MAX = 128;
const capped = (s: string): string => s.slice(0, AUDIT_STRING_MAX);
export const auditTarget = (s: string): string => capped(stripUnprintable(s));
const capDetail = (d: NonNullable<AuditEvent['detail']>): AuditEvent['detail'] =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? capped(v) : v]));

function capAuditEvent(e: AuditEvent): AuditEvent {
  return {
    ...e,
    ...(e.peerName === undefined ? {} : { peerName: capped(e.peerName) }),
    ...(e.attachments === undefined
      ? {}
      : {
          attachments: e.attachments.map(({ name, sha256 }) => ({
            name: capped(name),
            sha256: capped(sha256),
          })),
        }),
    ...(e.target === undefined ? {} : { target: auditTarget(e.target) }),
    ...(e.principal === undefined ? {} : { principal: capped(e.principal) }),
    ...(e.detail === undefined ? {} : { detail: capDetail(e.detail) }),
  };
}

/** The file sink is one of two outputs; see docs/plans/2026-11-14-policy-permissions-machinery.plan.md, "Seam rulings at the CON-27 merge". */
export function openAuditLog(
  file: string,
  opts: {
    now: () => number;
    append?: (path: string, line: string) => void;
    maxBytes?: number;
    onError: (err: Error) => void;
  },
): AuditSink {
  const append = opts.append ?? defaultAppend(opts.maxBytes ?? 4 * 1024 * 1024);
  return {
    record(e) {
      const line = `${JSON.stringify({ v: 1, at: new Date(opts.now()).toISOString(), ...capAuditEvent(e) })}\n`;
      try {
        append(file, line);
      } catch (err) {
        // Audit is a side channel: a full or unwritable disk must not fail the traffic it
        // describes, so the failure goes to onError rather than to the caller.
        opts.onError(err instanceof Error ? err : new Error(String(err)));
      }
    },
  };
}

function defaultAppend(maxBytes: number): (path: string, line: string) => void {
  let dirReady = false;
  return (file, line) => {
    if (!dirReady) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      dirReady = true;
    }
    const bytes = Buffer.byteLength(line);
    if (bytes > maxBytes) throw Error('An audit entry exceeds the audit log limit');
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.nlink !== 1))
      throw Error('The audit log is not a regular private file');
    if (existing && existing.size + bytes > maxBytes) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line, { mode: 0o600 });
  };
}
