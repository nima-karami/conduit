import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { useSyncExternalStore } from 'react';

/**
 * What the person has marked and the machines may not say yet. The bell, Messages and the Agents list
 * all read their rows through it, so a row never stays in one of them.
 */
export interface Overlay {
  /** How far an agent was seen. It holds only for this finish and ring: a later one stays new. */
  seen: ReadonlyMap<string, SeenMark>;
  /** Threads read up to this instant. */
  threads: ReadonlyMap<string, number>;
  /** Notices dismissed, by when they were raised: the same id is raised again later. */
  items: ReadonlyMap<string, number>;
}
export interface SeenMark {
  episode: number | undefined;
  completions: number;
}

export const NO_MARKS: Overlay = { seen: new Map(), threads: new Map(), items: new Map() };
let overlay = NO_MARKS;
const listeners = new Set<() => void>();

export const getOverlay = () => overlay;
export function subscribeOverlay(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function setOverlay(next: Overlay) {
  overlay = next;
  for (const listener of listeners) listener();
}
export const useOverlay = () => useSyncExternalStore(subscribeOverlay, getOverlay, getOverlay);

type Marked = {
  id: string;
  episode?: number | undefined;
  completions?: number | undefined;
  seenCompletions?: number | undefined;
  attentionReason?: string | null | undefined;
  needsAttention?: boolean | undefined;
};

export function markedSessions<T extends Marked>(sessions: T[], { seen }: Overlay): T[] {
  if (seen.size === 0) return sessions;
  return sessions.map((session) => {
    const mark = seen.get(session.id);
    const completions = session.completions ?? 0;
    if (
      !mark ||
      session.attentionReason === 'blocked' ||
      session.attentionReason === 'stuck' ||
      session.episode !== mark.episode ||
      completions !== mark.completions
    )
      return session;
    return {
      ...session,
      seenCompletions: completions,
      ...(session.attentionReason === 'bell'
        ? { attentionReason: null, needsAttention: false }
        : {}),
    };
  });
}

export function protectedThreads(state: McpUiState) {
  const ids = new Set(state.requests.open.map((request) => request.thread));
  for (const item of state.attention) {
    if (item.urgent && item.threadId) ids.add(item.threadId);
  }
  return ids;
}

export function markedState<T extends McpUiState>(state: T, { threads, items }: Overlay): T {
  if (threads.size === 0 && items.size === 0) return state;
  const protectedIds = protectedThreads(state);
  const covered = (marks: ReadonlyMap<string, number>, id: string | null, at: string) =>
    id !== null && Date.parse(at) <= (marks.get(id) ?? Number.NEGATIVE_INFINITY);
  const read = state.threads.filter(
    (t) =>
      t.unreadForYou && !protectedIds.has(t.threadId) && covered(threads, t.threadId, t.lastAt),
  );
  // The counts name only the participants, so shared participant lists are ambiguous.
  const byThread = [...state.youUnreadByThread];
  let unread = state.youUnread;
  for (const thread of read) {
    const participants = thread.participants.join();
    const matches = byThread.filter((entry) => entry.participants.join() === participants);
    const [entry] = matches;
    if (matches.length !== 1 || !entry || entry.urgent > 0 || entry.count === 0) continue;
    unread -= entry.count;
    byThread[byThread.indexOf(entry)] = { ...entry, count: 0 };
  }
  return {
    ...state,
    threads: state.threads.map((t) => (read.includes(t) ? { ...t, unreadForYou: false } : t)),
    youUnread: unread,
    youUnreadByThread: byThread,
    attention: state.attention.filter(
      (item) =>
        item.urgent ||
        (item.threadId !== null && protectedIds.has(item.threadId)) ||
        (!covered(items, item.id, item.at) &&
          !(item.reason === 'message-to-you' && covered(threads, item.threadId, item.at))),
    ),
  };
}
