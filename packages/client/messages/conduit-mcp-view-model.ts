import type { Directory, SessionAddress } from '@conduit/protocol/network/directory';
// Pure helpers for the Messages tab (docs/specs/archive/2026-10-25-conduit-mcp-server.md §8–§10): what
// the list shows, what a row is called, what the tab badge and the live region say.
import {
  type Handle,
  HUMAN_HANDLE,
  THREAD_AGENT_LIMIT,
} from '@conduit/workspace/conduit-mcp/types';
import type { McpThreadSummary, McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import { formatAddress, parseAddress } from '@conduit/workspace/network/addresses';
import type { Session } from '@conduit/workspace/types';
import { sessionMachine } from '../sessions/session-machine';
import { MCP_STR } from './conduit-mcp-strings';
import { type DisplayHandle, displayHandle } from './display-handle';

export interface ThreadFilter {
  unreadOnly: boolean;
  handle: Handle | null;
}

/** Newest first; ISO-8601 UTC sorts as text. */
export function visibleThreads(
  threads: readonly McpThreadSummary[],
  f: ThreadFilter,
): McpThreadSummary[] {
  return threads
    .filter(
      (t) => (!f.unreadOnly || t.unreadForYou) && (!f.handle || t.participants.includes(f.handle)),
    )
    .sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
}

export function threadTitle(t: McpThreadSummary): string {
  return t.subject || t.firstLine || MCP_STR.noSubject;
}

/** Unread and priority are in the name, never colour alone (§9, §10). */
export function threadAccessibleName(
  t: McpThreadSummary,
  nameOf: (handle: Handle) => string,
): string {
  const parts = [threadTitle(t), t.participants.map(nameOf).join(', ')];
  if (t.unreadForYou) parts.push(MCP_STR.a11y.unread);
  if (t.topPriority === 'urgent') parts.push(MCP_STR.a11y.urgent);
  if (t.paused) parts.push(MCP_STR.a11y.paused(THREAD_AGENT_LIMIT));
  return parts.join(', ');
}

/**
 * Messages that are news to the human since the previous broadcast: every message of a thread
 * that is new, plus growth in a thread that is unread for you. The first state is the restore,
 * not news.
 */
export function newMessageCount(prev: McpUiState | null, next: McpUiState): number {
  if (!prev) return 0;
  const before = new Map(prev.threads.map((t) => [t.threadId, t]));
  let n = 0;
  for (const t of next.threads) {
    const was = before.get(t.threadId);
    if (!was) n += t.messageCount;
    else if (t.unreadForYou && t.messageCount > was.messageCount) {
      n += t.messageCount - was.messageCount;
    }
  }
  return n;
}

/** The badge promises only what opening the list shows. */
export function tabBadge(
  state: McpUiState,
  notListed = { count: 0, urgent: 0 },
): { count: number; urgent: number } | null {
  const count = state.youUnread - notListed.count;
  return count > 0 ? { count, urgent: state.youUrgent - notListed.urgent } : null;
}

export interface ComposeTarget {
  handle: Handle;
  label: string;
  group: string;
  machineName?: string;
  personTarget?: SessionAddress;
}

export function networkComposeTargets(
  directory: Pick<Directory, 'machines' | 'sessions'> | null,
  here: string | null,
): ComposeTarget[] {
  if (!directory) return [];
  const machines = new Map(directory.machines.map((row) => [row.id, row]));
  return directory.sessions.flatMap((row) => {
    const { machine, session, title, access, state } = row;
    if (access === 'view' || state === 'ended') return [];
    const name =
      machine === here
        ? undefined
        : (sessionMachine(machines.get(machine), row).name ?? 'another machine');
    return [
      {
        handle: formatAddress(session, machine),
        label: title,
        group: '',
        machineName: name,
        personTarget: { machine, session },
      },
    ];
  });
}

export function recipientName(
  handle: Handle,
  nameOf: DisplayHandle = (handle) => displayHandle(handle),
): string {
  if (split(handle).machine || handle.startsWith('machine:')) return nameOf(handle);
  const address = parseAddress(handle);
  if (!address?.machine) return handle;
  // An old thread can still name a machine of a connection an earlier build made.
  return address.handle === HUMAN_HANDLE ? 'Former connection' : address.handle;
}

export function composeTargets(sessions: readonly Session[], state: McpUiState): ComposeTarget[] {
  const out: ComposeTarget[] = [];
  for (const session of sessions) {
    const handle = state.sessions[session.id]?.handle;
    if (!handle || handle === HUMAN_HANDLE) continue;
    out.push({ handle, label: session.name, group: 'This computer' });
  }
  return out;
}
