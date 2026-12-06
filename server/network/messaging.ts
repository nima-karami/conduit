import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import {
  ATTACHMENT_NAME_MAX,
  MAX_ATTACHMENTS,
  MAX_REMOTE_ATTACHMENT_BYTES,
} from '../../src/conduit-mcp/attachments';
import type {
  GuestDelivery,
  McpNetworkPort,
  RemoteEntry,
  RemoteRecipientOutcome,
} from '../../src/conduit-mcp/remote-routing';
import { MAX_BODY_BYTES } from '../../src/conduit-mcp/tools';
import type { MessageRecord } from '../../src/conduit-mcp/types';
import {
  BARE_HANDLE,
  type Capabilities,
  type LinkFrame,
  type LinkState,
  type WireMessage,
  type WireRecipientOutcome,
} from '../../src/contracts/link-protocol';
import type { LinkTrust } from '../../src/contracts/remote-principal';
import { formatAddress, printableName } from '../../src/network/addresses';
import {
  ackableMessageEnvelope,
  inboundMessageId,
  inboundThreadId,
  isWireThreadId,
  type MessageEnvelope,
} from '../../src/network/inbound-ids';
import { linkPolicy } from '../../src/network/link-policy';
import {
  createOutbox,
  type Outbox,
  type OutboxEntry,
  parseOutboxFile,
  serializeOutboxFile,
} from '../../src/network/outbox';
import type { AuditEvent, AuditSink } from './audit-log';
import { guestQuota } from './guest-quota';
import { sha256Of } from './sha256';

// Cross-machine messages, exactly once (plan decision 8). The sender keeps a persisted FIFO outbox
// per machine and resends what isn't acked whenever the link comes up; the receiver dedupes by
// message id against its own message store, which is durable in the same write as delivery.
// Receipts flow back best effort. Routing is non-transitive: only messages that started here go out.

export interface MessagingLink {
  machineId: string;
  state: LinkState;
  trust: LinkTrust;
  name: string;
  linkId: string;
  /** What I enable on this link. */
  capabilities: Capabilities;
  /** What the peer enables toward me; null until its hello. */
  peerCapabilities: Capabilities | null;
}

export interface MessagingDeps {
  /** <userData>/network/outbox.json */
  file: string;
  machineId(): string;
  links(): MessagingLink[];
  send(machineId: string, frame: LinkFrame): boolean | null;
  mcp(): McpNetworkPort | null;
  guestShare(machineId: string, sessionId: string): { tasks: boolean } | undefined;
  guestCutoff(machineId: string, handle: string): number | undefined;
  attachmentFreeBytes(): number;
  audit: AuditSink;
  log: {
    warn(msg: string, data?: Record<string, unknown>): void;
    error(msg: string, data?: Record<string, unknown>): void;
  };
  now(): number;
  /** Runs fn after ms; returns its cancel. */
  after(fn: () => void, ms: number): () => void;
}

export interface Messaging {
  start(): void;
  stop(): void;
  enqueue(msg: MessageRecord, recipients: RemoteEntry[]): RemoteRecipientOutcome[];
  /** A link came up: resend its queue and the receipts held for it. */
  linkUp(machineId: string): void;
  linkDown(machineId: string): void;
  /** A live link was swapped for a new one: resend what the old connection may not have carried. */
  reconnected(machineId: string): void;
  revoked(machineId: string): void;
  onMalformedMessage(machineId: string, envelope: MessageEnvelope): void;
  onFrame(machineId: string, frame: Extract<LinkFrame, { t: 'msg' | 'ack' | 'receipt' }>): void;
}

const EXPIRE_EVERY_MS = 60_000;
const TERMINAL: readonly LinkState[] = ['revoked', 'incompatible', 'identity-changed'];
const live = (s: LinkState) => s === 'up' || s === 'degraded';
/** Message frames one link may deliver a window; past it they are refused unstored (CON-27 M2). */
const INBOUND_PER_LINK_PER_MIN = 120;
/** Receipts a link may send a minute before counting what we sent it (CON-27 N1). */
export const RECEIPT_BASE_PER_MIN = 60;
/** How long a queued recipient counts toward its peer's receipt budget. */
const RECEIPT_CREDIT_MS = 60 * 60_000;
const INBOUND_WINDOW_MS = 60_000;
/** One message.refused audit per link per window, as drive.ts does for drive.refused. */
const REFUSAL_AUDIT_MS = 60_000;
/** A mime is a type/subtype token pair; anything else is not a file type a peer may name (CON-27 R3). */
const MIME = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const MAX_MIME_CHARS = 100;
const OTHER_BASE64_CHAR = /[^A-Za-z0-9+/]/;
function validBase64(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const content = data.endsWith('==')
    ? data.slice(0, -2)
    : data.endsWith('=')
      ? data.slice(0, -1)
      : data;
  return !OTHER_BASE64_CHAR.test(content);
}

function loadOutbox(
  file: string,
  log: MessagingDeps['log'],
): { outbox: Outbox; writable: boolean } {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) throw err;
  }
  if (text === null) return { outbox: createOutbox([]), writable: true };
  const parsed = parseOutboxFile(text);
  if (parsed.kind === 'ok') return { outbox: createOutbox(parsed.entries), writable: true };
  if (parsed.kind === 'newer') {
    log.error('outbox.json is from a newer version; queued messages are kept but not sent', {
      file,
    });
    return { outbox: createOutbox([]), writable: false };
  }
  log.error('outbox.json is corrupt; queued messages were lost', { file });
  return { outbox: createOutbox([]), writable: true };
}

export function createMessaging(deps: MessagingDeps): Messaging {
  const quota = guestQuota(
    path.join(path.dirname(deps.file), 'guest-usage.json'),
    deps.attachmentFreeBytes,
    deps.now,
    (error) => deps.log.error('guest quota write failed', { message: String(error) }),
  );
  const { outbox, writable } = loadOutbox(deps.file, deps.log);
  /** Receipts owed to a machine whose link is down: held until it is up again. */
  const heldReceipts = new Map<string, Extract<LinkFrame, { t: 'receipt' }>[]>();
  let stopExpiry: (() => void) | null = null;
  let offLocalStatus: (() => void) | null = null;
  let stopped = false;
  const flushing = new Set<string>();
  const flushAgain = new Set<string>();
  const generations = new Map<string, number>();

  const persist = (): void => {
    if (!writable) return;
    try {
      fs.mkdirSync(path.dirname(deps.file), { recursive: true, mode: 0o700 });
      // Owner-only: the outbox holds message bodies on their way to another machine.
      atomicWriteFileSync(deps.file, serializeOutboxFile(outbox.entries()), fs, { mode: 0o600 });
    } catch (err) {
      deps.log.error('outbox write failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const linkOf = (machineId: string) => deps.links().find((l) => l.machineId === machineId) ?? null;

  /** Admitted inbound message frames per link, inside the rolling window. */
  const inboundTimes = new Map<string, number[]>();
  /** The last message.refused audit per link: a flood of refusals audits once a window. */
  const lastRefusalAudit = new Map<string, { at: number; suppressed: number }>();

  /** When each recipient of a message we queued for a peer was queued: it sizes that peer's receipt budget. */
  const sentRecipients = new Map<string, number[]>();
  /** Admitted receipts per link, inside the rolling window. */
  const receiptTimes = new Map<string, number[]>();

  /**
   * Receipts have their own budget so a busy conversation's receipts never crowd out messages:
   * a base rate plus two (noticed, read) per recipient we queued for that peer in the last hour.
   */
  const admitReceipt = (machineId: string): boolean => {
    const t = deps.now();
    const sent = (sentRecipients.get(machineId) ?? []).filter((x) => t - x < RECEIPT_CREDIT_MS);
    if (sent.length === 0) sentRecipients.delete(machineId);
    else sentRecipients.set(machineId, sent);
    const recent = (receiptTimes.get(machineId) ?? []).filter((x) => t - x < INBOUND_WINDOW_MS);
    const admitted = recent.length < RECEIPT_BASE_PER_MIN + 2 * sent.length;
    if (admitted) recent.push(t);
    receiptTimes.set(machineId, recent);
    return admitted;
  };

  const admitInbound = (machineId: string): boolean => {
    const t = deps.now();
    const recent = (inboundTimes.get(machineId) ?? []).filter((x) => t - x < INBOUND_WINDOW_MS);
    const admitted = recent.length < INBOUND_PER_LINK_PER_MIN;
    if (admitted) recent.push(t);
    inboundTimes.set(machineId, recent);
    return admitted;
  };

  const auditRefused = (
    link: Pick<MessagingLink, 'machineId' | 'name' | 'trust'>,
    event: Omit<AuditEvent, 'kind' | 'peer' | 'peerName'>,
  ): void => {
    const at = deps.now();
    const last = lastRefusalAudit.get(link.machineId);
    if (last && at - last.at < REFUSAL_AUDIT_MS) {
      last.suppressed += 1;
      return;
    }
    lastRefusalAudit.set(link.machineId, { at, suppressed: 0 });
    deps.audit.record({
      kind: 'message.refused',
      peer: link.machineId,
      peerName: link.name,
      ...event,
      detail: { ...event.detail, count: 1 + (last?.suppressed ?? 0) },
    });
  };

  const markRemote = async (
    entry: OutboxEntry,
    status: 'undelivered' | 'expired',
  ): Promise<void> => {
    const mcp = deps.mcp();
    for (const address of entry.addresses)
      await mcp?.setRemoteStatus(entry.message.messageId, address, status);
  };

  const flushBatch = async (machineId: string, generation: number): Promise<void> => {
    for (const entry of outbox.batchFor(machineId)) {
      const refs = entry.attachmentRefs ?? [];
      const attachments = [...entry.message.attachments];
      if (refs.length > 0) {
        const mcp = deps.mcp();
        if (!mcp) {
          outbox.onDown(machineId);
          return;
        }
        let missing = false;
        for (const ref of refs) {
          const bytes = await mcp.readBlob(ref.sha256);
          if (stopped || (generations.get(machineId) ?? 0) !== generation) return;
          if (!bytes) {
            missing = true;
            break;
          }
          attachments.push({
            name: ref.name,
            mime: ref.mime,
            data: Buffer.from(bytes).toString('base64'),
          });
        }
        if (missing) {
          for (const address of entry.addresses)
            await mcp.setRemoteStatus(entry.message.messageId, address, 'undelivered');
          if (outbox.ack(machineId, entry.message.messageId)) persist();
          continue;
        }
      }
      if (
        stopped ||
        (generations.get(machineId) ?? 0) !== generation ||
        !live(linkOf(machineId)?.state ?? 'down')
      )
        return;
      if (
        !outbox
          .entries()
          .some((e) => e.machineId === machineId && e.message.messageId === entry.message.messageId)
      )
        continue;
      const link = linkOf(machineId);
      if (entry.linkId !== (link?.trust === 'guest' ? link.linkId : undefined)) continue;
      if (deps.send(machineId, { t: 'msg', message: { ...entry.message, attachments } }) === null) {
        outbox.onDown(machineId);
        break;
      }
      if (link?.trust === 'guest' && outbox.markGuestAudited(machineId, entry.message.messageId)) {
        persist();
        deps.audit.record({
          kind: 'message.out',
          peer: machineId,
          peerName: link.name,
          principal: entry.message.from,
          attachments: refs.map(({ name, sha256 }) => ({ name, sha256 })),
          detail: {
            messageId: entry.message.messageId,
            to: entry.message.to.join(','),
            direction: 'out',
          },
        });
      }
    }
  };

  const flush = (machineId: string): void => {
    if (stopped) return;
    if (flushing.has(machineId)) {
      flushAgain.add(machineId);
      return;
    }
    flushing.add(machineId);
    const run = async () => {
      do {
        flushAgain.delete(machineId);
        await flushBatch(machineId, generations.get(machineId) ?? 0);
      } while (!stopped && flushAgain.has(machineId) && live(linkOf(machineId)?.state ?? 'down'));
    };
    void run()
      .catch((err: unknown) => {
        outbox.onDown(machineId);
        flushAgain.delete(machineId);
        deps.log.error('outbox flush failed', { message: String(err) });
      })
      .finally(() => {
        flushing.delete(machineId);
        if (flushAgain.delete(machineId) && !stopped && live(linkOf(machineId)?.state ?? 'down'))
          flush(machineId);
      });
  };

  // Sent-but-unacked entries are queued again; an in-flight flush stops at its next generation check.
  const abandonFlight = (machineId: string): void => {
    generations.set(machineId, (generations.get(machineId) ?? 0) + 1);
    outbox.onDown(machineId);
  };

  const sendReceipt = (machineId: string, frame: Extract<LinkFrame, { t: 'receipt' }>): void => {
    const link = linkOf(machineId);
    if (link && live(link.state) && deps.send(machineId, frame) !== null) return;
    const held = heldReceipts.get(machineId) ?? [];
    held.push(frame);
    heldReceipts.set(machineId, held);
  };

  /** A peer's receipt: it counts against the link's inbound budget, and only while messaging is on here. */
  const receipt = async (
    machineId: string,
    frame: Extract<LinkFrame, { t: 'receipt' }>,
  ): Promise<void> => {
    if (!linkOf(machineId)?.capabilities.messaging) return;
    if (!admitReceipt(machineId)) return;
    await deps
      .mcp()
      ?.setRemoteStatus(frame.messageId, formatAddress(frame.handle, machineId), frame.status);
  };

  const expire = (): void => {
    const gone = outbox.expire(deps.now());
    if (gone.length > 0) {
      for (const e of gone)
        void markRemote(e, 'expired').catch((err: unknown) =>
          deps.log.error('expiry status failed', { message: String(err) }),
        );
      persist();
    }
    stopExpiry = deps.after(expire, EXPIRE_EVERY_MS);
  };

  const ack = async (
    machineId: string,
    messageId: string,
    recipients: WireRecipientOutcome[],
  ): Promise<void> => {
    const entry = outbox
      .entries()
      .find((e) => e.machineId === machineId && e.message.messageId === messageId);
    if (!entry) return;
    const mcp = deps.mcp();
    if (mcp === null && recipients.some((r) => r.status === 'refused')) return;
    // A peer may only speak for the handles this message was addressed to, and each only once:
    // anything else would let one ack write statuses without bound (CON-27 review M2).
    const addressed = new Set(entry.message.to);
    const seen = new Set<string>();
    for (const r of recipients) {
      if (!addressed.has(r.handle) || seen.has(r.handle)) continue;
      seen.add(r.handle);
      // A delivered recipient stays queued until its receipt says it was noticed or read.
      if (r.status === 'refused') {
        await mcp?.setRemoteStatus(messageId, formatAddress(r.handle, machineId), 'undelivered');
        const peer = linkOf(machineId);
        const refusal = {
          detail: {
            messageId,
            handle: r.handle,
            reason: r.reason ?? 'refused',
            direction: 'out',
          },
        };
        if (peer) auditRefused(peer, { attachments: entry.attachmentRefs, ...refusal });
      }
    }
    outbox.ack(machineId, messageId);
    persist();
  };

  const sendMessageAck = (
    link: MessagingLink,
    envelope: MessageEnvelope,
    recipients: WireRecipientOutcome[],
  ) => deps.send(link.machineId, { t: 'ack', messageId: envelope.messageId, recipients });

  const ackGuestReplay = (link: MessagingLink, envelope: MessageEnvelope): boolean => {
    const id = inboundMessageId(`${link.machineId}:${link.linkId}`, envelope.messageId);
    const stored = deps.mcp()?.storedRecipients(id);
    if (!stored) return false;
    sendMessageAck(
      link,
      envelope,
      envelope.to.map((handle) => ({
        handle,
        status: stored.includes(handle) ? 'delivered' : 'refused',
        reason: null,
      })),
    );
    return true;
  };

  const inbound = async (machineId: string, wire: WireMessage): Promise<void> => {
    const link = linkOf(machineId);
    if (link === null) return;
    const policy = linkPolicy(link);
    const guest = link.trust === 'guest';
    const peerName = printableName(link.name) ? link.name : machineId;
    const ackable = ackableMessageEnvelope(wire);
    const sendAck = (recipients: WireRecipientOutcome[]) => sendMessageAck(link, wire, recipients);
    const refuse = (reason: WireRecipientOutcome['reason'], internal: string | null = reason) => {
      if (ackable && (internal !== 'malformed' || guest))
        sendAck(
          wire.to.map((handle) => ({
            handle,
            status: 'refused',
            reason: policy.wireReason(reason),
          })),
        );
      auditRefused(link, {
        principal: machineId,
        detail: { messageId: wire.messageId, reason: internal, direction: 'in' },
      });
    };
    const mcp = deps.mcp();
    const guestLinkId = guest ? link.linkId : undefined;
    const namespace = guestLinkId === undefined ? machineId : `${machineId}:${guestLinkId}`;
    const messageId = ackable ? inboundMessageId(namespace, wire.messageId) : undefined;
    const admitted = admitInbound(machineId);
    if (guest && ackable && ackGuestReplay(link, wire)) return;
    if (!link.capabilities.messaging) {
      refuse('capability_off');
      return;
    }
    if (!admitted) {
      refuse('rate_limited');
      return;
    }
    if (
      !messageId ||
      !isWireThreadId(wire.threadId) ||
      !BARE_HANDLE.test(wire.from) ||
      Buffer.byteLength(wire.body, 'utf8') > MAX_BODY_BYTES ||
      wire.subject.length > 200 ||
      (guest && wire.attachments.length > MAX_ATTACHMENTS) ||
      wire.attachments.some(
        (a) =>
          !printableName(a.name, ATTACHMENT_NAME_MAX) ||
          a.mime.length > MAX_MIME_CHARS ||
          !MIME.test(a.mime),
      ) ||
      wire.attachments.reduce((n, a) => n + Buffer.byteLength(a.data, 'base64'), 0) >
        MAX_REMOTE_ATTACHMENT_BYTES ||
      (guest && wire.attachments.some((a) => !validBase64(a.data)))
    ) {
      refuse(null, 'malformed');
      return;
    }
    // No ack without the store: the sender keeps the message queued and resends on the next up.
    if (mcp === null) return;
    if (!guest && mcp.hasMessage(messageId)) {
      sendAck(wire.to.map((handle) => ({ handle, status: 'delivered', reason: null })));
      return;
    }
    const threadId = inboundThreadId(namespace, wire.threadId, (t) =>
      guestLinkId === undefined
        ? mcp.threadExportedTo(t, machineId)
        : mcp.threadExportedTo(t, machineId, guestLinkId),
    );
    const record: MessageRecord & { origin: string } = {
      messageId,
      threadId,
      originMessageId: wire.messageId,
      originThreadId: wire.threadId,
      from: formatAddress(wire.from, machineId),
      to: wire.to,
      subject: wire.subject,
      kind: wire.kind,
      priority: wire.priority,
      sentAt: wire.sentAt,
      body: wire.body,
      attachments: [],
      origin: machineId,
    };
    const blobs = wire.attachments.map((a) => ({
      name: a.name,
      mime: a.mime,
      bytes: Buffer.from(a.data, 'base64'),
    }));
    const attachments = guest
      ? blobs.map((b) => ({ name: b.name, sha256: sha256Of(b.bytes) }))
      : undefined;
    let quotaDenial: string | undefined;
    // Plan decision 12: `you` there counts as the local user only on a drive-enabled own link.
    const framedAsHuman = !guest && wire.from === 'you' && link.capabilities.drive;
    const delivery: GuestDelivery | undefined = guest
      ? {
          linkId: link.linkId,
          peerName,
          sender: wire.from === 'you' ? 'person' : 'agent',
          shared: (sessionId) => deps.guestShare(machineId, sessionId),
          unsharedAt: (handle) => deps.guestCutoff(machineId, handle),
          reserve: () => {
            const result = quota(
              link.linkId,
              Buffer.byteLength(wire.body, 'utf8') +
                blobs.reduce((n, b) => n + b.bytes.byteLength, 0),
              blobs.length > 0,
            );
            if (!result.ok) quotaDenial = result.reason;
            return result;
          },
        }
      : undefined;
    const outcomes = delivery
      ? await mcp.deliverInbound(record, blobs, false, delivery)
      : await mcp.deliverInbound(record, blobs, framedAsHuman);
    sendAck(outcomes.map((outcome) => ({ ...outcome, reason: policy.wireReason(outcome.reason) })));
    const delivered = outcomes.filter((o) => o.status === 'delivered').map((o) => o.handle);
    const audit = {
      principal: record.from,
      detail: { messageId: wire.messageId, to: delivered.join(','), direction: 'in' },
    };
    if (delivered.length > 0)
      deps.audit.record({ kind: 'message.in', peer: machineId, ...audit, peerName, attachments });
    for (const outcome of outcomes) {
      if (outcome.status === 'refused')
        auditRefused(link, {
          ...audit,
          attachments,
          detail: {
            ...audit.detail,
            handle: outcome.handle,
            reason:
              outcome.reason === 'rate_limited' || outcome.reason === 'messaging_off'
                ? (quotaDenial ?? outcome.reason)
                : outcome.reason,
          },
        });
    }
  };

  const dropStale = (machineId: string) => {
    const link = linkOf(machineId);
    if (!link) return;
    const gone = outbox.dropStale(machineId, link.trust === 'guest' ? link.linkId : undefined);
    if (!gone.length) return;
    persist();
    for (const entry of gone)
      void markRemote(entry, 'undelivered').catch((error: unknown) =>
        deps.log.error('stale outbox status failed', { message: String(error) }),
      );
  };

  return {
    start() {
      stopped = false;
      stopExpiry = deps.after(expire, EXPIRE_EVERY_MS);
      offLocalStatus =
        deps
          .mcp()
          ?.onLocalStatus((messageId, handle, status, origin) =>
            sendReceipt(origin, { t: 'receipt', messageId, handle, status }),
          ) ?? null;
    },
    stop() {
      stopped = true;
      for (const machineId of flushing)
        generations.set(machineId, (generations.get(machineId) ?? 0) + 1);
      stopExpiry?.();
      stopExpiry = null;
      offLocalStatus?.();
      offLocalStatus = null;
    },
    enqueue(msg, recipients) {
      // Non-transitive: a message that arrived over a link is never sent on to another machine.
      if (msg.origin !== undefined && msg.origin !== deps.machineId()) {
        return recipients.map((e) => ({
          address: e.address,
          status: 'refused',
          reason: 'capability_off',
        }));
      }
      const byMachine = new Map<string, RemoteEntry[]>();
      for (const e of recipients)
        byMachine.set(e.machineId, [...(byMachine.get(e.machineId) ?? []), e]);
      const outcomes: RemoteRecipientOutcome[] = [];
      for (const [machineId, entries] of byMachine) {
        const link = linkOf(machineId);
        const state = link?.state ?? 'revoked';
        const refused = (reason: RemoteRecipientOutcome['reason']) => {
          const guest = entries[0]?.trust === 'guest';
          outcomes.push(
            ...entries.map((e) => ({
              address: e.address,
              status: 'refused' as const,
              reason: guest ? null : reason,
            })),
          );
          if (guest) {
            const subject = link ?? {
              machineId,
              name: entries[0].machine,
              trust: 'guest' as const,
            };
            auditRefused(subject, {
              principal: msg.from,
              attachments: msg.attachments,
              detail: { messageId: msg.messageId, reason, direction: 'out' },
            });
          }
        };
        if (state === 'revoked') refused('peer_revoked');
        else if (
          entries.some((entry) =>
            entry.trust === 'guest'
              ? link?.trust !== 'guest' || entry.guestLinkId !== link.linkId
              : link?.trust === 'guest',
          )
        )
          refused('peer_revoked');
        else if (TERMINAL.includes(state)) refused('peer_incompatible');
        else if (link?.peerCapabilities && !link.peerCapabilities.messaging)
          refused('capability_off');
        else {
          const port = deps.mcp();
          const wireThreadId =
            link?.trust === 'guest'
              ? port?.wireThreadFor(msg.threadId, machineId, link.linkId)
              : port?.wireThreadFor(msg.threadId, machineId);
          const accepted = outbox.enqueue({
            machineId,
            ...(link?.trust === 'guest' && { linkId: link.linkId }),
            message: {
              messageId: msg.messageId,
              threadId: wireThreadId ?? msg.threadId,
              from: msg.from,
              to: entries.map((e) => e.handle),
              subject: msg.subject,
              kind: msg.kind,
              priority: msg.priority,
              sentAt: msg.sentAt,
              body: msg.body,
              attachments: [],
            },
            addresses: entries.map((e) => e.address),
            ...(msg.attachments.length > 0
              ? {
                  attachmentRefs: msg.attachments.map((a) => ({
                    sha256: a.sha256,
                    name: a.name,
                    mime: a.mime,
                  })),
                }
              : {}),
            enqueuedAt: deps.now(),
          });
          if (!accepted) {
            refused('outbox_full');
            continue;
          }
          const queuedAt = deps.now();
          sentRecipients.set(machineId, [
            ...(sentRecipients.get(machineId) ?? []),
            ...entries.map(() => queuedAt),
          ]);
          persist();
          const reason: RemoteRecipientOutcome['reason'] = live(state) ? null : 'peer_unreachable';
          outcomes.push(
            ...entries.map((e) => ({ address: e.address, status: 'queued' as const, reason })),
          );
          if (link?.trust !== 'guest')
            deps.audit.record({
              kind: 'message.out',
              peer: machineId,
              principal: msg.from,
              detail: { messageId: msg.messageId, to: entries.map((e) => e.handle).join(',') },
            });
          if (live(state)) flush(machineId);
        }
      }
      return outcomes;
    },
    linkUp(machineId) {
      dropStale(machineId);
      flush(machineId);
      const held = heldReceipts.get(machineId) ?? [];
      heldReceipts.delete(machineId);
      for (const r of held) sendReceipt(machineId, r);
    },
    linkDown(machineId) {
      abandonFlight(machineId);
    },
    reconnected(machineId) {
      abandonFlight(machineId);
      dropStale(machineId);
      flush(machineId);
    },
    revoked(machineId) {
      generations.set(machineId, (generations.get(machineId) ?? 0) + 1);
      const gone = outbox.revoke(machineId);
      heldReceipts.delete(machineId);
      inboundTimes.delete(machineId);
      receiptTimes.delete(machineId);
      sentRecipients.delete(machineId);
      lastRefusalAudit.delete(machineId);
      for (const e of gone)
        void markRemote(e, 'undelivered').catch((err: unknown) =>
          deps.log.error('revoke status failed', { message: String(err) }),
        );
      if (gone.length > 0) persist();
    },
    onMalformedMessage(machineId, envelope) {
      const link = linkOf(machineId);
      if (link?.trust !== 'guest') return;
      const admitted = admitInbound(machineId);
      if (ackGuestReplay(link, envelope)) return;
      const reason = admitted ? null : 'rate_limited';
      sendMessageAck(
        link,
        envelope,
        envelope.to.map((handle) => ({ handle, status: 'refused', reason })),
      );
      auditRefused(link, {
        principal: machineId,
        detail: {
          messageId: envelope.messageId,
          reason: reason ?? 'malformed',
          direction: 'in',
        },
      });
    },
    onFrame(machineId, frame) {
      const run =
        frame.t === 'msg'
          ? inbound(machineId, frame.message)
          : frame.t === 'ack'
            ? ack(machineId, frame.messageId, frame.recipients)
            : receipt(machineId, frame);
      void run.catch((err: unknown) =>
        deps.log.error('message processing failed', { message: String(err) }),
      );
    },
  };
}
