import { type AttentionEntry, judgeAttention, judgeItem } from '@conduit/workspace/attention';
import { HUMAN_HANDLE, type McpAttentionItem } from '@conduit/workspace/conduit-mcp/types';
import { MARK_MAX_IDS, SEEN_MAX_EPISODES } from '@conduit/workspace/contracts/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import { post, subscribe } from '../bridge';
import { requestHost } from '../host-request';
import {
  getMachineMcpState,
  getMcpSnapshot,
  getThread,
  getUnmarkedMcpSnapshot,
  isMachineAway,
  markMessagesRead,
} from '../messages/use-conduit-mcp';
import { dismissToast, getErrorNews, pushToast, readErrorNews } from '../overlays/toast-store';
import { type MarkAgent, markSource, registerMarkFlush, takesMarks } from './mark-state';
import { getOverlay, NO_MARKS, protectedThreads, type SeenMark, setOverlay } from './marks-store';

const UNDO_MS = 5000;
const REPLY_MS = 10_000;
const MARK_STR = {
  read: (n: number) => `${n} read`,
  marked: (n: number) => `${n} marked read`,
  undo: 'Undo',
  failed: "Some items couldn't be marked read.",
} as const;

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
  restoreErrors?: () => void;
}

/** Every mark of this window that still hides something, oldest first. */
const batches: Batch[] = [];
const windowSeen = new Map<string, SeenMark>();
/** Sent once their machine can be heard again. */
const held: { machine: string | null; send: () => void }[] = [];

function sendWhenReachable(machine: string | null, send: () => void) {
  if (isMachineAway(machine)) held.push({ machine, send });
  else send();
}

function publish() {
  const parts = batches.flatMap((batch) => [...batch.parts]);
  if (parts.length === 0 && windowSeen.size === 0) return setOverlay(NO_MARKS);
  setOverlay({
    seen: new Map([...windowSeen, ...parts.flatMap((p) => [...p.seen])]),
    threads: new Map(parts.flatMap((p) => [...p.threads])),
    items: new Map(parts.flatMap((p) => [...p.items])),
  });
}

function dropBatch(batch: Batch) {
  const index = batches.indexOf(batch);
  if (index >= 0) batches.splice(index, 1);
}

function release(batch: Batch, part: Part) {
  if (!batch.parts.has(part)) return;
  if (size(part) === 0) batch.parts.delete(part);
  if (batch.parts.size === 0) dropBatch(batch);
  publish();
}

function discard(batch: Batch, part: Part) {
  batch.parts.delete(part);
  if (batch.parts.size === 0) dropBatch(batch);
  publish();
}

const canSend = (machine: string | null) => markSource.owns(machine) && takesMarks(machine);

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
    if (!canSend(part.machine)) return discard(batch, part);
    const sentAt = Date.now();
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
    if (reply?.ok && !reply.more) {
      // The result can arrive before the state that reflects it.
      setTimeout(
        () => {
          part.threads.clear();
          release(batch, part);
        },
        Math.max(0, REPLY_MS - (Date.now() - sentAt)),
      );
      return;
    }
    if (reply?.ok && reply.ids.length > 0) continue;
    // What the machine did mark, its own state shows as read.
    part.threads.clear();
    release(batch, part);
    if (reply?.ok || batch.failed) return;
    batch.failed = true;
    pushToast({ message: MARK_STR.failed, variant: 'error', attention: false });
    return;
  }
}

function sendPart(batch: Batch, part: Part, requiresQuiet: boolean) {
  const takes = takesMarks(part.machine);
  if (!markSource.owns(part.machine) || (requiresQuiet && !takes)) return discard(batch, part);
  const state = getUnmarkedMcpSnapshot();
  const needs = state && protectedThreads(state);
  if (state) {
    for (const item of state.attention) {
      if (
        Date.parse(item.at) > (part.items.get(item.id) ?? Infinity) ||
        item.urgent ||
        (item.threadId !== null && needs?.has(item.threadId))
      )
        part.items.delete(item.id);
    }
  }
  for (const id of part.seen.keys()) {
    const agent = markSource.sessions.find((s) => s.id === id);
    if (!agent || needsYou(agent) || markSource.entries.some((e) => e.sessionId === id && !e.news))
      part.seen.delete(id);
  }
  // A finish without a wire episode can only be seen in this window.
  for (const [id, mark] of part.seen) {
    if (!takes || mark.episode === undefined) {
      windowSeen.set(id, mark);
      part.seen.delete(id);
    }
  }
  const episodes = [...part.seen].flatMap(([sessionId, { episode }]) =>
    episode === undefined ? [] : [{ sessionId, episode }],
  );
  if (takes) {
    for (const list of chunks(episodes, SEEN_MAX_EPISODES))
      post({ type: 'attention:seen', episodes: list });
    for (const itemIds of chunks([...part.items.keys()], MARK_MAX_IDS))
      post({ type: 'mcp:dismissItems', itemIds });
    if (episodes.length > 0 || part.items.size > 0) {
      setTimeout(() => {
        for (const { sessionId } of episodes) part.seen.delete(sessionId);
        part.items.clear();
        release(batch, part);
      }, REPLY_MS);
    }
  }
  if (part.call) void callMarkAll(batch, part, part.call);
  else if (size(part) === 0) release(batch, part);
}

function send(batch: Batch) {
  const bulk = batch.timer !== undefined;
  clearTimeout(batch.timer);
  batch.timer = undefined;
  if (batch.toast) dismissToast(batch.toast);
  batch.toast = undefined;
  for (const part of batch.parts) {
    const requiresQuiet =
      bulk ||
      !!part.call ||
      part.items.size > 0 ||
      isMachineAway(part.machine) ||
      takesMarks(part.machine);
    sendWhenReachable(part.machine, () => sendPart(batch, part, requiresQuiet));
  }
  if (batch.parts.size === 0) dropBatch(batch);
}

subscribe((message, machine = null) => {
  if (message.type !== 'mcp:state') return;
  if (!markSource.owns(machine)) {
    let changed = false;
    for (const id of windowSeen.keys()) {
      if (split(id).machine === machine) changed = windowSeen.delete(id) || changed;
    }
    if (changed) publish();
  }
  for (const waiting of held.filter((h) => h.machine === machine)) {
    held.splice(held.indexOf(waiting), 1);
    waiting.send();
  }
});

registerMarkFlush(() => {
  for (const batch of [...batches]) if (batch.timer !== undefined) send(batch);
});

function undoMarks(batch: Batch) {
  const index = batches.indexOf(batch);
  if (index < 0 || batch.timer === undefined) return;
  clearTimeout(batch.timer);
  batch.timer = undefined;
  if (batch.toast) dismissToast(batch.toast);
  batches.splice(index, 1);
  batch.restoreErrors?.();
  publish();
}

const snoozedHere = (sessionId: string) => (markSource.snoozed.get(sessionId) ?? 0) > Date.now();

const hasNews = (agent: MarkAgent) =>
  markSource.done.has(agent.id) || agent.attentionReason === 'bell';

const needsYou = (agent: MarkAgent) =>
  agent.attentionReason === 'blocked' || agent.attentionReason === 'stuck';

function alreadySeen(agent: MarkAgent) {
  const mark = getOverlay().seen.get(agent.id);
  return !!mark && mark.episode === agent.episode && mark.completions === (agent.completions ?? 0);
}

const seenMark = (agent: MarkAgent): SeenMark => ({
  episode: agent.episode,
  completions: agent.completions ?? 0,
});

/** The agents whose news is in the bell: one that needs you keeps its news. */
function newsAgents(quiet = getMcpSnapshot()?.quiet) {
  const needing = new Set(markSource.entries.filter((e) => !e.news).map((e) => e.sessionId));
  return markSource.sessions.filter(
    (agent) =>
      hasNews(agent) &&
      !needsYou(agent) &&
      !alreadySeen(agent) &&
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
function partOf(
  machine: string | null,
  sessionId: string | undefined,
  messagesOnly: boolean,
): Part {
  const part = emptyPart(machine);
  const state = getMcpSnapshot();
  const own = getMachineMcpState(machine);
  if (!state || !own) return part;
  const here = (id: string) => split(id).machine === machine;
  // By the items, not the threads: the list of threads is cut at 500, and only an item says urgent.
  const needs = protectedThreads(state);
  const unread = state.attention.filter(
    (i) =>
      i.reason === 'message-to-you' &&
      !i.urgent &&
      here(i.id) &&
      (i.threadId === null || !needs.has(i.threadId)) &&
      (sessionId === undefined || i.senders?.every((id) => id === sessionId)),
  );
  const newest = [
    ...own.threads.map((t) => t.lastAt),
    ...own.attention.filter((i) => i.reason === 'message-to-you').map((i) => i.at),
  ].reduce((max, at) => Math.max(max, Date.parse(at)), 0);
  for (const { threadId } of unread) if (threadId) part.threads.set(threadId, newest);
  if (unread.length > 0) part.call = { upTo: new Date(newest).toISOString(), sessionId };
  // Named for one agent, only its messages are marked.
  if (sessionId !== undefined || messagesOnly) return part;
  for (const agent of newsAgents())
    if (split(agent.id).machine === machine) part.seen.set(agent.id, seenMark(agent));
  for (const item of state.attention)
    if (here(item.id) && (item.threadId === null || !needs.has(item.threadId)) && isNotice(item))
      part.items.set(item.id, Date.parse(item.at));
  return part;
}

/** Every machine with something in the window. */
function machines(): (string | null)[] {
  const state = getMcpSnapshot();
  const ids = [
    ...markSource.sessions.map((s) => s.id),
    ...(state?.threads.map((t) => t.threadId) ?? []),
    ...(state?.attention.map((i) => i.id) ?? []),
  ];
  return [...new Set(ids.map((id) => split(id).machine))];
}

const size = (part: Part) => part.seen.size + part.threads.size + part.items.size;

function markable(sessionId?: string, messagesOnly = false): Part[] {
  const of = sessionId === undefined ? machines() : [split(sessionId).machine];
  return of
    .filter(canSend)
    .map((machine) => partOf(machine, sessionId, messagesOnly))
    .filter((part) => size(part) > 0);
}

export const canMarkAll = (sessionId?: string, messagesOnly = false) =>
  markable(sessionId, messagesOnly).length > 0 ||
  (!messagesOnly && sessionId === undefined && getErrorNews().length > 0);

/** Clears news only, on every machine that takes it; Undo for 5 s. */
export function markAllRead({
  sessionId,
  messagesOnly = false,
}: {
  sessionId?: string | undefined;
  messagesOnly?: boolean;
} = {}) {
  const parts = markable(sessionId, messagesOnly);
  const errors = !messagesOnly && sessionId === undefined ? getErrorNews() : [];
  if (parts.length === 0 && errors.length === 0) return;
  const batch: Batch = { parts: new Set(parts), failed: false };
  if (errors.length) batch.restoreErrors = readErrorNews(errors.map(({ id }) => id));
  batches.push(batch);
  const count = parts.reduce((n, part) => n + size(part), errors.length);
  batch.toast = pushToast({
    message: MARK_STR.read(count),
    announcement: MARK_STR.marked(count),
    variant: 'info',
    durationMs: UNDO_MS,
    action: { label: MARK_STR.undo, run: () => undoMarks(batch) },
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
function dismiss(itemIds: readonly string[]) {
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
  takesMarks(machine) || (machine === null && markSource.owns(machine));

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
  const snooze = !!about && (takes || (markSource.owns(machine) && entry.sessionId !== null));
  const mute = !!about && takes;
  if (!entry.news) return { markRead: false, snooze, mute };
  if (entry.kind !== 'session') {
    const reads = entry.reason === 'message-to-you' ? readsThreads(machine) : takes;
    const state = getMcpSnapshot();
    const needs = state && entry.threadId !== null && protectedThreads(state).has(entry.threadId);
    return { markRead: reads && !needs, snooze, mute };
  }
  // A ring can only be seen by its number; a finished run is also seen in this window.
  const agent = markSource.sessions.find((s) => s.id === entry.sessionId);
  const numbered = takes && agent?.episode !== undefined;
  const markRead =
    numbered || (markSource.owns(machine) && markSource.done.has(entry.sessionId ?? ''));
  return {
    markRead:
      markRead &&
      !!agent &&
      hasNews(agent) &&
      !needsYou(agent) &&
      !alreadySeen(agent) &&
      !markSource.entries.some((row) => row.sessionId === agent.id && !row.news),
    snooze,
    mute,
  };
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
  const finish = () => {
    part.threads.clear();
    release(batch, part);
  };
  const sendRead = async () => {
    if (!readsThreads(part.machine) || !markSource.owns(part.machine)) return finish();
    const view = await getThread(threadId);
    const current = getUnmarkedMcpSnapshot();
    if (
      !view ||
      view.guest ||
      view.paused ||
      !markSource.owns(part.machine) ||
      !readsThreads(part.machine) ||
      (current && protectedThreads(current).has(threadId))
    )
      return finish();
    const ids: string[] = [];
    let needsPerson = false;
    for (const message of view.messages) {
      const status = message.recipients[HUMAN_HANDLE]?.status;
      if (status === undefined || status === 'read' || status === 'expired') continue;
      if (
        message.priority === 'urgent' ||
        message.kind === 'question' ||
        asked.has(message.messageId)
      )
        needsPerson = true;
      else if (Date.parse(message.sentAt) <= upTo) ids.push(message.messageId);
    }
    markMessagesRead(ids);
    if (needsPerson || ids.length === 0) finish();
    else setTimeout(finish, REPLY_MS);
  };
  if (isMachineAway(part.machine)) {
    sendWhenReachable(part.machine, () => void sendRead());
    return;
  }
  await sendRead();
}

export async function markRead(previous: AttentionEntry) {
  const entry = markSource.entries.find((e) => e.key === previous.key) ?? previous;
  if (!offersFor(entry).markRead || !markSource.owns(machineOf(entry))) return;
  if (entry.kind === 'session') {
    const agent = markSource.sessions.find((s) => s.id === entry.sessionId);
    if (!agent) return;
    const part = emptyPart(machineOf(entry));
    part.seen.set(agent.id, seenMark(agent));
    markNow(part);
  } else if (entry.reason === 'message-to-you' && entry.threadId) {
    if (
      getMcpSnapshot()?.attention.some(
        (i) => i.threadId === entry.threadId && i.reason === 'message-to-you',
      )
    )
      await markThreadRead(entry.threadId);
  } else if (
    getMcpSnapshot()?.attention.some((i) => i.id === entry.key && !i.urgent && isNotice(i))
  ) {
    dismiss([entry.key]);
  }
}
