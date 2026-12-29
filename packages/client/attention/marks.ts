import {
  type AttentionEntry,
  judgeAttention,
  judgeItem,
  SNOOZE_MS,
  type SnoozeMap,
} from '@conduit/workspace/attention';
import { HUMAN_HANDLE, type McpAttentionItem } from '@conduit/workspace/conduit-mcp/types';
import type { QuietUntil } from '@conduit/workspace/conduit-mcp/ui-types';
import { MARK_MAX_IDS, SEEN_MAX_EPISODES } from '@conduit/workspace/contracts/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { AttentionReason } from '@conduit/workspace/types';
import { post, subscribe } from '../bridge';
import { requestHost } from '../host-request';
import {
  getMachineMcpState,
  getMcpSnapshot,
  getThread,
  isMachineAway,
  markMessagesRead,
} from '../messages/use-conduit-mcp';
import { dismissToast, pushToast } from '../overlays/toast-store';
import { NO_MARKS, type SeenMark, setOverlay } from './marks-store';
import { snoozeInWindow } from './window-snooze';

const UNDO_MS = 5000;
const REPLY_MS = 10_000;
const MARK_STR = {
  marked: (n: number) => `${n} marked read`,
  undo: 'Undo',
  failed: "Some items couldn't be marked read.",
} as const;

export interface MarkAgent {
  id: string;
  episode?: number | undefined;
  completions?: number | undefined;
  seenCompletions?: number | undefined;
  attentionReason?: AttentionReason | undefined;
}

/** What the window shows, as the marks need it. */
export interface MarkSource {
  sessions: readonly MarkAgent[];
  /** Those the Agents list calls finished and unseen. */
  done: ReadonlySet<string>;
  /** The bell's rows, which say whose news waits because it needs you. */
  entries: readonly AttentionEntry[];
  snoozed: SnoozeMap;
  /** Whether that machine (null for this one) is the person's own. */
  owns(machine: string | null): boolean;
}

let source: MarkSource = {
  sessions: [],
  done: new Set(),
  entries: [],
  snoozed: new Map(),
  owns: () => false,
};
export const setMarkSource = (next: MarkSource) => {
  source = next;
};

/**
 * Only the owner's state has `quiet`, and only of an engine that takes these calls: a guest and an
 * older machine look the same here. `quiets` of a machine's `state` says neither.
 */
const takesMarks = (machine: string | null) => getMachineMcpState(machine)?.quiet !== undefined;

/** One machine's share of a mark: what is hidden for it, and what is sent. */
interface Part {
  machine: string | null;
  seen: Map<string, SeenMark>;
  threads: Map<string, number>;
  items: Map<string, number>;
  call?: { upTo: string; sessionId?: string | undefined } | undefined;
}
interface Batch {
  parts: Set<Part>;
  timer?: ReturnType<typeof setTimeout> | undefined;
  toast?: string | undefined;
  failed: boolean;
}

/** Every mark of this window that still hides something, oldest first. */
const batches: Batch[] = [];
/** Sent once their machine can be heard again. */
const held: { batch: Batch; part: Part }[] = [];

function publish() {
  const parts = batches.flatMap((batch) => [...batch.parts]);
  if (parts.length === 0) return setOverlay(NO_MARKS);
  setOverlay({
    seen: new Map(parts.flatMap((p) => [...p.seen])),
    threads: new Map(parts.flatMap((p) => [...p.threads])),
    items: new Map(parts.flatMap((p) => [...p.items])),
  });
}

const emptyPart = (machine: string | null): Part => ({
  machine,
  seen: new Map(),
  threads: new Map(),
  items: new Map(),
});

function chunks<T>(list: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );
}

async function callMarkAll(batch: Batch, part: Part, call: NonNullable<Part['call']>) {
  for (;;) {
    const reply = await requestHost(
      (requestId) => ({
        type: 'mcp:markAllRead',
        requestId,
        upTo: call.upTo,
        ...(call.sessionId === undefined ? {} : { sessionId: call.sessionId }),
        ...(part.machine === null ? {} : { machine: part.machine }),
      }),
      ['mcp:markAllReadResult'],
      REPLY_MS,
    );
    if (reply?.ok && !reply.more) return;
    if (reply?.ok && reply.ids.length > 0) continue;
    // What the machine did mark, its own state shows as read.
    batch.parts.delete(part);
    publish();
    if (reply?.ok || batch.failed) return;
    batch.failed = true;
    pushToast({ message: MARK_STR.failed, variant: 'error' });
    return;
  }
}

function sendPart(batch: Batch, part: Part) {
  const episodes = [...part.seen].flatMap(([sessionId, { episode }]) =>
    episode === undefined ? [] : [{ sessionId, episode }],
  );
  // An older machine hears nothing of it: seen in this window only.
  if (takesMarks(part.machine)) {
    for (const list of chunks(episodes, SEEN_MAX_EPISODES))
      post({ type: 'attention:seen', episodes: list });
    for (const itemIds of chunks([...part.items.keys()], MARK_MAX_IDS))
      post({ type: 'mcp:dismissItems', itemIds });
  }
  if (part.call) void callMarkAll(batch, part, part.call);
}

function send(batch: Batch) {
  clearTimeout(batch.timer);
  batch.timer = undefined;
  if (batch.toast) dismissToast(batch.toast);
  batch.toast = undefined;
  for (const part of batch.parts) {
    if (isMachineAway(part.machine)) held.push({ batch, part });
    else sendPart(batch, part);
  }
}

subscribe((message, machine = null) => {
  if (message.type !== 'mcp:state') return;
  for (const waiting of held.filter((h) => h.part.machine === machine)) {
    held.splice(held.indexOf(waiting), 1);
    sendPart(waiting.batch, waiting.part);
  }
});

/** As the window closes: what still waits for Undo goes now. */
export function flushMarks() {
  for (const batch of batches) if (batch.timer !== undefined) send(batch);
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushMarks);

export function undoMarks() {
  const at = batches.findLastIndex((batch) => batch.timer !== undefined);
  const batch = batches[at];
  if (!batch) return;
  clearTimeout(batch.timer);
  if (batch.toast) dismissToast(batch.toast);
  batches.splice(at, 1);
  publish();
}

const snoozedHere = (sessionId: string) => (source.snoozed.get(sessionId) ?? 0) > Date.now();

const hasNews = (agent: MarkAgent) => source.done.has(agent.id) || agent.attentionReason === 'bell';

const seenMark = (agent: MarkAgent): SeenMark => ({
  episode: agent.episode,
  completions: agent.completions ?? 0,
});

/** The agents whose news is in the bell: one that needs you keeps its news. */
function newsAgents(quiet = getMcpSnapshot()?.quiet) {
  const needing = new Set(source.entries.filter((e) => !e.news).map((e) => e.sessionId));
  return source.sessions.filter(
    (agent) =>
      hasNews(agent) &&
      !needing.has(agent.id) &&
      !snoozedHere(agent.id) &&
      judgeAttention({ kind: 'agent', state: 'done' }, { sessionId: agent.id }, quiet, Date.now()),
  );
}

const isNotice = (item: McpAttentionItem) =>
  item.reason !== 'message-to-you' &&
  !(item.sessionId && snoozedHere(item.sessionId)) &&
  judgeItem(item, getMcpSnapshot()?.quiet, Date.now()) === 'news';

/** One machine's part of Mark all read, from what the window has now. */
function partOf(machine: string | null, sessionId: string | undefined): Part {
  const part = emptyPart(machine);
  const state = getMcpSnapshot();
  const own = getMachineMcpState(machine);
  if (!state || !own) return part;
  const here = (id: string) => split(id).machine === machine;
  // By the items, not the threads: the list of threads is cut at 500, and only an item says urgent.
  const asking = new Set(state.requests.open.flatMap((r) => (r.messageId ? [r.thread] : [])));
  const unread = state.attention.filter(
    (i) =>
      i.reason === 'message-to-you' &&
      !i.urgent &&
      here(i.id) &&
      !asking.has(i.threadId) &&
      (sessionId === undefined || i.senders?.every((id) => id === sessionId)),
  );
  const newest = [
    ...own.threads.map((t) => t.lastAt),
    ...own.attention.filter((i) => i.reason === 'message-to-you').map((i) => i.at),
  ].reduce((max, at) => Math.max(max, Date.parse(at)), 0);
  for (const { threadId } of unread) if (threadId) part.threads.set(threadId, newest);
  if (unread.length > 0) part.call = { upTo: new Date(newest).toISOString(), sessionId };
  // Named for one agent, only its messages are marked.
  if (sessionId !== undefined) return part;
  for (const agent of newsAgents())
    if (split(agent.id).machine === machine) part.seen.set(agent.id, seenMark(agent));
  for (const item of state.attention)
    if (here(item.id) && isNotice(item)) part.items.set(item.id, Date.parse(item.at));
  return part;
}

/** Every machine with something in the window. */
function machines(): (string | null)[] {
  const state = getMcpSnapshot();
  const ids = [
    ...source.sessions.map((s) => s.id),
    ...(state?.threads.map((t) => t.threadId) ?? []),
    ...(state?.attention.map((i) => i.id) ?? []),
  ];
  return [...new Set(ids.map((id) => split(id).machine))];
}

const size = (part: Part) => part.seen.size + part.threads.size + part.items.size;

function markable(sessionId?: string): Part[] {
  const of = sessionId === undefined ? machines() : [split(sessionId).machine];
  return of
    .filter(takesMarks)
    .map((machine) => partOf(machine, sessionId))
    .filter((part) => size(part) > 0);
}

export const canMarkAll = (sessionId?: string) => markable(sessionId).length > 0;

/** Clears news only, on every machine that takes it; Undo for 5 s. */
export function markAllRead({ sessionId }: { sessionId?: string | undefined } = {}) {
  const parts = markable(sessionId);
  if (parts.length === 0) return;
  const batch: Batch = { parts: new Set(parts), failed: false };
  batches.push(batch);
  batch.toast = pushToast({
    message: MARK_STR.marked(parts.reduce((n, part) => n + size(part), 0)),
    variant: 'info',
    durationMs: UNDO_MS,
    action: { label: MARK_STR.undo, run: undoMarks },
  });
  batch.timer = setTimeout(() => send(batch), UNDO_MS);
  publish();
}

function markNow(part: Part) {
  const batch: Batch = { parts: new Set([part]), failed: false };
  batches.push(batch);
  publish();
  send(batch);
}

/** Notices: nothing but dismissing them takes them out. */
export function dismiss(itemIds: readonly string[]) {
  const items = getMcpSnapshot()?.attention.filter((i) => itemIds.includes(i.id)) ?? [];
  for (const machine of new Set(items.map((i) => split(i.id).machine))) {
    if (!takesMarks(machine)) continue;
    const part = emptyPart(machine);
    for (const item of items)
      if (split(item.id).machine === machine) part.items.set(item.id, Date.parse(item.at));
    markNow(part);
  }
}

const machineOf = (entry: AttentionEntry) =>
  split(entry.sessionId ?? entry.threadId ?? entry.key).machine;

/** A remote machine that keeps no marks takes no `mcp:markRead` over the network either. */
const readsThreads = (machine: string | null) =>
  takesMarks(machine) || (machine === null && source.owns(machine));

export interface Offers {
  markRead: boolean;
  snooze: boolean;
  mute: boolean;
}

/** What a row's menu has. Unmute goes with mute. */
export function offersFor(entry: AttentionEntry): Offers {
  const machine = machineOf(entry);
  const takes = takesMarks(machine);
  const about = entry.sessionId ?? entry.threadId;
  const snooze = !!about && (takes || (source.owns(machine) && entry.sessionId !== null));
  const mute = !!about && takes;
  if (!entry.news) return { markRead: false, snooze, mute };
  if (entry.kind !== 'session') {
    const reads = entry.reason === 'message-to-you' ? readsThreads(machine) : takes;
    return { markRead: reads, snooze, mute };
  }
  // A ring can only be seen by its number; a finished run is also seen in this window.
  const agent = source.sessions.find((s) => s.id === entry.sessionId);
  const numbered = takes && agent?.episode !== undefined;
  const markRead = numbered || (source.owns(machine) && source.done.has(entry.sessionId ?? ''));
  return { markRead, snooze, mute };
}

async function markThreadRead(threadId: string) {
  const state = getMcpSnapshot();
  const lastAt =
    state?.threads.find((t) => t.threadId === threadId)?.lastAt ??
    state?.attention.find((i) => i.threadId === threadId)?.at;
  if (!state || lastAt === undefined) return;
  const upTo = Date.parse(lastAt);
  const part = emptyPart(split(threadId).machine);
  part.threads.set(threadId, upTo);
  // A question stays open only while it is unread.
  const asked = new Set(state.requests.open.map((r) => r.messageId));
  const batch: Batch = { parts: new Set([part]), failed: false };
  batches.push(batch);
  publish();
  const view = await getThread(threadId);
  if (!view) {
    batch.parts.delete(part);
    return publish();
  }
  markMessagesRead(
    view.messages
      .filter((m) => {
        const status = m.recipients[HUMAN_HANDLE]?.status;
        const unread = status !== undefined && status !== 'read' && status !== 'expired';
        return unread && Date.parse(m.sentAt) <= upTo && !asked.has(m.messageId);
      })
      .map((m) => m.messageId),
  );
}

export async function markRead(entry: AttentionEntry) {
  if (!offersFor(entry).markRead) return;
  if (entry.kind === 'session') {
    const agent = source.sessions.find((s) => s.id === entry.sessionId);
    if (!agent) return;
    const part = emptyPart(machineOf(entry));
    part.seen.set(agent.id, seenMark(agent));
    markNow(part);
  } else if (entry.reason === 'message-to-you' && entry.threadId) {
    await markThreadRead(entry.threadId);
  } else dismiss([entry.key]);
}

const told = new Set<string>();
/** An agent that is looked at was seen, on every device of its owner. */
export function seeAgent(agent: MarkAgent) {
  const { id, episode } = agent;
  const unseen =
    (agent.completions ?? 0) > (agent.seenCompletions ?? 0) || agent.attentionReason === 'bell';
  const machine = split(id).machine;
  const key = `${id}:${episode}`;
  if (episode === undefined || !unseen || told.has(key)) return;
  if (!takesMarks(machine) || isMachineAway(machine)) return;
  told.add(key);
  post({ type: 'attention:seen', episodes: [{ sessionId: id, episode }] });
}

export type QuietTarget = { sessionId: string } | { threadId: string };
const targetId = (target: QuietTarget) =>
  'sessionId' in target ? target.sessionId : target.threadId;

/** No reply: what shows is what the machine's `state.quiet` says. */
function quietThere(target: QuietTarget, until: QuietUntil | null) {
  if (!takesMarks(split(targetId(target)).machine)) return;
  post({ type: 'attention:quiet', target, until });
}

/** An agent can be snoozed on the owner's machines: kept there, or here where it is an older one. */
export function canSnooze(sessionId: string) {
  const { machine } = split(sessionId);
  return takesMarks(machine) || source.owns(machine);
}

export function snooze(target: QuietTarget) {
  const machine = split(targetId(target)).machine;
  if (takesMarks(machine)) quietThere(target, Date.now() + SNOOZE_MS);
  else if ('sessionId' in target && source.owns(machine)) snoozeInWindow(target.sessionId);
}
export const mute = (target: QuietTarget) => quietThere(target, 'muted');
export const unmute = (target: QuietTarget) => quietThere(target, null);
