// Pure helpers for the Messages tab (docs/specs/archive/2026-10-25-conduit-mcp-server.md §8–§10): what
// the list shows, what a row is called, what the tab badge and the live region say.
import { type Handle, HUMAN_HANDLE, THREAD_AGENT_LIMIT } from '../src/conduit-mcp/types';
import type { McpThreadSummary, McpUiState } from '../src/conduit-mcp/ui-types';
import type { NetworkLinkView } from '../src/contracts/network-state';
import { formatAddress, parseAddress } from '../src/network/addresses';
import type { Session } from '../src/types';
import { MCP_STR } from './conduit-mcp-strings';
import { canShareGuestLink } from './guest-links-view-model';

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
  nameOf: (handle: Handle) => string = (handle) => handle,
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

export function tabBadge(state: McpUiState): { count: number; urgent: boolean } | null {
  if (state.youUnread <= 0) return null;
  return { count: state.youUnread, urgent: state.youUrgent > 0 };
}

export interface ComposeTarget {
  handle: Handle;
  label: string;
  group: string;
}

type RecipientLink = Pick<NetworkLinkView, 'state' | 'machineId'> &
  Partial<Pick<NetworkLinkView, 'name' | 'snapshot' | 'capabilities'>> &
  (
    | { trust: 'own' }
    | Pick<Extract<NetworkLinkView, { trust: 'guest' }>, 'trust' | 'guestDirectory'>
  );

export function recipientName(handle: Handle, links: readonly RecipientLink[]): string {
  const address = parseAddress(handle);
  if (!address?.machine) return handle;
  const link = links.find((item) => item.machineId === address.machine);
  if (!link) return address.handle === HUMAN_HANDLE ? 'Former connection' : address.handle;
  const name = link.name ?? 'Connection';
  if (link.trust === 'guest') {
    const row = link.guestDirectory.find((item) => item.handle === address.handle);
    if (address.handle === HUMAN_HANDLE) return `${link.name ?? row?.label ?? name} (the person)`;
    return row?.label ?? `${name} · ${address.handle}`;
  }
  return (
    link.snapshot?.sessions.find((item) => item.handle === address.handle)?.label ??
    `${name} · ${address.handle}`
  );
}

export function composeTargets(
  sessions: readonly Session[],
  state: McpUiState,
  links: readonly RecipientLink[],
): ComposeTarget[] {
  const out: ComposeTarget[] = [];
  for (const session of sessions) {
    const handle = state.sessions[session.id]?.handle;
    if (!handle || handle === HUMAN_HANDLE) continue;
    out.push({ handle, label: session.name, group: 'This computer' });
  }
  for (const link of links) {
    if (link.trust === 'guest' && canShareGuestLink(link)) {
      const name =
        link.name ?? link.guestDirectory.find((item) => 'kind' in item)?.label ?? 'Connection';
      for (const row of link.guestDirectory) {
        out.push({
          handle: formatAddress(row.handle, link.machineId),
          label: 'kind' in row ? `${name} (the person)` : row.label,
          group: `${name} · guest`,
        });
      }
    } else if (
      link.trust === 'own' &&
      link.capabilities?.messaging &&
      (link.state === 'up' || link.state === 'degraded')
    ) {
      for (const session of link.snapshot?.sessions ?? []) {
        if (session.handle && session.messageable) {
          out.push({
            handle: formatAddress(session.handle, link.machineId),
            label: session.label,
            group: `${link.name ?? 'Connection'} · my machine`,
          });
        }
      }
    }
  }
  return out;
}
