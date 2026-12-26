import { type Handle, HUMAN_HANDLE } from '@conduit/workspace/conduit-mcp/types';
import type { McpThreadSummary, McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { SpaceSelection } from '@conduit/workspace/sidebar-state';
import type { Session } from '@conduit/workspace/types';

/** Messages in the sidebar's current Space context (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §7). */
export function scopeMessageThreads(input: {
  threads: readonly McpThreadSummary[];
  sessions: readonly Pick<Session, 'id' | 'projectId'>[];
  handlesBySession: Readonly<Record<string, Handle>>;
  selection: SpaceSelection;
}): McpThreadSummary[] {
  const { threads, sessions, handlesBySession, selection } = input;
  if (selection.kind === 'all') return [...threads];
  const projectByHandle = projectMap(sessions, handlesBySession);
  return threads.filter((thread) =>
    hasParticipantInScope(thread.participants, projectByHandle, selection),
  );
}

function projectMap(
  sessions: readonly Pick<Session, 'id' | 'projectId'>[],
  handlesBySession: Readonly<Record<string, Handle>>,
): Map<Handle, string | null> {
  const projectByHandle = new Map<Handle, string | null>();
  for (const session of sessions) {
    const handle = handlesBySession[session.id];
    if (handle && handle !== HUMAN_HANDLE) projectByHandle.set(handle, session.projectId ?? null);
  }
  return projectByHandle;
}

function hasParticipantInScope(
  participants: readonly Handle[],
  projectByHandle: ReadonlyMap<Handle, string | null>,
  selection: Exclude<SpaceSelection, { kind: 'all' }>,
): boolean {
  return participants.some((handle) => {
    if (handle === HUMAN_HANDLE) return false;
    const projectId = projectByHandle.get(handle);
    return selection.kind === 'none' ? projectId === null : projectId === selection.projectId;
  });
}

export function messageHasParticipantInScope(
  participants: readonly Handle[],
  sessions: readonly Pick<Session, 'id' | 'projectId'>[],
  handlesBySession: Readonly<Record<string, Handle>>,
  selection: Exclude<SpaceSelection, { kind: 'all' }>,
): boolean {
  return hasParticipantInScope(participants, projectMap(sessions, handlesBySession), selection);
}

/** A picked session that has no handle: nothing is addressed to it, so nothing is listed. */
export const NO_AGENT: unique symbol = Symbol('no agent');
export type MessagesFilter = Handle | null | typeof NO_AGENT;

/**
 * Undefined only while the session's machine has yet to send its messaging state: a plain terminal
 * never gets a handle, so waiting for one would never end.
 */
export function pickedFilter(handle: Handle | null, arrived: boolean): MessagesFilter | undefined {
  return handle ?? (arrived ? NO_AGENT : undefined);
}

export function unreadMessagesOutsideScope(input: {
  unreadByThread: readonly { participants: readonly Handle[]; count: number }[];
  sessions: readonly Pick<Session, 'id' | 'projectId'>[];
  handlesBySession: Readonly<Record<string, Handle>>;
  selection: SpaceSelection;
  filterHandle?: MessagesFilter;
}): number {
  const filter = input.filterHandle;
  if (filter === NO_AGENT) return input.unreadByThread.reduce((n, thread) => n + thread.count, 0);
  if (input.selection.kind === 'all' && !input.filterHandle) return 0;
  const projectByHandle = projectMap(input.sessions, input.handlesBySession);
  return input.unreadByThread.reduce((count, thread) => {
    const inSpace =
      input.selection.kind === 'all' ||
      hasParticipantInScope(thread.participants, projectByHandle, input.selection);
    const inAgent = !filter || thread.participants.includes(filter);
    return inSpace && inAgent ? count : count + thread.count;
  }, 0);
}

/** The unread messages the list, as it is filtered now, can't show. All of them while it has yet to open. */
export function unreadNotListed(
  state: McpUiState,
  sessions: readonly Pick<Session, 'id' | 'projectId'>[],
  selection: SpaceSelection,
  filterHandle: MessagesFilter | undefined,
): { count: number; urgent: number } {
  if (filterHandle === undefined) return { count: state.youUnread, urgent: state.youUrgent };
  const handlesBySession = Object.fromEntries(
    Object.entries(state.sessions).map(([id, badge]) => [id, badge.handle]),
  );
  const outside = (field: 'count' | 'urgent') =>
    unreadMessagesOutsideScope({
      unreadByThread: state.youUnreadByThread.map((thread) => ({
        participants: thread.participants,
        count: thread[field],
      })),
      sessions,
      handlesBySession,
      selection,
      filterHandle,
    });
  return { count: outside('count'), urgent: outside('urgent') };
}
