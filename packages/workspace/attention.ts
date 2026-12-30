import type { Handle, McpAttentionItem, McpAttentionReason } from './conduit-mcp/types';
import type { QuietState } from './conduit-mcp/ui-types';
import { split } from './contracts/machine-id';
import { type SessionStateFields, sessionIconState } from './sessions/session-icon';
import type { AttentionReason } from './types';

/**
 * Sessions in the "needs you" state, in list order. One derivation shared by the session
 * cards and the topbar's aggregate chip, so the count can never disagree with the rail.
 *
 * Pure. Generic in the element type so callers keep their own richer session object.
 */
export function attentionSessions<T extends SessionStateFields>(sessions: readonly T[]): T[] {
  return sessions.filter((s) => sessionIconState(s) === 'attention');
}

/**
 * Copy for the topbar's aggregate chip. Identical in every theme — a theme may uppercase it
 * through --label-case rather than saying something else (conductor decision D14).
 * Returns null at zero: the chip is suppressed entirely, never shown as "0 need you".
 */
export function attentionChipLabel(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? '1 needs you' : `${count} need you`;
}

/**
 * The sessions one window has on screen — its active session plus a split pane, deduped,
 * with empty slots dropped. What the host exempts from "needs you" and treats as
 * acknowledgment; see docs/specs/archive/2026-08-21-attention-signal-quality.md §4.
 */
export function visibleSessionIds(
  activeId: string | null | undefined,
  splitId: string | null | undefined,
): string[] {
  const ids = [activeId, splitId].filter((id): id is string => !!id);
  return [...new Set(ids)];
}

/**
 * How long Snooze silences one session (conductor decision D16). "Not now", not "handled":
 * the agent is still waiting, so the state returns when the window closes.
 */
export const SNOOZE_MS = 10 * 60 * 1000;

/** Snoozed session id → the epoch-ms instant its silence ends. */
export type SnoozeMap = ReadonlyMap<string, number>;

/**
 * Suppress `needsAttention` on sessions inside a live snooze window. Applied ONCE, above
 * both the rail and the topbar chip, so the two can't disagree about who is waiting.
 *
 * Nothing is sent to the host: Snooze must never answer or kill the prompt, so the host
 * keeps its flag and the state re-raises the moment the window lapses. Pure.
 */
export function applySnooze<T extends { id: string; needsAttention?: boolean }>(
  sessions: readonly T[],
  snoozed: SnoozeMap,
  now: number,
): T[] {
  if (snoozed.size === 0) return [...sessions];
  return sessions.map((s) => {
    const until = snoozed.get(s.id);
    return s.needsAttention && until !== undefined && until > now
      ? { ...s, needsAttention: false }
      : s;
  });
}

/** Sidebar/runtime presentation only; server facts and pending asks stay independent (spec §4). */
export function presentationSessions<
  T extends { id: string; needsAttention?: boolean; attentionReason?: AttentionReason },
>(sessions: readonly T[], snoozed: SnoozeMap, now: number): T[] {
  return applySnooze(sessions, snoozed, now).map((s) =>
    s.attentionReason != null && (snoozed.get(s.id) ?? 0) > now
      ? { ...s, attentionReason: null }
      : s,
  );
}

/**
 * Drop lapsed entries. Returns the SAME map when nothing expired, so a caller holding it
 * in state can skip the re-render (and stop its timer once the map empties).
 */
export function pruneSnoozed(snoozed: SnoozeMap, now: number): SnoozeMap {
  const live = [...snoozed].filter(([, until]) => until > now);
  return live.length === snoozed.size ? snoozed : new Map(live);
}

/** The next instant a snooze lapses, or undefined when none is live — one timer, no polling. */
export function nextSnoozeExpiry(snoozed: SnoozeMap): number | undefined {
  let earliest: number | undefined;
  for (const until of snoozed.values()) {
    if (earliest === undefined || until < earliest) earliest = until;
  }
  return earliest;
}

export type AttentionClass = 'needs' | 'news';

export type AttentionSubject =
  | { kind: 'ask' | 'request' | 'access' | 'library' | 'failure' }
  /** `done` is the finished-and-unseen state of the Agents list (sidebar-state.ts). */
  | { kind: 'agent'; state: 'blocked' | 'stuck' | 'bell' | 'done' }
  | { kind: 'message'; reason: McpAttentionReason; urgent?: boolean | undefined };

/** The one rule behind the bell, the tray, the Dock and the phone. See plan 2026-12-28-bell-and-messages. */
export function attentionClass(subject: AttentionSubject): AttentionClass {
  switch (subject.kind) {
    case 'ask':
    case 'request':
    case 'access':
    case 'library':
      return 'needs';
    case 'failure':
      return 'news';
    case 'agent':
      // News is what is listed: a reason a newer engine invents could be a need, so it counts.
      return subject.state === 'bell' || subject.state === 'done' ? 'news' : 'needs';
    case 'message':
      if (subject.urgent) return 'needs';
      if (subject.reason === 'unsent-notice' || subject.reason === 'unread-after-renotice')
        return 'news';
      // An engine that doesn't say whether it is urgent has it counted, as before.
      return subject.reason === 'message-to-you' && subject.urgent === false ? 'news' : 'needs';
  }
}

/**
 * Whether snooze or mute takes this out of the lists: snooze hides all of it, mute only news. Never
 * asked about an approval a call waits on, or a request: neither can be quieted.
 */
export function quietHides(
  entry: {
    attention: AttentionClass;
    sessionId?: string | null | undefined;
    threadId?: string | null | undefined;
    senders?: readonly string[] | undefined;
  },
  quiet: QuietState | undefined,
  now: number,
): boolean {
  if (!quiet) return false;
  const live = (until: number | 'muted' | undefined) =>
    until !== undefined && (until === 'muted' || until > now) ? until : undefined;
  const session = (id: string) => live(quiet.sessions[id]);
  const senders = (entry.senders ?? []).map(session);
  const found = [
    entry.sessionId ? session(entry.sessionId) : undefined,
    entry.threadId ? live(quiet.threads[entry.threadId]) : undefined,
    // One sender who isn't quiet keeps the message.
    ...(senders.length > 0 && senders.every((until) => until !== undefined)
      ? [senders.includes('muted') ? ('muted' as const) : senders[0]]
      : []),
  ];
  return found.some(
    (until) => until !== undefined && (until !== 'muted' || entry.attention === 'news'),
  );
}

/**
 * Class and quiet of one thing, asked the same way by the bell and by the counts so they can't
 * drift. Null where snooze or mute takes it out.
 */
export function judgeAttention(
  subject: AttentionSubject,
  about: Omit<Parameters<typeof quietHides>[0], 'attention'>,
  quiet: QuietState | undefined,
  now: number,
): AttentionClass | null {
  const attention = attentionClass(subject);
  return quietHides({ ...about, attention }, quiet, now) ? null : attention;
}

export function judgeItem(
  item: McpAttentionItem,
  quiet: QuietState | undefined,
  now: number,
): AttentionClass | null {
  const { reason, urgent } = item;
  return judgeAttention({ kind: 'message', reason, urgent }, item, quiet, now);
}

/** Whether muting or snoozing keeps the sound of an agent's run end. */
export function silencesRunEnd(
  sessionId: string,
  reason: AttentionReason,
  quiet: QuietState,
  now: number,
): boolean {
  const subject = { kind: 'agent', state: reason ?? 'done' } as const;
  return judgeAttention(subject, { sessionId }, quiet, now) === null;
}

/**
 * An `attend` request Conduit raised itself is a blocked or stuck agent in a request's clothes, so
 * snooze takes it as it takes the agent. Every other request is asked by someone and stays.
 */
export function attendQuieted(
  session: string | null,
  quiet: QuietState | undefined,
  now: number,
): boolean {
  return session !== null && quietHides({ attention: 'needs', sessionId: session }, quiet, now);
}

/** The open requests a list and its count show. */
export function requestsShown<T extends { session: string | null; kind?: string; source?: string }>(
  requests: readonly T[],
  quiet: QuietState | undefined,
  now: number,
): T[] {
  return requests.filter(
    (r) =>
      !(r.kind === 'attend' && r.source === 'observed' && attendQuieted(r.session, quiet, now)),
  );
}

/**
 * Another machine's agent, by the quiet state of its own machine. A need is snoozed out of sight only
 * where its machine says that nothing is asked of the owner (`quietable`).
 */
export function remoteQuieted(
  agent: { key: string; quietable?: boolean | undefined },
  attention: AttentionClass,
  quiet: QuietState | undefined,
  now: number,
): boolean {
  if (attention === 'needs' && !agent.quietable) return false;
  return quietHides({ attention, sessionId: agent.key }, quiet, now);
}

/** A tool call waiting on the approval card (spec 2026-10-30-conduit-mcp-tool-policy §2.4). */
export interface AttentionAsk {
  askId: string;
  callerSessionId: string;
  callerHandle: Handle;
}

/** One reason the topbar chip counts: a waiting ask, a session waiting on you, or a message item. */
export interface AttentionEntry {
  key: string;
  kind: 'session' | 'message' | 'ask' | 'request';
  sessionId: string | null;
  threadId: string | null;
  reason: McpAttentionReason | null;
  handle: Handle | null;
  /** A session entry's own words for why it needs you, when the server gives them (stuck screens). */
  detail?: string;
  /** A request entry's id (docs/specs/archive/2026-11-14-user-input-requests.md §4.4). */
  requestId?: string;
  agentStatus?: { name: string; text: string };
  finished?: true;
  /** A session entry's open questions, where the directory counts them. */
  questions?: number;
  /** It doesn't need you: it is listed, not counted. */
  news?: true;
}

/** An open request, as the footer counts it: the caller passes them in soonest-needed order. */
export interface AttentionRequest {
  id: string;
  session: string | null;
  observedAttend?: boolean;
}

/**
 * The chip's entries: waiting asks first (oldest first), then sessions that need you (rail order),
 * then the host's message items by time (docs/specs/archive/2026-10-25-conduit-mcp-server.md §8 Attention
 * chip). An item tied to a snoozed session is hidden with it, so Snooze silences the whole
 * session; an ask is not, because its call times out unanswered. Pure.
 */
export function attentionEntries<
  T extends SessionStateFields & { id: string; stuckReason?: string },
>(
  sessions: readonly T[],
  items: readonly McpAttentionItem[],
  snoozed: SnoozeMap,
  now: number,
  asks: readonly AttentionAsk[] = [],
): AttentionEntry[] {
  const live = pruneSnoozed(snoozed, now);
  const fromAsks: AttentionEntry[] = asks.map((a) => ({
    key: `ask:${a.askId}`,
    kind: 'ask',
    sessionId: a.callerSessionId,
    threadId: null,
    reason: null,
    handle: a.callerHandle,
  }));
  const fromSessions: AttentionEntry[] = attentionSessions(applySnooze(sessions, live, now)).map(
    (s) => ({
      key: `session:${s.id}`,
      kind: 'session',
      sessionId: s.id,
      threadId: null,
      reason: null,
      handle: null,
      detail: s.stuckReason,
    }),
  );
  const fromItems: AttentionEntry[] = items
    .filter((i) => i.sessionId === null || !live.has(i.sessionId))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map((i) => ({
      key: i.id,
      kind: 'message',
      sessionId: i.sessionId,
      threadId: i.threadId,
      reason: i.reason,
      handle: i.handle,
    }));
  return [...fromAsks, ...fromSessions, ...fromItems];
}

/**
 * The footer's entries under the new model (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §4): the
 * legacy aggregator fed clones whose needsAttention is the server's attentionReason, so a
 * finished-but-unseen session is no longer counted and a blocked one counts while busy. Order,
 * keys, snooze and click targets are attentionEntries' own.
 */
export function needYouEntries<
  T extends SessionStateFields & {
    id: string;
    attentionReason?: AttentionReason;
    stuckReason?: string;
    name?: string;
    blockedStatusText?: { text: string };
  },
>(
  sessions: readonly T[],
  items: readonly McpAttentionItem[],
  snoozed: SnoozeMap,
  now: number,
  asks?: readonly AttentionAsk[],
  requests: readonly AttentionRequest[] = [],
  quiet?: QuietState,
  done: readonly FinishedAgent[] = [],
): AttentionEntry[] {
  const projected = sessions.map((s) =>
    s.attentionReason != null
      ? { ...s, needsAttention: true, busy: false }
      : { ...s, needsAttention: false },
  );
  // Asks lead (a call is waiting on each), then requests; a session that waits on either is counted
  // by it, never twice (the same rule as the tray, packages/workspace/tray/tray-counts.ts).
  const asking = new Set([
    ...requests.flatMap((r) => (r.session === null ? [] : [r.session])),
    ...(asks ?? []).map((a) => a.callerSessionId),
  ]);
  const blockedText = new Map(
    projected.flatMap((s) =>
      s.attentionReason === 'blocked' && s.name && s.blockedStatusText
        ? [[s.id, { name: s.name, text: s.blockedStatusText.text }] as const]
        : [],
    ),
  );
  const shown = requests.filter((r) => !(r.observedAttend && attendQuieted(r.session, quiet, now)));
  const fromRequests: AttentionEntry[] = shown.map((r) => ({
    key: `request:${r.id}`,
    kind: 'request',
    sessionId: r.session,
    threadId: null,
    reason: null,
    handle: null,
    requestId: r.id,
    ...(r.observedAttend && r.session && blockedText.has(r.session)
      ? { agentStatus: blockedText.get(r.session) }
      : {}),
  }));
  const rest = attentionEntries(projected, items, snoozed, now, asks).filter(
    (e) => !(e.kind === 'session' && e.sessionId !== null && asking.has(e.sessionId)),
  );
  const fromAsks = rest.filter((e) => e.kind === 'ask');
  const byKey = new Map(items.map((item) => [item.id, item]));
  const reasons = new Map(projected.map((s) => [s.id, s.attentionReason]));
  const other = rest
    .filter((e) => e.kind !== 'ask')
    .flatMap((entry): AttentionEntry[] => {
      const item = entry.kind === 'message' ? byKey.get(entry.key) : undefined;
      const state = reasons.get(entry.sessionId ?? '');
      const attention = item
        ? judgeItem(item, quiet, now)
        : state && judgeAttention({ kind: 'agent', state }, entry, quiet, now);
      if (!attention) return [];
      const agentStatus =
        entry.kind === 'session' && entry.sessionId ? blockedText.get(entry.sessionId) : undefined;
      return [
        {
          ...entry,
          ...(agentStatus ? { agentStatus } : {}),
          ...(attention === 'news' ? { news: true as const } : {}),
        },
      ];
    });
  const finished = done.flatMap(({ id, name }): AttentionEntry[] => {
    const about = { sessionId: id };
    if ((snoozed.get(id) ?? 0) > now) return [];
    if (!judgeAttention({ kind: 'agent', state: 'done' }, about, quiet, now)) return [];
    return [
      {
        key: `session:${id}`,
        kind: 'session',
        sessionId: id,
        threadId: null,
        reason: null,
        handle: null,
        detail: 'Finished',
        finished: true,
        ...(name ? { agentStatus: { name, text: 'Finished' } } : {}),
        news: true,
      },
    ];
  });
  return oneRowPerAgent([...fromAsks, ...fromRequests, ...other, ...finished]);
}

/** An agent whose run ended unseen, as its row in the Agents list says (sidebar-state.ts). */
export interface FinishedAgent {
  id: string;
  /** For an agent whose name the window's own sessions don't give. */
  name?: string | undefined;
}

/** The messages on other machines that need the owner: the app's process has no other way to them. */
export function needsThere(
  items: readonly McpAttentionItem[],
  quiet: QuietState | undefined,
  snoozed: SnoozeMap,
  now: number,
): string[] {
  return items
    .filter(
      (item) =>
        split(item.id).machine !== null &&
        !(item.sessionId && (snoozed.get(item.sessionId) ?? 0) > now) &&
        judgeItem(item, quiet, now) === 'needs',
    )
    .map((item) => item.id);
}

/** An agent that needs you keeps its news waiting, and has at most one row of news. */
function oneRowPerAgent(entries: AttentionEntry[]): AttentionEntry[] {
  const taken = new Set(entries.flatMap((e) => (!e.news && e.sessionId ? [e.sessionId] : [])));
  return entries.filter((e) => {
    if (!e.news || !e.sessionId) return true;
    if (taken.has(e.sessionId)) return false;
    taken.add(e.sessionId);
    return true;
  });
}

/** Sessions already represented by a request or approval do not need a second row. News isn't counted. */
export function projectNeedsYou<
  R,
  A extends { sessionId: string | null },
  M extends object,
  S extends {
    sessionId: string | null;
    questions?: number | undefined;
    news?: true | undefined;
  },
>({
  requests,
  requestSession,
  accessCount,
  libraryCount = 0,
  approvals,
  approvalCount = approvals.length,
  messages,
  agents,
}: {
  requests: readonly R[];
  requestSession(request: R): string | null;
  accessCount: number;
  libraryCount?: number;
  approvals: readonly A[];
  approvalCount?: number;
  messages: readonly M[];
  agents: readonly S[];
}) {
  const represented = new Set([
    ...requests.map(requestSession),
    ...approvals.map(({ sessionId }) => sessionId),
  ]);
  const agentRows = agents.filter(({ sessionId }) => {
    if (sessionId === null || represented.has(sessionId)) return false;
    represented.add(sessionId);
    return true;
  });
  return {
    rows: [...approvals, ...agentRows, ...messages],
    count:
      requests.length +
      accessCount +
      libraryCount +
      approvalCount +
      // An agent whose questions aren't listed here counts once for each.
      agentRows.reduce(
        (sum, { questions, news }) => sum + (news ? 0 : Math.max(1, questions ?? 0)),
        0,
      ) +
      messages.filter((m) => !('news' in m && m.news)).length,
  };
}
