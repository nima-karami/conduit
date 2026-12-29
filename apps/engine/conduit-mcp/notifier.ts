import type { Handle, StoredMessage } from '@conduit/workspace/conduit-mcp/types';
import type { SubmitOutcome } from '../sessions/pty-writer';
import type { GateVerdict } from './notice-gate';
import { composeNotice } from './notice-text';

/**
 * What an in-band unread banner announces: every unread message but fyi. It marks nothing; a
 * banner is no notice, so the notifier still escalates and re-notices the messages it is about.
 */
export function bannerCandidates(pending: readonly StoredMessage[]): StoredMessage[] {
  return pending.filter((m) => m.priority !== 'fyi');
}

/** Queue mode: a burst of sends inside this window becomes one notice, not one per message. */
export const MIDTURN_DEBOUNCE_MS = 1000;
/**
 * Queue mode: busy can stay true for a whole turn that never reports idle, so the busy→idle
 * edge cannot be the only re-notice trigger. An unread notice re-arms once after this long.
 */
export const QUEUED_NOTICE_STALE_MS = 300_000;

export type AttentionRaise =
  | { kind: 'urgent-waiting'; handle: Handle; messageId: string }
  /** `urgent`: one of the messages it covers is. */
  | { kind: 'unsent-notice'; handle: Handle; urgent: boolean }
  | { kind: 'unread-after-renotice'; handle: Handle; messageId: string };
export interface NotifierSession {
  sessionId: string;
  handle: Handle;
  busy: boolean;
  /** Queue adapters accept a notice mid-turn; hold adapters only at an idle prompt. */
  queues: boolean;
}
export interface NotifierDeps {
  /** Notifiable adapters only. */
  sessions(): NotifierSession[];
  pending(handle: Handle): StoredMessage[];
  /** Decides only whether to TRY; the full gate runs again in the writer slot (plan ruling 1). */
  precheck(sessionId: string): Promise<GateVerdict>;
  submit(
    sessionId: string,
    text: string,
    onFinal?: (outcome: SubmitOutcome) => void | Promise<void>,
  ): Promise<SubmitOutcome>;
  markNoticed(handle: Handle, messageIds: string[]): Promise<void>;
  raise(item: AttentionRaise): void;
  /** Epoch ms. Queue-mode timing reads it; injected so tests can drive time. */
  now(): number;
}
export interface Notifier {
  tick(): Promise<void>;
  forget(sessionId: string): void;
  /** Every try raises an unsent notice anew, so dismissing one has to be remembered here. */
  dismissUnsent(sessionId: string, handle: Handle): void;
  /** Its unsent notice went by itself, as by typing: the next one is a new one. */
  noticeGone(handle: Handle): void;
  /** Per-message ids held across ticks. Exists so a test can catch a leak. */
  trackedIds(): number;
}

interface SessionState {
  handle: Handle;
  busy: boolean;
  busyRoseAt: number;
  lastNoticeAt: number;
  inFlight: boolean;
  /** Noticed once and re-armed by a busy→idle edge (spec §2 re-notice). */
  armed: Set<string>;
  /** Escalated to the human after the re-notice; never due again. */
  exhausted: Set<string>;
  urgentRaised: Set<string>;
  /** Messages a notice that wasn't sent was raised about, and those of them the person dismissed. */
  unsent: Set<string>;
  dismissed: Set<string>;
}

export function createNotifier(deps: NotifierDeps, opts: { rearmAll: boolean }): Notifier {
  const sessions = new Map<string, SessionState>();

  function sessionState(s: NotifierSession, pending: readonly StoredMessage[]): SessionState {
    let st = sessions.get(s.sessionId);
    if (!st) {
      st = {
        handle: s.handle,
        busy: false,
        busyRoseAt: Number.NEGATIVE_INFINITY,
        lastNoticeAt: Number.NEGATIVE_INFINITY,
        inFlight: false,
        armed: new Set(),
        exhausted: new Set(),
        urgentRaised: new Set(),
        unsent: new Set(),
        dismissed: new Set(),
      };
      sessions.set(s.sessionId, st);
      // After a host restart, a notice already typed may never have been acted on.
      if (opts.rearmAll) {
        for (const m of pending)
          if (m.recipients[s.handle]?.status === 'noticed') st.armed.add(m.messageId);
      }
    }
    return st;
  }

  function escalate(st: SessionState, h: Handle, messageId: string): void {
    st.exhausted.add(messageId);
    st.armed.delete(messageId);
    deps.raise({ kind: 'unread-after-renotice', handle: h, messageId });
  }

  async function tickSession(
    s: NotifierSession,
    pending: StoredMessage[],
    st: SessionState,
  ): Promise<void> {
    const live = new Set(pending.map((m) => m.messageId));
    for (const ids of [st.armed, st.exhausted, st.urgentRaised, st.unsent, st.dismissed]) {
      for (const id of ids) if (!live.has(id)) ids.delete(id);
    }
    const now = deps.now();

    if (!st.busy && s.busy) st.busyRoseAt = now;
    // A busy→idle edge closes the turn a queued notice landed in, not a new one, unless busy
    // rose again after that notice was typed.
    const idleEdge = st.busy && !s.busy;
    if (idleEdge && (!s.queues || st.busyRoseAt > st.lastNoticeAt)) {
      for (const m of pending) {
        const r = m.recipients[s.handle];
        if (r?.status !== 'noticed') continue;
        if (r.noticeCount === 1) st.armed.add(m.messageId);
        else if (r.noticeCount >= 2 && !st.exhausted.has(m.messageId))
          escalate(st, s.handle, m.messageId);
      }
    }
    st.busy = s.busy;

    // Queue mode only: a queued notice never reads as idle, so the edge above can't be the sole
    // re-notice trigger. Re-arm once after the stale window, then escalate on the next one.
    if (s.queues) {
      for (const m of pending) {
        const r = m.recipients[s.handle];
        if (r?.status !== 'noticed' || st.exhausted.has(m.messageId)) continue;
        if (!(now - Date.parse(r.updatedAt) >= QUEUED_NOTICE_STALE_MS)) continue;
        if (r.noticeCount === 1) st.armed.add(m.messageId);
        else if (r.noticeCount >= 2) escalate(st, s.handle, m.messageId);
      }
    }

    const due = pending.filter((m) => {
      if (m.priority === 'fyi' || st.exhausted.has(m.messageId)) return false;
      return m.recipients[s.handle]?.status === 'queued' || st.armed.has(m.messageId);
    });
    if (due.length === 0) return;

    if (s.queues) {
      // Waiting out the debounce lets a burst land in one notice.
      const oldest = due.reduce((min, m) => Math.min(min, Date.parse(m.sentAt)), Infinity);
      if (!(now - oldest >= MIDTURN_DEBOUNCE_MS)) return;
      // One notice outstanding at a time: a second one before the first is read is noise. Exhausted
      // messages are excluded because they are already escalated; counting them would block forever.
      const outstanding = pending.some(
        (m) =>
          m.recipients[s.handle]?.status === 'noticed' &&
          !st.armed.has(m.messageId) &&
          !st.exhausted.has(m.messageId),
      );
      // An urgent message must not wait behind a normal notice that is still unread.
      const urgentDue = due.some(
        (m) => m.priority === 'urgent' && m.recipients[s.handle]?.status === 'queued',
      );
      if (outstanding && !urgentDue) return;
    }

    const verdict = await deps.precheck(s.sessionId);
    if (sessions.get(s.sessionId) !== st) return;
    if (!verdict.open) {
      for (const m of due) {
        if (m.priority !== 'urgent' || st.urgentRaised.has(m.messageId)) continue;
        st.urgentRaised.add(m.messageId);
        deps.raise({ kind: 'urgent-waiting', handle: s.handle, messageId: m.messageId });
      }
      return;
    }

    const urgent = pending.some((m) => m.priority === 'urgent');
    const answered = pending.some((m) => m.requestId !== undefined);
    const outcome = await deps.submit(
      s.sessionId,
      composeNotice(urgent, answered),
      async (finalOutcome) => {
        if (finalOutcome === 'submitted' && sessions.get(s.sessionId) === st) {
          st.lastNoticeAt = deps.now();
          const ids = pending.map((m) => m.messageId);
          for (const id of ids) st.armed.delete(id);
          await deps.markNoticed(s.handle, ids);
        }
      },
    );
    const untold = due.some((m) => !st.dismissed.has(m.messageId));
    if (outcome === 'withheld' && sessions.get(s.sessionId) === st && untold) {
      // A notice still standing is about what it was first raised for, not what came since.
      const stands = deps.pending(s.handle).some((m) => st.unsent.has(m.messageId));
      if (!stands) for (const m of due) st.unsent.add(m.messageId);
      const urgent = due.some((m) => m.priority === 'urgent');
      deps.raise({ kind: 'unsent-notice', handle: s.handle, urgent });
    }
  }

  return {
    async tick() {
      const runs = deps.sessions().map(async (s) => {
        if (sessions.get(s.sessionId)?.inFlight) return;
        const pending = deps.pending(s.handle);
        const state = sessionState(s, pending);
        state.inFlight = true;
        try {
          await tickSession(s, pending, state);
        } finally {
          state.inFlight = false;
        }
      });
      await Promise.all(runs);
    },
    dismissUnsent(sessionId, handle) {
      const st = sessions.get(sessionId);
      if (!st) return;
      // What came after the notice wasn't looked at, and an urgent message needs the person.
      for (const m of deps.pending(handle))
        if (st.unsent.has(m.messageId) && m.priority !== 'urgent') st.dismissed.add(m.messageId);
      st.unsent.clear();
    },
    noticeGone(handle) {
      for (const st of sessions.values()) if (st.handle === handle) st.unsent.clear();
    },
    forget(sessionId) {
      sessions.delete(sessionId);
    },
    trackedIds() {
      let n = 0;
      for (const st of sessions.values())
        n +=
          st.armed.size +
          st.exhausted.size +
          st.urgentRaised.size +
          st.unsent.size +
          st.dismissed.size;
      return n;
    },
  };
}
