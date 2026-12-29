import {
  type Handle,
  HUMAN_HANDLE,
  type McpAttentionItem,
  type McpAttentionReason,
  type MessageRecord,
  type RecipientStatus,
  type ThreadSummary,
} from '@conduit/workspace/conduit-mcp/types';
import type { AttentionRaise } from './notifier';

export type AttentionEvent =
  | {
      t: 'raise';
      raise: AttentionRaise;
      sessionId: string | null;
      threadId: string | null;
      at: string;
    }
  | { t: 'thread-limit'; threadId: string; handle: Handle; at: string }
  | { t: 'status'; messageId: string; handle: Handle; status: RecipientStatus }
  /** allowMore or a you-post */
  | { t: 'thread-reset'; threadId: string }
  | { t: 'dismiss'; itemIds: readonly string[] }
  | { t: 'notice-submitted'; handle: Handle }
  | { t: 'renderer-input'; handle: Handle }
  | { t: 'session-gone'; handle: Handle };

/** handle null: the item belongs to a thread, not to whoever raised it. */
export function attentionItemId(
  reason: McpAttentionReason,
  handle: Handle | null,
  ref: string | null,
): string {
  return `${reason}:${handle ?? ''}:${ref ?? ''}`;
}

/**
 * The id is the identity, so a repeated raise is a no-op: each reason fires once. Only urgency joins
 * an item that stands.
 */
function add(items: readonly McpAttentionItem[], item: McpAttentionItem): McpAttentionItem[] {
  if (!items.some((i) => i.id === item.id)) return [...items, item];
  return items.map((i) => (i.id === item.id && item.urgent ? { ...i, urgent: true } : i));
}

export function reduceAttention(
  items: readonly McpAttentionItem[],
  e: AttentionEvent,
): McpAttentionItem[] {
  switch (e.t) {
    case 'raise': {
      const r = e.raise;
      const messageId = r.kind === 'unsent-notice' ? null : r.messageId;
      return add(items, {
        id: attentionItemId(r.kind, r.handle, messageId ?? e.threadId),
        reason: r.kind,
        handle: r.handle,
        sessionId: e.sessionId,
        threadId: e.threadId,
        messageId,
        at: e.at,
        ...(r.kind === 'unsent-notice' && r.urgent ? { urgent: true } : {}),
      });
    }
    case 'thread-limit':
      return add(items, {
        id: attentionItemId('thread-paused', null, e.threadId),
        reason: 'thread-paused',
        handle: e.handle,
        sessionId: null,
        threadId: e.threadId,
        messageId: null,
        at: e.at,
      });
    case 'status': {
      const clears: McpAttentionReason[] =
        e.status === 'read'
          ? ['urgent-waiting', 'unread-after-renotice']
          : e.status === 'noticed'
            ? ['urgent-waiting']
            : [];
      return items.filter(
        (i) => !(i.messageId === e.messageId && i.handle === e.handle && clears.includes(i.reason)),
      );
    }
    case 'dismiss': {
      // Every other reason goes by what it is about, never by being looked at.
      const ids = new Set(e.itemIds);
      return items.filter(
        (i) =>
          !ids.has(i.id) || (i.reason !== 'unsent-notice' && i.reason !== 'unread-after-renotice'),
      );
    }
    case 'thread-reset':
      return items.filter((i) => !(i.reason === 'thread-paused' && i.threadId === e.threadId));
    case 'notice-submitted':
    case 'renderer-input':
      return items.filter((i) => !(i.reason === 'unsent-notice' && i.handle === e.handle));
    case 'session-gone':
      return items.filter((i) => i.reason === 'thread-paused' || i.handle !== e.handle);
  }
}

export function youAttention(
  threads: readonly ThreadSummary[],
  unread: readonly Pick<MessageRecord, 'threadId' | 'priority' | 'from'>[] = [],
  sessionOf: (handle: Handle) => string | null = () => null,
): McpAttentionItem[] {
  return threads
    .filter((t) => t.unreadFor.includes(HUMAN_HANDLE))
    .map((t) => {
      const mine = unread.filter((m) => m.threadId === t.threadId);
      const senders = [...new Set(mine.map((m) => sessionOf(m.from)))];
      return {
        id: attentionItemId('message-to-you', HUMAN_HANDLE, t.threadId),
        reason: 'message-to-you',
        handle: HUMAN_HANDLE,
        sessionId: null,
        threadId: t.threadId,
        messageId: null,
        at: t.lastAt,
        urgent: mine.some((m) => m.priority === 'urgent'),
        // A sender no session here stands for can't be muted, so the message stays.
        ...(senders.length > 0 && senders.every((id) => id !== null) ? { senders } : {}),
      };
    });
}
